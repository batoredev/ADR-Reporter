import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import type { CaseSnapshot } from "@/lib/domain/snapshot";
import * as provider from "@/server/ai/provider";
import { db } from "@/server/db";
import { generatePvpiPdf } from "@/server/pdf/pvpi-form";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// A dose of which only a part was read, two strengths exchanged between the ingredients of a combination, and a pack
// whose own composition says another salt or form than its name: from the photos, in either order, to the printed form.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string | [value: string, quote: string]>>;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (shown: string | [string, string]) => {
  const [value, sourceText] = typeof shown === "string" ? [shown, shown] : shown;
  return { value, sourceText, uncertain: false, approximate: false };
};
let shade = 0;
async function photo(name: string) {
  shade++;
  const bytes = await sharp({
    create: { width: 420, height: 310, channels: 3, background: { r: shade % 255, g: 140, b: 60 } },
  })
    .png()
    .toBuffer();
  return new File([new Uint8Array(bytes)], `${name}-${shade}.png`, { type: "image/png" });
}
async function show(user: User, id: string, kind: "prescription" | "pack", { composition, ...fields }: Shown) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      ...output,
      documentType: kind === "pack" ? "MEDICINE_PACK" : "PRESCRIPTION",
      patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
      documentDate: null,
      investigations: [],
      medications: [{ ...blank, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, read(v)])) } as Med],
      extraFields: composition
        ? [{ entity: "medicine", medicationIndex: 0, field: "composition", reading: read(composition) }]
        : [],
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  expect(await processChatJob(id, user)).toEqual({ processed: true });
  spy.mockRestore();
}
const ORDERS = ["prescription first", "pack first"] as const;
async function both(order: (typeof ORDERS)[number], prescribed: Shown, pack: Shown) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  if (order === "pack first") await show(user, id, "pack", pack);
  await show(user, id, "prescription", prescribed);
  if (order === "prescription first") await show(user, id, "pack", pack);
  return { user, id, view: await getReportChat(user, id) };
}
const say = (user: User, id: string, view: View, content: string) =>
  sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
async function rows(user: User, id: string) {
  const { c } = await loadCase(user, id);
  return [...c.suspectedMedicines, ...c.concomitantProducts].map((m) => ({
    name: m.name ?? "",
    dose: m.dose ?? "",
    batch: "batchLot" in m ? (m.batchLot ?? "") : "",
  }));
}
/** The words of the form that is printed once the report is submitted. */
async function printed(user: User, id: string) {
  await submitCase(user, id, { lockVersion: (await loadCase(user, id)).c.lockVersion, declaration: true });
  const version = await db.caseVersion.findFirstOrThrow({ where: { caseId: id }, orderBy: { versionNo: "desc" } });
  const { bytes } = await generatePvpiPdf(version.snapshot as unknown as CaseSnapshot, {
    mode: "draft",
    caseNumber: "ADR-TEST",
    versionLabel: "v1",
    generatedOn: "24/12/2026",
    fictional: true,
  });
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const words: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++)
      words.push(
        ...(await (await pdf.getPage(i)).getTextContent()).items.flatMap((item) => ("str" in item ? [item.str] : [])),
      );
    return words.join(" ").replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

const RX = { dose: "1 tablet", frequency: "1-0-1" };
type Named = Shown & { name: string };
type Pack = Named & { composition: string; batchLot: string };
/** What the label says besides the name, which is the same on both. */
const PACK_ITSELF: [string, Named, Pack][] = [
  [
    "type",
    { name: "Metoprolol 50 mg tablet", ...RX },
    {
      name: "Metoprolol 50 mg tablet",
      composition: "Metoprolol Extended Release Tablets IP 50 mg",
      batchLot: "QX7006",
    },
  ],
  [
    "salt",
    { name: "Metoprolol tartrate 50 mg tablet", ...RX },
    { name: "Metoprolol tartrate 50 mg tablet", composition: "Metoprolol Succinate Tablets 50 mg", batchLot: "QX7002" },
  ],
  [
    "form",
    { name: "Paracetamol 250 mg tablet", ...RX },
    {
      name: "Paracetamol 250 mg tablet",
      composition: "Paracetamol Oral Suspension IP 250 mg/5 ml",
      batchLot: "QX7003",
    },
  ],
];
const inOrders = PACK_ITSELF.flatMap(([what, ...shown]) => ORDERS.map((order) => [what, order, ...shown] as const));
const warnings = (view: View) => view.summary.attention.map((n) => n.message);

describe.skipIf(!hasTestDb)("photos that contradict each other or themselves", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each(inOrders)(
    "another %s in the composition than in the name of the pack is asked about: %s",
    async (_, order, prescribed, pack) => {
      const { user, id, view } = await both(order, prescribed, pack);
      expect(view.question?.kind).toBe("pair");
      const before = await rows(user, id);
      for (const row of before) if (row.dose) expect(row.batch).toBe("");
      // Opening the conversation again asks the same and changes nothing.
      expect((await getReportChat(user, id)).question).toEqual(view.question);
      expect(await rows(user, id)).toEqual(before);

      const [first, second] = Object.keys(view.question!.options!);
      expect(first).toBe(prescribed.name);
      expect(second).toContain(pack.composition);
      const after = await say(user, id, view, second);
      expect(await rows(user, id)).toEqual([
        { name: expect.stringContaining(pack.composition), dose: "", batch: pack.batchLot },
      ]);
      expect(after.question?.kind).not.toBe("pair");
      const told = after.summary.info.map((n) => n.message);
      expect(
        told.filter((m) => m.includes(`The prescription says "${prescribed.name}" (1 tablet, 1-0-1`)),
      ).toHaveLength(1);
      const again = await getReportChat(user, id);
      expect(again.summary.info.map((n) => n.message)).toEqual(told);
      expect(await printed(user, id)).toContain(pack.batchLot);
    },
    60_000,
  );

  it.each(inOrders)(
    "another %s in the composition than in the name of the pack is a medicine of its own when the reporter says so: %s",
    async (_, order, prescribed, pack) => {
      const { user, id, view } = await both(order, prescribed, pack);
      const after = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      expect(after.question?.kind).toBe("suspect");
      // The reporter can tell the two apart, and choose either.
      const options = Object.keys(after.question?.options ?? {});
      expect(options).toHaveLength(2);
      const own = options.find((o) => o.includes(pack.composition));
      expect(own).toBeDefined();
      await say(user, id, after, own!);
      expect(await rows(user, id)).toEqual([
        { name: expect.stringContaining(pack.composition), dose: "", batch: pack.batchLot },
        { name: prescribed.name, dose: RX.dose, batch: "" },
      ]);
    },
    60_000,
  );

  // With its label the name is longer than the 200 characters that the form takes.
  const LONG = [
    "Metoprolol Extended Release Tablets IP 50 mg. Each tablet contains Metoprolol Succinate IP 47.5 mg, excipients q.s., colours: Titanium Dioxide IP, Iron Oxide Yellow, Quinoline Yellow Lake and Sunset Yellow",
    "Each film coated extended release tablet contains: Metoprolol Succinate IP 47.5 mg equivalent to Metoprolol Tartrate 50 mg, excipients q.s., colours: Titanium Dioxide IP and Iron Oxide Yellow, approved colours used in the coating",
  ];
  it.each(LONG.flatMap((label) => ORDERS.map((order) => [order, label.slice(0, 40), label] as const)))(
    "a long label asks and separates like a short one: %s, %s",
    async (order, _, composition) => {
      const [, prescribed, pack] = PACK_ITSELF[0];
      const { user, id, view } = await both(order, prescribed, { ...pack, composition });
      for (const row of await rows(user, id)) if (row.dose) expect(row.batch).toBe("");
      expect(view.question?.kind).toBe("pair");
      const after = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      expect(after.question?.kind).toBe("suspect");
      const options = Object.keys(after.question?.options ?? {});
      expect(options).toHaveLength(2);
      await say(
        user,
        id,
        after,
        options.find((o) => /extended/i.test(o))!,
      );
      expect(await rows(user, id)).toEqual([
        { name: expect.stringMatching(/^Metoprolol 50 mg tablet \(.*extended/i), dose: "", batch: pack.batchLot },
        { name: prescribed.name, dose: RX.dose, batch: "" },
      ]);
    },
    60_000,
  );

  it.each(ORDERS)(
    "two strengths exchanged between the ingredients are asked about, though a third has none: %s",
    async (order) => {
      const name = (a: number, b: number) => `Telmisartan ${a} mg + Amlodipine ${b} mg + Hydrochlorothiazide tablet`;
      const { user, id, view } = await both(
        order,
        { name: name(40, 5), ...RX },
        { name: name(5, 40), batchLot: "QX7001" },
      );
      expect(view.question?.text).toBe(
        `The prescription says "${name(40, 5)}", the pack "${name(5, 40)}". Which one did the patient take?`,
      );
      expect(warnings(await getReportChat(user, id))).toEqual(warnings(view));
      expect(await rows(user, id)).toEqual([
        order === "pack first"
          ? { name: name(5, 40), dose: "", batch: "QX7001" }
          : { name: name(40, 5), dose: RX.dose, batch: "" },
      ]);
    },
    60_000,
  );

  it.each(ORDERS)(
    "half a tablet is never two, on the photo, in the report and on the form: %s",
    async (order) => {
      const { user, id, view } = await both(
        order,
        { name: "Dolo 650 tablet", dose: ["2 tablet", "1 / 2 tablet BD"], frequency: "BD" },
        { name: "Dolo 650", batchLot: "QX7004" },
      );
      expect(view.question?.kind).not.toBe("pair");
      const [row, ...more] = await rows(user, id);
      expect(more).toEqual([]);
      expect(row.batch).toBe("QX7004");
      expect(row.dose).toMatch(/^1 ?\/ ?2 tablet$/);
      const words = await printed(user, id);
      expect(words).toMatch(/1 ?\/ ?2 tablet/);
      expect(words.replace(/1 ?\/ ?2 tablet/g, "")).not.toMatch(/2 tablet/);
    },
    60_000,
  );

  it("half a tablet typed as on a prescription is never two", async () => {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
    await show(user, id, "pack", { name: "Dolo 650", batchLot: "QX7005" });
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates: [], roles: [] },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    await say(user, id, await getReportChat(user, id), "T. Dolo 650 1 / 2 tablet BD");
    spy.mockRestore();
    const [row, ...more] = await rows(user, id);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ dose: expect.stringMatching(/^1 ?\/ ?2 tablet$/), batch: "QX7005" });
    const words = await printed(user, id);
    expect(words).toMatch(/1 ?\/ ?2 tablet/);
    expect(words.replace(/1 ?\/ ?2 tablet/g, "")).not.toMatch(/2 tablet/);
  });
});
