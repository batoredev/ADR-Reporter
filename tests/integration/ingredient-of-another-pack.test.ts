import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Two packs of one brand from two companies. The ingredient that only one of them shows is not said of the other: nobody
// has seen it there. The front and the back of one pack still complete each other.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition" | "unclear", string>>;
type Photo = ["prescription" | "pack", ...Shown[]];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string, uncertain = false) => ({ value, sourceText: value, uncertain, approximate: false });
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 90, b: 160 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}-${shade}.png`, { type: "image/png" });
}
async function show(user: User, id: string, ...photos: Photo[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  for (const [kind, ...medicines] of photos) {
    await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType: kind === "pack" ? "MEDICINE_PACK" : "PRESCRIPTION",
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: medicines.map(
          ({ composition: _, unclear: __, ...fields }) =>
            ({ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) }) as Med,
        ),
        extraFields: medicines.flatMap((m, medicationIndex) =>
          m.composition
            ? [
                {
                  entity: "medicine",
                  medicationIndex,
                  field: "composition",
                  reading: read(m.composition, Boolean(m.unclear)),
                },
              ]
            : [],
        ),
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    expect(await processChatJob(id, user)).toEqual({ processed: true });
    spy.mockRestore();
  }
  return getReportChat(user, id);
}
async function start(suspectedMedicines: ReturnType<typeof emptySuspectedMedicine>[] = []) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines, concomitantProducts: [] }));
  return { user, id };
}
const say = (user: User, id: string, view: View, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
/** Every medicine of the report as "name | batch | maker". */
const report = async (user: User, id: string) =>
  toFormValues((await loadCase(user, id)).c).suspectedMedicines.map((m) =>
    [m.name, m.batchLot, m.manufacturer].join(" | "),
  );

const NAME = "Zorvix 10 mg tablets";
const WITH: Shown = {
  name: NAME,
  composition: "Amitriptyline 10 mg",
  batchLot: "AM22222",
  expiryDate: "2027-05",
  manufacturer: "North Labs",
};
const WITHOUT: Shown = { name: NAME, batchLot: "NO33333", expiryDate: "2028-09", manufacturer: "South Labs" };
const RX: Photo = ["prescription", { name: "Zorvix 20 mg tablet" }];

/** Answers until the pack with this batch number can be chosen, and chooses it. Gives the choices that were shown. */
async function choosePack(user: User, id: string, batch: string) {
  let view = await getReportChat(user, id);
  for (let i = 0; i < 9 && view.question; i++) {
    const options = Object.entries(view.question.options ?? {});
    const mine = options.find(([key, label]) => `${key} ${label}`.includes(batch));
    const other = options.find(([key]) => /10 mg/.test(key)) ?? options.find(([key]) => /UNKNOWN/.test(key));
    view = await say(user, id, view, (mine ?? other ?? options[0])?.[0] ?? "not known");
    if (mine) return options.map(([key, label]) => `${key} ${label}`);
  }
  throw new Error(`No question with ${batch}`);
}
async function choose(photos: Photo[], batch: string) {
  const { user, id } = await start();
  await show(user, id, ...photos);
  const asked = await choosePack(user, id, batch);
  return { asked, rows: await report(user, id) };
}

describe.skipIf(!hasTestDb)("the ingredient that only one of two packs shows", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  for (const [order, packs] of [
    ["first", [WITH, WITHOUT]],
    ["last", [WITHOUT, WITH]],
  ] as const)
    for (const rx of [[], [RX]] as Photo[][]) {
      const photos: Photo[] = [...rx, ...packs.map((p): Photo => ["pack", p])];
      const when = `shown ${order}, ${rx.length ? "with" : "without"} a prescription`;
      it(`is not said of another company's pack: ${when}`, async () => {
        const { asked, rows } = await choose(photos, "NO33333");
        expect(asked.filter((o) => o.includes("NO33333") && /amitriptyline/i.test(o))).toEqual([]);
        const row = rows.find((r) => r.includes("NO33333"));
        expect(row, rows.join("; ")).toContain("South Labs");
        expect(row).not.toMatch(/amitriptyline/i);
      });
      it(`stays with the pack that shows it: ${when}`, async () => {
        const { rows } = await choose(photos, "AM22222");
        const row = rows.find((r) => r.includes("AM22222"));
        expect(row, rows.join("; ")).toContain("North Labs");
        expect(row).not.toContain("NO33333");
      });
    }

  // "Extended release" is only on the pack of North Labs, so nobody knows that the other one fits the prescribed "SR".
  it.each([
    ["first", [WITH, WITHOUT]],
    ["last", [WITHOUT, WITH]],
  ])("does not make another company's pack the prescribed kind: shown %s", async (_, packs) => {
    const { user, id } = await start();
    const composition = "Amitriptyline Extended Release Tablets 10 mg";
    const photos = packs.map((p): Photo => ["pack", p === WITH ? { ...WITH, composition } : p]);
    const view = await show(user, id, ["prescription", { name: "Zorvix SR 10 mg tablet" }], ...photos);
    expect(view.question?.field).toBe("taken");
    expect(Object.keys(view.question?.options ?? {})).toEqual(["Zorvix SR 10 mg tablet", NAME, "BOTH"]);
  });
  it("comes into the report when the chosen pack itself shows one later", async () => {
    const { user, id } = await start();
    await show(user, id, ["pack", WITH], ["pack", WITHOUT]);
    await choosePack(user, id, "NO33333");
    expect((await report(user, id)).join()).not.toMatch(/amitriptyline/i);
    await show(user, id, ["pack", { ...WITHOUT, composition: "Nortriptyline 10 mg" }]);
    expect(await report(user, id)).toEqual([expect.stringMatching(/Nortriptyline 10 mg.*NO33333 . South Labs/)]);
  });
  it("leaves the name as it was typed", async () => {
    const { user, id } = await start([{ ...emptySuspectedMedicine(), name: "Zorvix 10 mg" }]);
    await show(user, id, ["pack", WITH], ["pack", WITHOUT]);
    await choosePack(user, id, "NO33333");
    const [row, ...more] = await report(user, id);
    expect(more).toEqual([]);
    expect(row).toMatch(/^Zorvix 10 mg\b.*NO33333/);
    expect(row).not.toMatch(/amitriptyline/i);
  });

  // The two sides of one pack. What a side does not show, the other one tells, as before.
  const PRESCRIBED: Photo = ["prescription", { name: "Zorvix SR 10 mg tablet" }];
  const COMPOSITION = "Amitriptyline Extended Release Tablets 10 mg";
  it.each([
    ["one company written in two ways", { manufacturer: "North Labs Pvt. Ltd.", batchLot: "" }],
    ["no company on one side", { manufacturer: "", batchLot: "" }],
    ["who makes and who sells it, with one batch number", { manufacturer: "South Labs", batchLot: "AM22222" }],
  ])("is taken from the other side of a pack: %s", async (_, side) => {
    const { user, id } = await start();
    const front = Object.fromEntries(Object.entries({ name: NAME, ...side }).filter(([, value]) => value)) as Shown;
    const view = await show(user, id, PRESCRIBED, ["pack", front], ["pack", { ...WITH, composition: COMPOSITION }]);
    // The label says "extended release", so the front fits the "SR" of the prescription and nothing is asked about it.
    expect(view.question?.kind).not.toBe("pair");
    expect(await report(user, id)).toHaveLength(1);
  });
});
