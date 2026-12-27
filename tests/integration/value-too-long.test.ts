import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import type { CurrentUser } from "@/server/auth/current-user";
import * as provider from "@/server/ai/provider";
import { db } from "@/server/db";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type Medicine = ChatExtraction["medications"][number];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string) => ({ ...none, value, sourceText: value });

/**
 * The reader copies what is written, up to 4,000 characters; the form takes 100 for a dose. One value that does not fit
 * is left out with a note, and the rest of the page is in the report.
 */
describe.skipIf(!hasTestDb)("a value on a photo that the form does not take", () => {
  let reporter: CurrentUser;
  let shade = 0;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    reporter = await userFor("pharmacist@demo.test");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  async function addPhoto(
    id: string,
    documentType: "PRESCRIPTION" | "MEDICINE_PACK",
    details: Partial<Medicine>,
    more: object = {},
  ) {
    const { output } = await provider.configuredProviders({ AI_PROVIDER: "fixture" })[0].generate({
      task: "extract-document",
      system: "",
      prompt: "",
      schema: chatExtractionSchema,
    });
    shade++;
    const bytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: shade * 4, g: 90, b: 20 } },
    })
      .png()
      .toBuffer();
    await uploadChatBatch(reporter, id, randomUUID(), [
      new File([new Uint8Array(bytes)], `photo-${shade}.png`, { type: "image/png" }),
    ]);
    const blank = Object.fromEntries(Object.keys(output.medications[0]).map((key) => [key, none]));
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        ...output,
        documentType,
        patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
        documentDate: null,
        investigations: [],
        medications: [{ ...blank, ...details }],
        extraFields: [],
        ...more,
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    expect(await processChatJob(id, reporter)).toEqual({ processed: true });
    spy.mockRestore();
  }
  const long = "one tablet after food in the morning and one at night, then stop ".repeat(6).trim();
  const instruction =
    "1 tablet after breakfast and 1 tablet after dinner for 5 days, then 1 tablet daily after dinner for 10 days, then stop";
  const extra = (field: string, value: string) => ({
    extraFields: [{ entity: "medicine", medicationIndex: 0, field, reading: read(value) }],
  });
  const patient = { initials: none, age: none, ageUnit: none, gender: none, weightKg: none };
  const tests = (...rows: [string, string][]) => ({
    investigations: rows.map(([testName, result]) => ({ testName: read(testName), result: read(result), date: none })),
  });
  const empty = {
    suspectedMedicines: [],
    investigations: [],
    patientInitials: "",
    ageValue: "",
    ageUnit: "",
    weightKg: "",
    reactionTerms: "",
  } as const;
  async function start() {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form({ ...empty, suspectedMedicines: [], investigations: [] }));
    return id;
  }
  const medicinesOf = async (id: string) => {
    const { suspectedMedicines, concomitantProducts } = toFormValues((await loadCase(reporter, id)).c);
    return [...suspectedMedicines, ...concomitantProducts];
  };

  it.each<[string, Partial<Medicine>, object, RegExp]>([
    ["a long frequency", { frequency: read(instruction) }, {}, /1 tablet after breakfast.*under 100 characters/],
    ["a long dose", { dose: read(long) }, {}, /one tablet after food.*under 100 characters/],
    ["a long rechallenge dose", {}, extra("rechallengeDose", long), /one tablet after food.*under 100 characters/],
    ["a long indication", { indication: read(long) }, {}, /one tablet after food.*under 200 characters/],
    ["a long test name", {}, tests([long, "12"]), /longer name than the form takes: "one tablet after food/],
    ["a long test result", {}, tests(["Serum creatinine", long]), /one tablet after food.*under 300 characters/],
    ["an impossible weight", {}, { patient: { ...patient, weightKg: read("5200000") } }, /5200000.*kg/],
    [
      "an impossible age",
      {},
      { patient: { ...patient, age: read("999"), ageUnit: read("YEARS") } },
      /999.*whole number/,
    ],
  ])(
    "%s is left out with a note, and the medicine is in the report",
    async (_what, details, more, told) => {
      const id = await start();
      await addPhoto(
        id,
        "PRESCRIPTION",
        { name: read("Telmisartan 40 mg tablet"), duration: read("5 days"), ...details },
        more,
      );
      expect((await medicinesOf(id)).map((m) => m.name)).toEqual(["Telmisartan 40 mg tablet"]);
      const { summary } = await getReportChat(reporter, id);
      expect(summary.attention.map((n) => n.message).join("\n")).toMatch(told);
    },
    60_000,
  );

  it.each([
    ["the long one first", [instruction, "Twice daily"]],
    ["the long one second", ["Twice daily", instruction]],
  ])(
    "of two photos the frequency that fits is used, %s",
    async (_what, frequencies) => {
      const id = await start();
      // Both wait for the choice of the suspected medicine, so that they are filled in together.
      for (const frequency of frequencies)
        await addPhoto(id, "PRESCRIPTION", { name: read("Telmisartan 40 mg tablet"), frequency: read(frequency) });
      expect(await medicinesOf(id)).toMatchObject([{ frequency: "Twice daily" }]);
      const { summary } = await getReportChat(reporter, id);
      expect(summary.attention.map((n) => n.message).join("\n")).toMatch(/1 tablet after breakfast/);
    },
    60_000,
  );

  it("the reporter's own short answer settles it", async () => {
    const id = await start();
    await addPhoto(id, "PRESCRIPTION", { name: read("Telmisartan 40 mg tablet"), frequency: read(instruction) });
    const view = await getReportChat(reporter, id);
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        updates: [
          {
            entity: "medicine",
            entityName: "Telmisartan",
            field: "frequency",
            value: "Twice daily",
            sourceText: "Telmisartan was taken twice daily",
            approximate: false,
            uncertain: false,
          },
        ],
        roles: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    await sendReportChatMessage(reporter, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content: "Telmisartan was taken twice daily",
      questionKey: null,
    });
    expect(await medicinesOf(id)).toMatchObject([{ frequency: "Twice daily" }]);
    const { summary } = await getReportChat(reporter, id);
    expect(summary.attention.map((n) => n.message).join("\n")).not.toMatch(/after breakfast/);
  }, 60_000);

  it.each(["N/A", "null", "   ", "Not visible"])(
    "a medicine is never called %j",
    async (word) => {
      const id = await start();
      await addPhoto(id, "PRESCRIPTION", { name: read(word), dose: read("1 tablet") });
      expect(await medicinesOf(id)).toEqual([]);
      const { summary } = await getReportChat(reporter, id);
      expect(summary.attention.map((n) => n.message).join("\n")).toMatch(/no medicine name/);
      const other = await start();
      await addPhoto(other, "PRESCRIPTION", {
        name: read("Telmisartan 40 mg tablet"),
        dose: read(word),
        frequency: read(word),
        startDate: read(word),
      });
      expect(await medicinesOf(other)).toMatchObject([
        { name: "Telmisartan 40 mg tablet", dose: "", frequency: "", startDate: { value: "" } },
      ]);
    },
    60_000,
  );

  it("a whole name where the initials belong is stored as initials only", async () => {
    const id = await start();
    await addPhoto(
      id,
      "PRESCRIPTION",
      { name: read("Telmisartan 40 mg tablet") },
      { patient: { ...patient, initials: read("Fictional Longname Patient") } },
    );
    const { c } = await loadCase(reporter, id);
    expect(c.patientInitials).toBe("F.L.");
    expect((await medicinesOf(id)).map((m) => m.name)).toEqual(["Telmisartan 40 mg tablet"]);
    const runs = await db.extractionRun.findMany({ where: { document: { caseId: id } }, include: { items: true } });
    const chat = await db.reportChat.findUniqueOrThrow({ where: { caseId: id }, include: { messages: true } });
    expect(JSON.stringify([runs, chat])).not.toMatch(/Longname/);
    // A second paper of the same patient, with the initials, is not another patient's.
    await addPhoto(
      id,
      "PRESCRIPTION",
      { name: read("Telmisartan 40 mg tablet"), indication: read("Hypertension") },
      { patient: { ...patient, initials: read("F.L.") } },
    );
    expect(await medicinesOf(id)).toMatchObject([{ indication: "Hypertension" }]);
  }, 60_000);

  it("a whole name of another patient still keeps the page out", async () => {
    const id = await start();
    const c = (await loadCase(reporter, id)).c;
    await saveDraft(reporter, id, c.lockVersion, { ...toFormValues(c), patientInitials: "R.K." });
    await addPhoto(
      id,
      "PRESCRIPTION",
      { name: read("Telmisartan 40 mg tablet") },
      { patient: { ...patient, initials: read("Fictional Longname Patient") } },
    );
    expect(await medicinesOf(id)).toEqual([]);
    const { summary } = await getReportChat(reporter, id);
    const told = summary.attention.map((n) => n.message).join("\n");
    expect(told).toMatch(/shows patient initials F\.L\., but the report is for R\.K\./);
    expect(told).not.toMatch(/Longname/);
  }, 60_000);

  // Labels of vitamins and mixtures: the same for 250 characters, and another medicine by the last ingredient.
  const label = (last: string) =>
    `Vitaplex capsule (Thiamine Mononitrate IP 10 mg, Riboflavin IP 10 mg, Pyridoxine Hydrochloride IP 3 mg, Niacinamide IP 45 mg, Calcium Pantothenate IP 50 mg, Cyanocobalamin IP 15 mcg, Zinc Sulphate Monohydrate IP 41.4 mg, Ascorbic Acid IP 150 mg, ${last})`;
  it.each([
    ["two labels that differ at the end only are two medicines", ["Folic Acid IP 1.5 mg", "Paracetamol IP 325 mg"], 2],
    ["two photos of one label are one medicine", ["Folic Acid IP 1.5 mg", "Folic Acid IP 1.5 mg"], 1],
  ] as [string, string[], number][])(
    "%s, though both are too long for the form",
    async (_what, last, entries) => {
      const id = await start();
      const c = (await loadCase(reporter, id)).c;
      const suspected = { ...emptySuspectedMedicine(), name: "Amoxicillin 500 mg capsule" };
      await saveDraft(reporter, id, c.lockVersion, { ...toFormValues(c), suspectedMedicines: [suspected] });
      for (const [i, end] of last.entries())
        await addPhoto(id, "PRESCRIPTION", { name: read(label(end)), dose: read(`${i + 1} capsule`) });
      const names = (await medicinesOf(id)).map((m) => m.name).filter((name) => !name.startsWith("Amoxicillin"));
      expect(names).toHaveLength(entries);
      expect(new Set(names).size).toBe(entries);
      names.forEach((name, i) => {
        expect(name.length).toBeLessThanOrEqual(200);
        expect(name).toMatch(/^Vitaplex capsule /);
        expect(name).toContain(last[i]);
      });
      // The name is printed without its middle, so the whole of it is shown for a check, once for each entry.
      const told = (await getReportChat(reporter, id)).summary.attention.map((n) => n.message);
      for (const end of new Set(last))
        expect(told.filter((m) => /longer/.test(m) && m.includes(label(end)))).toHaveLength(1);
      // Two that are alike to the last ingredient are named for a look as well.
      expect(told.filter((m) => /similar names but were kept as different/.test(m))).toHaveLength(entries - 1);
    },
    60_000,
  );

  it("a pack named by its brand and a long composition is told in full, and a second photo makes no second entry", async () => {
    const id = await start();
    const composition = label("Folic Acid IP 1.5 mg").replace(/^Vitaplex capsule \(|\)$/g, "");
    for (const batchLot of [read("VX4471"), none])
      await addPhoto(id, "MEDICINE_PACK", { name: read("Vitaplex"), batchLot }, extra("composition", composition));
    const [row, ...more] = await medicinesOf(id);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ batchLot: "VX4471" });
    expect(row.name).toMatch(/^Vitaplex \(Thiamine .* … .*Folic Acid IP 1\.5 mg\)$/);
    expect(row.name.length).toBeLessThanOrEqual(200);
    const { summary } = await getReportChat(reporter, id);
    expect(summary.attention.filter((n) => n.message.includes(composition))).toHaveLength(1);
  }, 60_000);

  it("a route that is too long gives way to the one that follows from the form", async () => {
    const id = await start();
    await addPhoto(id, "PRESCRIPTION", { name: read("Telmisartan 40 mg tablet"), route: read(long) });
    expect(await medicinesOf(id)).toMatchObject([{ name: "Telmisartan 40 mg tablet", route: "Oral" }]);
  }, 60_000);

  it.each<[string, Partial<Medicine>]>([
    ["manufacturer", { manufacturer: read(long) }],
    ["batch number", { batchLot: read(long) }],
  ])(
    "a long %s on a pack does not keep the medicine out",
    async (_what, details) => {
      const id = await start();
      await addPhoto(id, "MEDICINE_PACK", { name: read("Telmisartan 40 mg tablet"), ...details });
      expect((await medicinesOf(id)).map((m) => m.name)).toEqual(["Telmisartan 40 mg tablet"]);
    },
    60_000,
  );

  it("the other details and tests of the page are in the report, and so is what the next photo adds", async () => {
    const id = await start();
    await addPhoto(
      id,
      "PRESCRIPTION",
      {
        name: read("Telmisartan 40 mg tablet"),
        dose: read("1 tablet"),
        frequency: read(instruction),
        route: read("Oral"),
      },
      tests([long, "12"], ["Serum creatinine", "2.1 mg/dL"]),
    );
    expect(await medicinesOf(id)).toMatchObject([{ dose: "1 tablet", route: "Oral", frequency: "" }]);
    const values = toFormValues((await loadCase(reporter, id)).c);
    // The result is worth keeping: only the name of its test is shortened, and that can be seen.
    expect(values.investigations.map((t) => [t.testName, t.result])).toEqual([
      [expect.stringMatching(/^one tablet after food.{0,120} … .{0,90}then stop$/), "12"],
      ["Serum creatinine", "2.1 mg/dL"],
    ]);
    await saveDraft(reporter, id, (await loadCase(reporter, id)).c.lockVersion, { ...values, weightKg: "52" });
    await addPhoto(id, "PRESCRIPTION", { name: read("Telmisartan 40 mg tablet"), indication: read("Hypertension") });
    expect(await medicinesOf(id)).toMatchObject([{ dose: "1 tablet", indication: "Hypertension" }]);
  }, 60_000);
});
