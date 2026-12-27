import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// A combination is one medicine only when every ingredient has its own strength. One ingredient is changed at a time, and
// the photos come in both orders: the reporter sees both readings, and the prescription is never rewritten.

type User = Awaited<ReturnType<typeof userFor>>;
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

const AC = "Amoxicillin 500 mg + Clavulanic acid 125 mg tablet";
const SYRUP = "Amoxicillin 200 mg + Clavulanic acid 28.5 mg per 5 ml syrup";
const TRIPLE = "Telmisartan 40 mg + Amlodipine 5 mg + Hydrochlorothiazide 12.5 mg";
/** Both photos, in one order: the entries of the report and what the reporter is told. */
async function readBoth(prescribed: Shown, pack: Shown, packFirst: boolean) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  const photos = [
    () => show(user, id, "prescription", prescribed),
    () => show(user, id, "pack", { ...pack, batchLot: "QK70551", expiryDate: "2027-08" }),
  ];
  for (const add of packFirst ? photos.reverse() : photos) await add();
  const view = await getReportChat(user, id);
  const { c } = await loadCase(user, id);
  return {
    entries: c.suspectedMedicines.map((m) => [m.name, m.batchLot ?? ""]),
    asked: view.question?.kind,
    question: view.question?.text ?? "",
    strengths: view.summary.attention.map((n) => n.message).filter((m) => /different strengths/.test(m)),
  };
}

describe.skipIf(!hasTestDb)("the strengths of a combination on the prescription and on the pack", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each([
    ["the ingredients in the other order", AC, { name: "Clavulanic acid 125 mg + Amoxicillin 500 mg tablet" }],
    ["grams for milligrams", AC, { name: "Amoxicillin 0.5 g + Clavulanic acid 0.125 g tablet" }],
    ["the volume once or twice", SYRUP, { name: "Amoxicillin 200 mg/5 ml + Clavulanic acid 28.5 mg/5 ml syrup" }],
    ["amounts after the names", "Glimepiride/Metformin 2 mg/500 mg", { name: "Glimepiride 2 mg + Metformin 500 mg" }],
    [
      "a brand with the sum of both",
      AC,
      {
        name: "Augmentin 625 Duo",
        composition: "Amoxycillin 500 mg + Potassium Clavulanate Diluted equivalent to Clavulanic Acid 125 mg",
      },
    ],
    [
      "a label that says what 5 ml contains",
      "Calpol 120 mg/5 ml suspension",
      { name: "Calpol", composition: "Each 5 ml contains Paracetamol IP 120 mg" },
    ],
  ] as [string, string, Shown][])(
    "are the same with %s",
    async (_, prescribed, pack) => {
      for (const packFirst of [false, true]) {
        const got = await readBoth({ name: prescribed }, pack, packFirst);
        expect(got.entries).toEqual([[expect.stringContaining(prescribed), "QK70551"]]);
        expect(got.strengths).toEqual([]);
        expect(got.asked).not.toBe("pair");
      }
    },
    60_000,
  );

  it.each([
    ["the amounts swapped", AC, { name: "Amoxicillin 125 mg + Clavulanic acid 500 mg tablet" }],
    ["one amount changed", AC, { name: "Amoxicillin 500 mg + Clavulanic acid 62.5 mg tablet" }],
    ["another volume", SYRUP, { name: "Amoxicillin 200 mg + Clavulanic acid 28.5 mg per 1 ml syrup" }],
    ["two of three swapped", TRIPLE, { name: "Telmisartan 40 mg + Amlodipine 12.5 mg + Hydrochlorothiazide 5 mg" }],
    ["one brand in another strength", "Augmentin 625 Duo", { name: "Augmentin 1000 Duo" }],
    [
      "the difference only in the printed composition",
      AC,
      { name: "Augmentin Duo", composition: "Amoxycillin 875 mg + Clavulanic Acid 125 mg" },
    ],
  ] as [string, string, Shown][])(
    "are shown to the reporter, both of them, and asked about, with %s",
    async (_, prescribed, pack) => {
      for (const packFirst of [false, true]) {
        const { entries, question } = await readBoth({ name: prescribed }, pack, packFirst);
        expect(question).toContain(`The prescription says "${prescribed}", the pack "`);
        expect(question).toContain(pack.composition ?? pack.name!);
        // The prescribed name never takes a strength or the batch from the pack.
        expect(entries).toHaveLength(1);
        const [name, batch] = entries[0];
        if (!packFirst) expect([name, batch]).toEqual([prescribed, ""]);
        else expect([name?.includes(pack.composition ?? pack.name!), batch]).toEqual([true, "QK70551"]);
      }
    },
    60_000,
  );

  it("never names a brand of one strength with the composition of another", async () => {
    for (const packFirst of [false, true]) {
      const composition = "Amoxycillin 875 mg + Clavulanic Acid 125 mg";
      const pack = { name: "Augmentin 1000 Duo", composition };
      const { entries } = await readBoth({ name: "Augmentin 625 Duo" }, pack, packFirst);
      expect(entries).toEqual([
        packFirst ? [`Augmentin 1000 Duo (${composition})`, "QK70551"] : ["Augmentin 625 Duo", ""],
      ]);
    }
  }, 60_000);

  it.each([
    ["an ingredient less", AC, "Amoxicillin 500 mg tablet"],
    ["an ingredient more", "Telmisartan 40 mg + Amlodipine 5 mg", TRIPLE],
    [
      "another ingredient",
      "Telmisartan 40 mg + Hydrochlorothiazide 12.5 mg",
      "Telmisartan 40 mg + Chlorthalidone 12.5 mg",
    ],
    ["another salt", "Metoprolol tartrate 50 mg + Amlodipine 5 mg", "Metoprolol succinate 50 mg + Amlodipine 5 mg"],
  ])(
    "are not compared but asked about with %s, and no batch is taken over",
    async (_, prescribed, pack) => {
      for (const packFirst of [false, true]) {
        const { entries, asked } = await readBoth({ name: prescribed }, { name: pack }, packFirst);
        expect(asked).toBe("pair");
        expect(entries).toEqual([packFirst ? [pack, "QK70551"] : [prescribed, ""]]);
      }
    },
    60_000,
  );

  it("are asked about with another form, and no note repeats the question", async () => {
    for (const [prescribed, pack] of [
      ["Amoxicillin 250 mg tablet", "Amoxicillin 250 mg/5 ml syrup"],
      ["Amoxicillin 500 mg tablet", "Amoxicillin 250 mg capsule"],
    ])
      for (const packFirst of [false, true]) {
        const { strengths, asked } = await readBoth({ name: prescribed }, { name: pack }, packFirst);
        expect([prescribed, pack, asked, strengths]).toEqual([prescribed, pack, "pair", []]);
      }
  }, 60_000);

  // The prescription gives the dose of an injection, the label what is in a millilitre.
  it.each([
    ["Inj. Gentamicin 80 mg", { name: "Genticyn", composition: "Gentamicin Injection IP 40 mg/ml" }],
    ["Inj. Insulin Glargine 10 units", { name: "Lantus", composition: "Insulin Glargine Injection 100 IU/ml" }],
  ] as [string, Shown][])(
    "are no two strengths when a dose is given from a vial: %s",
    async (prescribed, pack) => {
      for (const packFirst of [false, true]) {
        const got = await readBoth({ name: prescribed }, pack, packFirst);
        expect(got.entries).toEqual([[expect.stringContaining(prescribed), "QK70551"]]);
        expect([got.asked === "pair", got.strengths]).toEqual([false, []]);
      }
    },
    60_000,
  );
});
