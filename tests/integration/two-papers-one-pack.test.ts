import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Two papers name one medicine in two strengths, "Crocin 500" and "Crocin 650", and the pack fits only the second. The
// second paper must not take back the question which one was taken: the batch of the 650 mg never stands with the 500 mg.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
type Paper = "LAB_REPORT" | "CLINICAL_NOTE" | "DISCHARGE_SUMMARY" | "OTHER";
type Photo = ["prescription" | "pack" | Paper, ...Shown[]];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ value, sourceText: value, uncertain: false, approximate: false });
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
        documentType: { pack: "MEDICINE_PACK", prescription: "PRESCRIPTION" }[kind as string] ?? kind,
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: medicines.map(
          ({ composition: _, ...fields }) =>
            ({ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) }) as Med,
        ),
        extraFields: medicines.flatMap((m, medicationIndex) =>
          m.composition
            ? [{ entity: "medicine", medicationIndex, field: "composition", reading: read(m.composition) }]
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
async function start() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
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
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
/** Every medicine of the report with its batch, expiry and maker. */
const report = async (user: User, id: string) => {
  const v = await values(user, id);
  return [
    ...v.suspectedMedicines.map((m) => [m.name, m.batchLot, m.expiryDate.value, m.manufacturer].join(" | ")),
    ...v.concomitantProducts.map((m) => `${m.name} | other`),
  ];
};

describe.skipIf(!hasTestDb)("two papers of different strength, and a pack that only one of them names", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => db.$disconnect());
  const kinds = [
    ["prescription", "LAB_REPORT", "The prescription"],
    ["prescription", "prescription", "The prescription"],
    ["LAB_REPORT", "OTHER", "Another document"],
  ] as const;
  const LOT = { batchLot: "PK77001", expiryDate: "2027-08", manufacturer: "Sava" };
  const photosOf = (kind: (typeof kinds)[number], brand: string): Record<string, Photo> => ({
    A: [kind[0], { name: "Crocin 500", dose: "1 tablet", frequency: "1-0-1" }],
    B: [kind[1], { name: `${brand} 650`, dose: "4 tablets", frequency: "1-1-1" }],
    P: ["pack", { name: `${brand} 650`, ...LOT }],
  });
  const until = async (kind: (typeof kinds)[number], brand: string, order: string) => {
    const { user, id } = await start();
    const photos = photosOf(kind, brand);
    const view = await show(user, id, ...[...order].map((letter) => photos[letter]));
    return { user, id, view };
  };
  const cases = kinds.flatMap((kind) => ["Crocin", "Calpol"].map((brand) => [kind, brand] as const));

  it.each(cases.flatMap(([kind, brand]) => ["ABP", "APB"].map((order) => [kind, brand, order] as const)))(
    "asks which one was taken, and the batch waits for the answer: %s, %s, %s",
    async (kind, brand, order) => {
      const { user, id, view } = await until(kind, brand, order);
      expect(view.question?.text).toBe(
        `${kind[2]} says "Crocin 500", the pack "${brand} 650". Which one did the patient take?`,
      );
      expect(await report(user, id)).toEqual(["Crocin 500 |  |  | "]);
    },
  );

  it.each(
    cases.flatMap(([kind, brand]) =>
      ["ABP", "APB", "PAB"].flatMap((order) => ["500", "650"].map((taken) => [kind, brand, order, taken] as const)),
    ),
  )("keeps the batch with the pack, whichever was taken: %s, %s, %s, %s", async (kind, brand, order, taken) => {
    const { user, id, view } = await until(kind, brand, order);
    await say(user, id, view, taken === "500" ? "Crocin 500" : `${brand} 650`);
    const rows = await report(user, id);
    expect(rows.filter((r) => r.includes("PK77001") && !r.startsWith(`${brand} 650`))).toEqual([]);
    expect(rows[0]).toBe(taken === "500" ? "Crocin 500 |  |  | " : `${brand} 650 | PK77001 | 2027-08 | Sava`);
  });

  it.each(cases.flatMap(([kind, brand]) => ["BAP", "BPA", "PBA"].map((order) => [kind, brand, order] as const)))(
    "stays with the medicine of the pack when that is the one in the report: %s, %s, %s",
    async (kind, brand, order) => {
      const { user, id, view } = await until(kind, brand, order);
      expect(view.question?.text ?? "").not.toContain("Which one did the patient take?");
      expect(await report(user, id)).toEqual([`${brand} 650 | PK77001 | 2027-08 | Sava`]);
    },
  );

  it("puts the batch on its own line when one prescription lists both", async () => {
    const { user, id } = await start();
    await show(user, id, [
      "prescription",
      { name: "Crocin 500", dose: "1 tablet" },
      { name: "Crocin 650", dose: "4 tablets" },
    ]);
    const view = await show(user, id, ["pack", { name: "Crocin 650", ...LOT }]);
    expect(view.question?.text ?? "").not.toContain("Which one did the patient take?");
    await say(user, id, view, "Crocin 650");
    expect((await report(user, id))[0]).toBe("Crocin 650 | PK77001 | 2027-08 | Sava");
  });
});
