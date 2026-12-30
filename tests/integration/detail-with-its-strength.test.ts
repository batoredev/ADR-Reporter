import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, undoMedicinePair } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// "Crocin 500 twice daily" is said of the 500 mg tablet, also when the question was about Crocin 650, and the dose that a
// paper gives for Crocin 650 is not that of Crocin 500. How much and how often stay with the strength they were named with;
// what is missing is asked for.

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
/** The same with what the AI read in the words: the detail with a name, without one, or nothing. */
async function tell(user: User, id: string, view: View, content: string, updates: [string, string, string][]) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      updates: updates.map(([entityName, field, value]) => ({
        entity: "medicine",
        entityName,
        field,
        value,
        sourceText: value,
        approximate: false,
        uncertain: false,
      })),
      roles: [],
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  const after = await say(user, id, view, content);
  spy.mockRestore();
  return after;
}
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
/** Every medicine of the report with its dose and how often. */
const report = async (user: User, id: string) => {
  const v = await values(user, id);
  return [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => [m.name, m.dose, m.frequency].join(" | "));
};

describe.skipIf(!hasTestDb)("how much and how often stay with the strength they were said of", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => db.$disconnect());
  const PAPERS = ["LAB_REPORT", "prescription"] as const;
  const DOSE = { dose: "2 tablets", frequency: "1-0-1" };
  const reviewerReads = async (user: User, id: string) =>
    (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message);
  /** A paper with Crocin 650 and no dose, and the question about its details. */
  const askedAbout650 = async (paper: Paper | "prescription") => {
    const { user, id } = await start();
    const view = await say(user, id, await show(user, id, [paper, { name: "Crocin 650" }]), "not known");
    expect(view.question).toMatchObject({ field: "details", entityName: "Crocin 650" });
    return { user, id, view };
  };
  it.each([
    "The patient took Crocin 500 for rash",
    "She was given Crocin 500 for the rash.",
    "I took Crocin 500 to relieve the rash",
  ])("does not infer a suspect from treatment alone: %s", async (text) => {
    const { user, id } = await start();
    const view = await getReportChat(user, id);
    const after = await tell(user, id, view, text, [["Crocin 500", "name", "Crocin 500"]]);
    expect(after.question?.field).toBe("name");
    await getReportChat(user, id);
    const saved = await values(user, id);
    expect(saved.suspectedMedicines.filter((m) => m.name)).toHaveLength(0);
    expect(saved.concomitantProducts).toContainEqual(
      expect.objectContaining({ name: "Crocin 500", usedToTreatReaction: true }),
    );
  });

  it("asks before assuming that a different symptom was the reported reaction", async () => {
    const { user, id } = await start();
    const after = await tell(user, id, await getReportChat(user, id), "I took Crocin 500 to relieve the itching", [
      ["Crocin 500", "name", "Crocin 500"],
    ]);
    expect(after.question?.field).toBe("name");
    expect(await report(user, id)).toEqual([]);
  });

  it.each([
    "Crocin 500 was prescribed but never taken.",
    "Crocin 500 was not taken.",
    "The patient did not take Crocin 500.",
    "The patient didn't take Crocin 500",
    "No Crocin 500 was given",
  ])("does not promote a denied strength offered at the details question: %s", async (text) => {
    const { user, id, view } = await askedAbout650("prescription");
    await tell(user, id, view, text, [["Crocin 500", "name", "Crocin 500"]]);
    await getReportChat(user, id);
    expect(await report(user, id)).toEqual(["Crocin 650 |  | "]);
  });

  describe.each(PAPERS)("a denied schedule on the same product (%s)", (paper) => {
    it.each([
      "I did not take Crocin 650 twice daily",
      "He never took Crocin 650 twice daily",
      "The patient didn't take Crocin 650 twice daily",
      "The patient didnt take Crocin 650 twice daily",
      "The patient wasn\u2019t given Crocin 650 twice daily",
      "She was not given Crocin 650 twice daily",
      "Crocin 650 was never taken twice daily",
      "Crocin 650, not twice daily",
      "Not twice daily",
    ])("does not save a denied frequency, even if the reader returned it: %s", async (text) => {
      const { user, id, view } = await askedAbout650(paper);
      const after = await tell(user, id, view, text, [["Crocin 650", "frequency", "twice daily"]]);
      expect(after.messages.at(-1)?.content).not.toContain("frequency twice daily");
      await getReportChat(user, id);
      expect(await report(user, id)).toEqual(["Crocin 650 |  | "]);
    });

    it("keeps an affirmative frequency when a different one is denied", async () => {
      const { user, id, view } = await askedAbout650(paper);
      await tell(user, id, view, "Crocin 650 once daily, not twice daily", [["Crocin 650", "frequency", "once daily"]]);
      expect(await report(user, id)).toEqual(["Crocin 650 |  | once daily"]);
    });

    it("does not turn the denied schedule into a dose when extraction is empty", async () => {
      const { user, id, view } = await askedAbout650(paper);
      await tell(user, id, view, "He did not take Crocin 650 one tablet twice daily", []);
      expect(await report(user, id)).toEqual(["Crocin 650 |  | "]);
    });
  });

  it.each(["Crocin 650 once daily, then Crocin 500 twice daily", "Crocin 500 twice daily and Crocin 650 once daily"])(
    "keeps both schedules even if the reader misses the second strength: %s",
    async (text) => {
      const { user, id, view } = await askedAbout650("prescription");
      let next = await tell(user, id, view, text, []);
      if (next.question?.kind === "pair") next = await say(user, id, next, "DIFFERENT");
      if (next.question?.kind === "suspect") await say(user, id, next, "Crocin 500");
      await getReportChat(user, id);
      expect((await report(user, id)).sort()).toEqual(["Crocin 500 |  | twice daily", "Crocin 650 |  | once daily"]);
    },
  );

  it.each(["One tablet", "2 tablets", "One capsule"])(
    "keeps an early dose without guessing an action: %s",
    async (text) => {
      const { user, id } = await start();
      const view = await show(user, id, ["prescription", { name: "Crocin 650" }]);
      expect(view.question?.field).toBe("actionTaken");
      const after = await tell(user, id, view, text, []);
      expect(after.question?.field).toBe("actionTaken");
      await getReportChat(user, id);
      expect(await report(user, id)).toEqual(["Crocin 650 | " + text + " | "]);
    },
  );

  it.each(["The patient took Crocin 500", "She took Crocin 500."])(
    "honours an explicit typed brand even when the reader returns nothing: %s",
    async (text) => {
      const { user, id } = await start();
      const view = await show(user, id, ["prescription", { name: "Crocin 500" }]);
      await tell(user, id, view, text, []);
      const after = await show(user, id, ["pack", { name: "Calpol 500", batchLot: "PK77001" }]);
      expect(after.question?.field).toBe("taken");
      expect((await getReportChat(user, id)).question?.field).toBe("taken");
    },
  );

  it("shows the unknown pack of another medicine to both people after reload", async () => {
    const { user, id } = await start();
    await say(user, id, await getReportChat(user, id), "Zorvix 80 and Nuvix 10");
    const view = await show(
      user,
      id,
      ["pack", { name: "Nuvix 10", composition: "Amlodipine Tablets IP 10 mg", batchLot: "NV10001" }],
      ["pack", { name: "Cardomir 40", composition: "Telmisartan Tablets IP 40 mg", batchLot: "CM40004" }],
      ["pack", { name: "Velpran 40", composition: "Telmisartan Tablets IP 40 mg", batchLot: "VP20002" }],
    );
    expect(view.question?.kind).toBe("pack");
    await say(user, id, view, "not known");
    const after = await getReportChat(user, id);
    for (const notes of [after.summary.attention.map((n) => n.message), await reviewerReads(user, id)]) {
      expect(notes.join(" ")).toContain("It is not known which one the patient took");
      expect(notes.join(" ")).not.toContain("were used.");
    }
  });
  const READ: [string, (often: string) => [string, string, string][]][] = [
    ["nothing", () => []],
    ["only how often, without a name", (often) => [["", "frequency", often]]],
    ["how often, with the name asked about", (often) => [["Crocin 650", "frequency", often]]],
  ];

  describe.each(PAPERS)("typed when the details of another strength were asked for (%s)", (paper) => {
    it.each(
      [
        ["Crocin 500 twice daily, not Crocin 650", "Crocin 500", "", "twice daily"],
        ["Crocin 500 twice daily", "Crocin 500", "", "twice daily"],
        ["The patient took Crocin 500 twice daily for fever", "Crocin 500", "", "twice daily"],
        ["Crocin 500 mg twice a day", "Crocin 500 mg", "500 mg", "twice a day"],
        ["Crocin 500 one tablet twice daily", "Crocin 500", "one tablet", "twice daily"],
        ["He did not take Crocin 650, he took Crocin 500 twice daily", "Crocin 500", "", "twice daily"],
        ["Dolo 500 twice daily", "Dolo 500", "", "twice daily"],
      ].flatMap(([words, name, dose, often]) => READ.map(([ai, read]) => ({ words, name, dose, often, ai, read }))),
    )("$words (the AI read $ai)", async ({ words, name, dose, often, read }) => {
      const { user, id, view } = await askedAbout650(paper);
      const after = await tell(user, id, view, words, read(often));
      expect(await report(user, id)).toEqual([[name, dose, often].join(" | ")]);
      expect(after.question?.text).toMatch(/^Are "Crocin 650" and ".* 500(?: mg)?" the same medicine\?$/);
      expect((await reviewerReads(user, id)).join(" ")).toContain("not confirmed");
    });

    it.each([
      ["1 tablet twice daily", "1 tablet"],
      ["500 mg twice daily", "500 mg"],
      ["Crocin 650 twice daily", ""],
      ["Crocin twice daily", ""],
      ["Crocin 650 twice daily, not Crocin 500", ""],
    ])("is a detail of the one asked about: %s", async (words, dose) => {
      const { user, id, view } = await askedAbout650(paper);
      await tell(user, id, view, words, []);
      expect(await report(user, id)).toEqual([`Crocin 650 | ${dose} | twice daily`]);
    });

    it.each(["He took Crocin 650 and Crocin 500 twice daily", "Not Crocin 650, Crocin 500 twice daily"])(
      "is never put with the other of two that are named: %s",
      async (words) => {
        for (const [, read] of READ) {
          const { user, id, view } = await askedAbout650(paper);
          await tell(user, id, view, words, read("twice daily"));
          expect(await report(user, id)).toContain("Crocin 650 |  | ");
        }
      },
    );
  });

  it.each([
    ["Crocin 650 once daily and Crocin 500 once daily", "once daily", "once daily"],
    ["Crocin 650 twice daily and Crocin 500 once daily", "twice daily", "once daily"],
    ["Twice daily Crocin 650 and once daily Crocin 500", "twice daily", "once daily"],
  ])("leaves each with its own when both are in the report and read right: %s", async (words, high, low) => {
    const { user, id } = await start();
    await show(user, id, ["prescription", { name: "Crocin 650" }, { name: "Crocin 500" }]);
    await tell(user, id, await getReportChat(user, id), words, [
      ["Crocin 650", "frequency", high],
      ["Crocin 500", "frequency", low],
    ]);
    const rows = await report(user, id);
    for (const row of rows)
      expect(row).toBe(row.startsWith("Crocin 650") ? `Crocin 650 |  | ${high}` : `Crocin 500 |  | ${low}`);
  });

  it.each(["Crocin 500 twice daily", "The patient took Crocin 500 twice daily"])(
    "does not go to a pack of another strength that was taken instead: %s",
    async (words) => {
      const { user, id } = await start();
      const shown = await show(user, id, ["pack", { name: "Calpol 650", batchLot: "PK77001" }]);
      const asked = await say(user, id, shown, words);
      expect(asked.question?.field).toBe("taken");
      const after = await say(user, id, asked, "Calpol 650");
      expect(await report(user, id)).toEqual(["Calpol 650 |  | "]);
      expect(after.question?.options ?? {}).not.toHaveProperty("Crocin 500");
    },
  );

  it("goes to the pack of another brand with the same strength, as before", async () => {
    const { user, id } = await start();
    const shown = await show(user, id, ["pack", { name: "Calpol 500", batchLot: "PK77001" }]);
    await say(user, id, await say(user, id, shown, "Crocin 500 twice daily"), "Calpol 500");
    expect(await report(user, id)).toEqual(["Calpol 500 |  | twice daily"]);
  });

  it("leaves the batch number with its pack, when that pack was chosen by it and another was taken", async () => {
    const { user, id } = await start();
    let view = await show(
      user,
      id,
      ["pack", { name: "Crocin 650", batchLot: "PK77000", expiryDate: "2027-02" }],
      ["pack", { name: "Dolo 650", batchLot: "PK77001", expiryDate: "2028-03" }],
    );
    for (let i = 0; i < 4 && view.question?.field !== "packChoice" && !view.question?.options?.PK77001; i++)
      view = await say(user, id, view, "not known");
    view = await say(user, id, view, "PK77001");
    view = await say(user, id, view, "Crocin 500");
    expect(view.question?.field).toBe("taken");
    await say(user, id, view, "Crocin 500");
    expect((await values(user, id)).suspectedMedicines.map((m) => [m.name, m.batchLot, m.expiryDate.value])).toEqual([
      ["Crocin 500", "", ""],
    ]);
  });

  it("leaves the batch number with its pack when the prescribed one was taken, and brings it back after an undo", async () => {
    const { user, id } = await start();
    const lots = async () => (await values(user, id)).suspectedMedicines.map((m) => [m.name, m.batchLot]);
    let view = await show(user, id, ["pack", { name: "Dolo 500", batchLot: "PK77000" }]);
    view = await say(user, id, await say(user, id, view, "not known"), "not known");
    view = await show(user, id, ["pack", { name: "Dolo 500", batchLot: "PK77001" }]);
    view = await say(user, id, await say(user, id, view, "not known"), "PK77000");
    view = await show(user, id, ["prescription", { name: "Crocin 650", dose: "2 tablets" }]);
    view = await say(user, id, view, "Crocin 650");
    expect(await lots()).toEqual([["Crocin 650", ""]]);
    const { undoPair, revision, lockVersion } = view;
    await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
    await say(user, id, await getReportChat(user, id), "Dolo 500");
    expect(await lots()).toEqual([["Dolo 500", "PK77000"]]);
  });
  it("does not bring that batch number back with a later paper", async () => {
    const { user, id } = await start();
    let view = await show(user, id, ["pack", { name: "Dolo 500", batchLot: "PK77000" }]);
    view = await say(user, id, await say(user, id, view, "not known"), "not known");
    view = await show(user, id, ["pack", { name: "Dolo 500", batchLot: "PK77001" }]);
    view = await say(user, id, await say(user, id, view, "not known"), "PK77000");
    view = await show(user, id, ["prescription", { name: "Crocin 650", dose: "2 tablets" }]);
    await say(user, id, view, "Crocin 650");
    view = await show(user, id, ["LAB_REPORT", { name: "Calpol 650" }]);
    await say(user, id, view, "not known");
    expect((await values(user, id)).suspectedMedicines.map((m) => [m.name, m.batchLot])).toEqual([["Crocin 650", ""]]);
  });

  describe.each(PAPERS)("on a paper (%s)", (paper) => {
    it("does not fill the entry of another strength", async () => {
      const { user, id } = await start();
      await show(user, id, ["LAB_REPORT", { name: "Crocin 500" }], [paper, { name: "Crocin 650", ...DOSE }]);
      expect(await report(user, id)).toContain("Crocin 500 |  | ");
    });

    it("does not go to the typed strength when the two are the same medicine", async () => {
      const { user, id } = await start();
      await say(user, id, await getReportChat(user, id), "Crocin 500");
      const asked = await show(user, id, [paper, { name: "Crocin 650", ...DOSE }]);
      expect(asked.question?.field).toBe("pair");
      const view = await say(user, id, asked, "SAME");
      expect(await report(user, id)).toEqual(["Crocin 500 |  | "]);
      const said = `The report says "Crocin 500", ${paper === "prescription" ? "the prescription" : "another document"} "Crocin 650": another strength of the medicine. Check which one the patient took.`;
      expect(view.summary.attention.map((n) => n.message)).toContain(said);
      expect(await reviewerReads(user, id)).toContain(said);
    });

    it("goes to its own strength once the two are said to be different medicines", async () => {
      const { user, id } = await start();
      await tell(user, id, await getReportChat(user, id), "The patient took Crocin 500", [
        ["Crocin 500", "name", "Crocin 500"],
      ]);
      const asked = await show(user, id, [paper, { name: "Crocin 650", ...DOSE }]);
      await say(user, id, asked, "DIFFERENT");
      expect(await report(user, id)).toEqual(["Crocin 500 |  | ", "Crocin 650 | 2 tablets | 1-0-1"]);
    });

    it("makes way for the dose of the strength that a later prescription names", async () => {
      const { user, id } = await start();
      await show(user, id, [paper, { name: "Dolo 500", ...DOSE }]);
      await show(user, id, ["prescription", { name: "Crocin 650", dose: "1 tablet", frequency: "0-0-1" }]);
      expect(await report(user, id)).toEqual(["Crocin 650 | 1 tablet | 0-0-1"]);
    });

    it("is not asked about again after “the same medicine”", async () => {
      const { user, id } = await start();
      const shown = await show(user, id, [paper, { name: "Crocin 650", ...DOSE }]);
      const asked = await tell(user, id, shown, "The patient took Crocin 500", [["Crocin 500", "name", "Crocin 500"]]);
      expect(asked.question?.field).toBe("pair");
      const view = await say(user, id, asked, "SAME");
      expect(await report(user, id)).toEqual(["Crocin 500 |  | "]);
      for (const now of [view, await getReportChat(user, id)]) {
        expect(now.question?.field).not.toBe("pair");
        expect(now.question?.kind).not.toBe("suspect");
      }
    });

    it("is asked for again when it was taken out, also after “not known” to the rest", async () => {
      const { user, id } = await start();
      let view = await show(user, id, [paper, { name: "Crocin 650", ...DOSE }]);
      view = await say(user, id, view, "DRUG_WITHDRAWN");
      expect(view.question?.field).toBe("details");
      view = await say(user, id, view, "not known");
      view = await tell(user, id, view, "The patient took Crocin 500", [["Crocin 500", "name", "Crocin 500"]]);
      expect(view.question?.field).toBe("pair");
      view = await say(user, id, view, "SAME");
      expect(await report(user, id)).toEqual(["Crocin 500 |  | "]);
      expect(view.question?.text).toMatch(/^Crocin 500: dose and how often\?/);
    });

    it("does not open the question again under the name that was typed", async () => {
      const { user, id } = await start();
      let view = await show(user, id, [paper, { name: "Dolo 650", ...DOSE }]);
      for (const words of ["DRUG_WITHDRAWN", "not known", "The patient took Calpol 500"])
        view = await say(user, id, view, words);
      expect(view.question?.text).toBe('Are "Dolo 650" and "Calpol 500" the same medicine?');
      for (const words of ["SAME", "not known", "not known", "not known"]) {
        view = await say(user, id, view, words);
        expect(view.question?.field).not.toBe("pair");
        expect(await report(user, id)).toEqual(["Calpol 500 |  | "]);
      }
    });

    it("fills the entry of its own strength", async () => {
      const { user, id } = await start();
      await say(user, id, await getReportChat(user, id), "Crocin 650");
      await show(user, id, [paper, { name: "Crocin 650", ...DOSE }]);
      expect(await report(user, id)).toEqual(["Crocin 650 | 2 tablets | 1-0-1"]);
    });

    it.each(["XYT", "YXT"])("both people read that it is open whether two are one medicine: %s", async (order) => {
      const { user, id } = await start();
      let view = await getReportChat(user, id);
      for (const step of order)
        view =
          step === "X"
            ? await show(user, id, [paper, { name: "Crocin 650", ...DOSE }])
            : step === "Y"
              ? await show(user, id, ["prescription", { name: "Nuvix 10" }])
              : await tell(user, id, view, "The patient took Crocin 500", [["Crocin 500", "name", "Crocin 500"]]);
      const open =
        'It is not known yet whether "Crocin 650" and "Crocin 500" are the same medicine. They were entered as two medicines. Check which the patient took.';
      expect(view.question?.field).toBe("pair");
      expect(view.summary.attention.map((n) => n.message)).toContain(open);
      expect(await reviewerReads(user, id)).toContain(open);
      const after = await say(user, id, view, "DIFFERENT");
      expect(after.summary.attention.map((n) => n.message)).not.toContain(open);
    });
  });

  it("makes way when the product of a third paper was the one taken", async () => {
    const { user, id } = await start();
    let view = await show(user, id, ["prescription", { name: "Dolo 650", ...DOSE }]);
    view = await show(user, id, ["pack", { name: "Crocin 650", batchLot: "PK77000" }]);
    view = await show(user, id, ["DISCHARGE_SUMMARY", { name: "Calpol 500" }]);
    for (const words of ["DRUG_WITHDRAWN", "The patient took Crocin 500"]) view = await say(user, id, view, words);
    expect(view.question?.text).toMatch(/Which one did the patient take\?/);
    view = await say(user, id, view, "Calpol 500");
    expect(await report(user, id)).toEqual(["Calpol 500 |  | "]);
    expect(view.question?.text).toMatch(/^Calpol 500: dose/);
  });

  describe("two packs of one brand, and the other one was taken", () => {
    const packs = async (...before: Photo[]) => {
      const { user, id } = await start();
      if (before.length) await show(user, id, ...before);
      await show(
        user,
        id,
        ["pack", { name: "Calpol 650", batchLot: "PK77000" }],
        ["pack", { name: "Calpol 500", batchLot: "PK77001" }],
      );
      const view = await say(user, id, await getReportChat(user, id), "Calpol 650 twice daily");
      expect(view.question?.text).toMatch(/Which one did the patient take\?/);
      return { user, id, view };
    };
    it("does not keep how often the first one was taken", async () => {
      const { user, id, view } = await packs();
      expect((await report(user, id))[0]).toMatch(/twice daily$/);
      let after = await say(user, id, view, "PK77001");
      expect(await report(user, id)).toEqual(["Calpol 500 |  | "]);
      after = await say(user, id, after, "DRUG_WITHDRAWN");
      expect(after.question?.text).toMatch(/^Calpol 500: dose/);
    });
    it("has what a paper says of its own strength", async () => {
      const { user, id, view } = await packs(["LAB_REPORT", { name: "Calpol 500", frequency: "once daily" }]);
      await say(user, id, view, "Calpol 500");
      expect(await report(user, id)).toEqual(["Calpol 500 |  | once daily"]);
    });
  });

  describe("said of a name without a strength", () => {
    it("stays when a pack gives the entry its strength", async () => {
      const { user, id } = await start();
      const view = await say(user, id, await getReportChat(user, id), "Crocin twice daily");
      expect((await report(user, id))[0]).toMatch(/twice daily$/);
      await show(user, id, ["pack", { name: "Crocin 500", batchLot: "PK77001" }]);
      expect(await report(user, id)).toEqual(["Crocin 500 |  | twice daily"]);
      expect(view.question?.text).not.toMatch(/how often/);
    });
    it("is that of the strength asked about, and is asked for again when another one was taken", async () => {
      const { user, id } = await start();
      await show(user, id, ["prescription", { name: "Crocin 650" }]);
      let view = await say(user, id, await getReportChat(user, id), "Crocin twice daily");
      expect(await report(user, id)).toEqual(["Crocin 650 |  | twice daily"]);
      view = await show(user, id, ["pack", { name: "Crocin 500", batchLot: "PK77001" }]);
      expect(view.question?.field).toBe("taken");
      view = await say(user, id, view, "Crocin 500");
      expect(await report(user, id)).toEqual(["Crocin 500 |  | "]);
      const { undoPair, revision, lockVersion } = view;
      await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
      expect(await report(user, id)).toEqual(["Crocin 650 |  | twice daily"]);
    });
    it("comes back with its strength when the choice of the other pack is undone", async () => {
      const { user, id } = await start();
      await show(user, id, ["prescription", { name: "Crocin 650", ...DOSE }]);
      let view = await show(user, id, ["pack", { name: "Crocin 500", batchLot: "PK77001" }]);
      view = await say(user, id, view, "Crocin 500");
      expect(await report(user, id)).toEqual(["Crocin 500 |  | "]);
      const { undoPair, revision, lockVersion } = view;
      await undoMedicinePair(user, id, { id: undoPair!.id, revision, lockVersion });
      expect(await report(user, id)).toEqual(["Crocin 650 | 2 tablets | 1-0-1"]);
    });
  });

  it("keeps the route with its form", async () => {
    const { user, id } = await start();
    await say(user, id, await getReportChat(user, id), "Pantoprazole 40 mg tablet");
    const view = await show(user, id, [
      "LAB_REPORT",
      { name: "Pantoprazole 40 mg injection", dose: "1 vial", route: "Intravenous" },
    ]);
    if (view.question?.field === "pair") await say(user, id, view, "SAME");
    const [row] = (await values(user, id)).suspectedMedicines;
    expect(row.name).toBe("Pantoprazole 40 mg tablet");
    expect(row.dose).not.toBe("1 vial");
    expect(row.route).not.toMatch(/intravenous/i);
  });
});
