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

// Medicines the app has never heard of (all names here are invented): what the photos print is taken as it is, nothing is
// added that is not printed, names that only look alike are asked about, and an answer that names no medicine is no name.

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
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
async function show(user: User, id: string, kind: "prescription" | "pack", ...medicines: Shown[]) {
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
  return getReportChat(user, id);
}
/** A report with everything but its medicines. */
async function draft() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  return { user, id };
}
const ORDERS = ["prescription first", "pack first"] as const;
async function both(order: (typeof ORDERS)[number], prescribed: Shown, ...packs: Shown[]) {
  const { user, id } = await draft();
  const photos = [
    () => show(user, id, "prescription", prescribed),
    ...packs.map((pack) => () => show(user, id, "pack", pack)),
  ];
  for (const step of order === "pack first" ? [...photos.slice(1), photos[0]] : photos) await step();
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
    batch: "batchLot" in m ? (m.batchLot ?? "") : "",
  }));
}
const warnings = (view: View) =>
  view.summary.attention.map((n) => n.message).filter((m) => !m.startsWith("The only medicine in this report"));

const RX = { dose: "1 tablet", frequency: "1-0-1" };
const inOrders = <T extends [string, ...unknown[]]>(cases: T[]) =>
  cases.flatMap((c) => ORDERS.map((order) => [c[0], order, c] as [string, (typeof ORDERS)[number], T]));

describe.skipIf(!hasTestDb)("a medicine the app does not know", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  const ONE: [string, Shown, Shown, string][] = [
    [
      "is known by the composition its pack prints",
      { name: "T. Quelaxin 10 mg", ...RX },
      { name: "Zorvix 10", composition: "Quelaxin Tablets 10 mg", batchLot: "BB1001" },
      "T. Quelaxin 10 mg (Zorvix 10)",
    ],
    [
      "gets no ingredient from its brand alone",
      { name: "T. Zorvix 10", ...RX },
      { name: "Zorvix 10", batchLot: "BB1002" },
      "T. Zorvix 10",
    ],
    [
      "shows a composition the prescription does not give",
      { name: "T. Zorvix 10", ...RX },
      { name: "Zorvix 10", composition: "Quelaxin Tablets 10 mg", batchLot: "BB1004" },
      "T. Zorvix 10 (Quelaxin Tablets 10 mg)",
    ],
    [
      "shows an ingredient printed without a strength as it is",
      { name: "T. Zorvix 10", ...RX },
      { name: "Zorvix 10", composition: "Quelaxin", batchLot: "BB1005" },
      "T. Zorvix 10 (Quelaxin)",
    ],
    [
      "has no strength when none is printed",
      { name: "T. Zorvix", ...RX },
      { name: "Zorvix", batchLot: "BB1006" },
      "T. Zorvix",
    ],
  ];
  // The prescription leaves the strength out, as it often does; the pack prints it.
  const STRENGTH: [string, Shown, Shown, string][] = [
    ["in its name", { name: "T. Zorvix", ...RX }, { name: "Zorvix 10", batchLot: "CC1001" }, "T. Zorvix 10"],
    ["with a unit", { name: "T. Zorvix", ...RX }, { name: "Zorvix 10 mg", batchLot: "CC1002" }, "T. Zorvix 10 mg"],
    ["of a known brand", { name: "T. Dolo", ...RX }, { name: "Dolo 650", batchLot: "CC1003" }, "T. Dolo 650"],
    [
      "of a generic",
      { name: "T. Paracetamol", ...RX },
      { name: "Paracetamol 650 mg", batchLot: "CC1005" },
      "T. Paracetamol 650 mg",
    ],
    [
      "in the composition, of another brand",
      { name: "T. Paracetamol", ...RX },
      { name: "Calpol", composition: "Paracetamol Tablets IP 500 mg", batchLot: "CC1006" },
      "T. Paracetamol 500 mg (Calpol)",
    ],
    [
      "in its name, with a composition",
      { name: "T. Zorvix", ...RX },
      { name: "Zorvix 10", composition: "Quelaxin Tablets", batchLot: "CC1007" },
      "T. Zorvix 10 (Quelaxin Tablets)",
    ],
    [
      "of a syrup",
      { name: "Syp. Zorvix", dose: "5 ml", frequency: "1-0-1" },
      { name: "Zorvix syrup 125 mg/5 ml", batchLot: "CC1013" },
      "Syp. Zorvix 125 mg/5 ml",
    ],
  ];
  it.each([...inOrders(ONE), ...inOrders(STRENGTH.map((c) => [`takes the strength ${c[0]}`, ...c.slice(1)] as never))])(
    "%s (%s)",
    async (_, order, [, prescribed, pack, name]: [string, Shown, Shown, string]) => {
      const { user, id, view } = await both(order, prescribed, pack);
      expect(await rows(user, id)).toEqual([{ name, batch: pack.batchLot }]);
      expect(warnings(view)).toEqual([]);
      expect(view.question?.kind).not.toBe("pair");
    },
    60_000,
  );

  it("takes no strength when two packs print two", async () => {
    const { user, id, view } = await both(
      "prescription first",
      { name: "T. Zorvix", ...RX },
      { name: "Zorvix 10", batchLot: "CC1008" },
      { name: "Zorvix 20", batchLot: "CC1009" },
    );
    const [row] = await rows(user, id);
    // The strength and the batch in the report are of one pack, and the reporter is told that there are two.
    expect(row).toEqual({ name: "T. Zorvix 10", batch: "CC1008" });
    expect(warnings(view).join(" ")).toContain("2 packs: Zorvix 10, batch CC1008; Zorvix 20, batch CC1009.");
    // The other one was taken: the strength is that pack's too.
    await say(user, id, view, "CC1009");
    expect(await rows(user, id)).toEqual([{ name: "T. Zorvix 20", batch: "CC1009" }]);
  }, 60_000);

  it("keeps the name typed in the form", async () => {
    const { user, id } = await both("prescription first", { name: "T. Zorvix", ...RX }, { name: "Zorvix 10" });
    const { c } = await loadCase(user, id);
    const values = toFormValues(c);
    values.suspectedMedicines[0].name = "Zorvix (strength not known)";
    await saveDraft(user, id, c.lockVersion, values);
    await show(user, id, "pack", { name: "Zorvix 10", batchLot: "CC1014" });
    expect(await rows(user, id)).toEqual([{ name: "Zorvix (strength not known)", batch: "CC1014" }]);
  }, 60_000);

  it.each(inOrders(["Zorvix-D 10", "Zorvix Plus 10", "Zorvix XR 10", "Zorvix-M 10"].map((n) => [n] as [string])))(
    "is asked about when the pack says %s (%s)",
    async (name, order) => {
      const { user, id, view } = await both(order, { name: "T. Zorvix 10", ...RX }, { name, batchLot: "BB1010" });
      expect(view.question?.text).toBe(
        name === "Zorvix XR 10"
          ? `The prescription says "T. Zorvix 10", the pack "${name}". Which one did the patient take?`
          : `Are "T. Zorvix 10" and "${name}" the same medicine?`,
      );
      const after = await say(user, id, view, view.question?.field === "taken" ? "BOTH" : "DIFFERENT");
      expect(after.question?.text).toBe("Which medicine is suspected of causing the reaction?");
      const known = Object.keys(after.question?.options ?? {});
      expect(known.sort()).toEqual(["T. Zorvix 10", name].sort());
      const [first] = await rows(user, id);
      // Nothing of the pack is written to the prescribed medicine.
      expect(first).toEqual(first.name === name ? { name, batch: "BB1010" } : { name: "T. Zorvix 10", batch: "" });
    },
    60_000,
  );
});

describe.skipIf(!hasTestDb)("the suspected medicine, answered in other words", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  async function asked() {
    const { user, id } = await draft();
    const view = await show(user, id, "prescription", { name: "T. Zorvix 10", ...RX }, { name: "T. Plimota 5", ...RX });
    expect(view.question?.kind).toBe("suspect");
    return { user, id, view };
  }
  /** The answer, with an AI reading that takes the words for a medicine's name, as a small model does. */
  async function answered(user: User, id: string, view: View, words: string, reads = true) {
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        updates: reads
          ? [
              {
                entity: "medicine",
                entityName: words,
                field: "name",
                value: words,
                sourceText: words,
                approximate: false,
                uncertain: false,
              },
            ]
          : [],
        roles: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    const after = await say(user, id, view, words);
    spy.mockRestore();
    return after;
  }

  it.each(["the white tablet", "blue strip", "the one for fever", "medicine", "2"])(
    "takes no name from: %s",
    async (words) => {
      const { user, id, view } = await asked();
      const after = await answered(user, id, view, words);
      expect(after.messages.at(-1)?.content).toMatch(/^No medicine name was found in this answer\..*“Not known”\.$/);
      expect(after.question?.key).toBe(view.question?.key);
      expect(Object.keys(after.question?.options ?? {})).toEqual(["T. Zorvix 10", "T. Plimota 5"]);
      const { c } = await loadCase(user, id);
      expect([...c.suspectedMedicines, ...c.concomitantProducts].map((m) => m.name)).not.toContain(words);
      // The question can be left: both medicines are in the report, and none is called the suspected one for certain.
      const left = await say(user, id, after, "Not known");
      expect(left.question?.key).not.toBe(view.question?.key);
      expect((await rows(user, id)).map((r) => r.name).sort()).toEqual(["T. Plimota 5", "T. Zorvix 10"]);
    },
    60_000,
  );

  it("says how to go on when an answer is not understood twice", async () => {
    const { user, id, view } = await asked();
    const once = await answered(user, id, view, "I think the first one", false);
    expect(once.messages.at(-1)?.content).toContain("Type the name of the suspected medicine");
    const twice = await answered(user, id, once, "I think the first one", false);
    expect(twice.messages.at(-1)?.content).toContain("“Not known”");
  }, 60_000);

  it.each([
    ["Zorv", "T. Zorvix 10"],
    ["the plimota", "T. Plimota 5"],
  ])(
    "knows %s for %s",
    async (words, name) => {
      const { user, id, view } = await asked();
      await answered(user, id, view, words);
      const { c } = await loadCase(user, id);
      expect(c.suspectedMedicines.map((m) => m.name)).toEqual([name]);
      expect(c.concomitantProducts).toHaveLength(1);
    },
    60_000,
  );

  it("adds a medicine that was not on the photos, as it was typed", async () => {
    const { user, id, view } = await asked();
    await answered(user, id, view, "Cetrizine");
    const { c } = await loadCase(user, id);
    expect(c.suspectedMedicines.map((m) => m.name)).toEqual(["Cetrizine"]);
    expect(c.concomitantProducts.map((m) => m.name).sort()).toEqual(["T. Plimota 5", "T. Zorvix 10"]);
  }, 60_000);
});
