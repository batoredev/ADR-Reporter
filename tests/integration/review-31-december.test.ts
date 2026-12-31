import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import type { CaseSnapshot } from "@/lib/domain/snapshot";
import * as provider from "@/server/ai/provider";
import { casePdf } from "@/server/api/files";
import { db } from "@/server/db";
import { getCaseDetails } from "@/server/workflow/case-details";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
/** What a photo shows of a medicine. A value that begins with "~" was hard to read. */
type Shown = Partial<Record<keyof Med | "composition", string>>;
type Photo = ["prescription" | "pack" | "LAB_REPORT" | "DISCHARGE_SUMMARY" | "OTHER", ...Shown[]];
/** What the reader returned of a message: whose detail, which one, its value, and the words it was read from. */
type Read = [name: string, field: string, value: string, quote?: string];

let reporter: User, reviewer: User;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (shown: string) => {
  const value = shown.replace(/^~/, "");
  return { ...none, value, sourceText: value, uncertain: shown !== value };
};
let shade = 0;
async function show(id: string, ...photos: Photo[]) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  for (const [kind, ...medicines] of photos) {
    shade++;
    const bytes = await sharp({
      create: { width: 400, height: 300, channels: 3, background: { r: shade % 255, g: 40, b: 210 } },
    })
      .png()
      .toBuffer();
    await uploadChatBatch(reporter, id, randomUUID(), [
      new File([new Uint8Array(bytes)], `${kind}-${shade}.png`, { type: "image/png" }),
    ]);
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
    expect(await processChatJob(id, reporter)).toEqual({ processed: true });
    spy.mockRestore();
  }
  return getReportChat(reporter, id);
}
/** Answers the open question, or tells something else, with what the reader made of it. */
async function say(id: string, content: string, updates: Read[] = [], roles: object[] = []) {
  const view = await getReportChat(reporter, id);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      updates: updates.map(([entityName, field, value, quote]) => ({
        entity: ["reactionManagement", "medicalHistory"].includes(field) ? "case" : "medicine",
        entityName,
        field,
        value,
        sourceText: quote ?? value,
        approximate: false,
        uncertain: false,
      })),
      roles,
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  const after = await sendReportChatMessage(reporter, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
  spy.mockRestore();
  return after;
}
async function start() {
  const { id } = await createDraft(reporter);
  await saveDraft(reporter, id, 0, form({ suspectedMedicines: [], concomitantProducts: [] }));
  return id;
}
async function wordsOf(bytes: Uint8Array) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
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
const reporterReads = (view: View) =>
  [...view.summary.attention, ...view.summary.info].map((n) => `${n.label}: ${n.message}`);
/** Sends the report as it stands, approves it, and gives what the reviewer read, the approved copy and the PDF. */
async function approve(id: string) {
  const { c } = await loadCase(reporter, id);
  await submitCase(reporter, id, { lockVersion: c.lockVersion, declaration: true });
  await claimCase(reviewer, id);
  const reviewerReads = (await getCaseDetails(reviewer, id)).reviewNotes.map((n) => `${n.label}: ${n.message}`);
  for (const item of Object.values(ChecklistItemKey))
    await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  await approveCase(reviewer, id);
  const version = await db.caseVersion.findFirstOrThrow({ where: { caseId: id }, orderBy: { versionNo: "desc" } });
  expect(version.reason).toBe("APPROVED");
  const bytes = await (await casePdf(reviewer, id, String(version.versionNo))).arrayBuffer();
  return {
    reviewerReads,
    report: version.snapshot as unknown as CaseSnapshot,
    pdf: await wordsOf(new Uint8Array(bytes)),
  };
}

// The four questions that docs/TEST_BRANCH_REVIEW_2026-12-31.md left open, each followed from the conversation to the
// approved PDF. The people are fictional, and Zorvix is an invented name.
describe.skipIf(!hasTestDb)("the open questions of the 31 December review, through approval and the PDF", () => {
  beforeAll(async () => {
    [reporter, reviewer] = await Promise.all(["pharmacist", "hod"].map((name) => userFor(`${name}@demo.test`)));
  });
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  describe("a typed brand and another brand of the same strength on a paper", () => {
    const crocin = { name: "Crocin 500", dose: "2 tablets", frequency: "1-0-1" };
    const papers = [
      ["prescription", "the prescription"],
      ["DISCHARGE_SUMMARY", "another document"],
      ["LAB_REPORT", "another document"],
    ] as const;
    const both = (paper: string) => `The report says "Dolo 500", ${paper} "Crocin 500": another brand of the medicine.`;

    it.each(papers)(
      "keeps the typed brand, and both people read of the other one: %s",
      async (paper, called) => {
        for (const typedFirst of [true, false]) {
          const id = await start();
          if (typedFirst) await say(id, "Dolo 500");
          let view = await show(id, [paper, crocin]);
          if (!typedFirst) view = await say(id, "The patient took Dolo 500", [["Dolo 500", "name", "Dolo 500"]]);
          expect(reporterReads(view).join(" ")).toContain(both(called));
          const { reviewerReads, report, pdf } = await approve(id);
          expect(report.suspectedMedicines.map((m) => [m.name, m.dose, m.frequency])).toEqual([
            ["Dolo 500", "2 tablets", "1-0-1"],
          ]);
          expect(reviewerReads.join(" ")).toContain(both(called));
          expect(pdf).toContain("Dolo 500");
          expect(pdf).not.toContain("Crocin");
        }
      },
      60_000,
    );

    it("keeps a brand typed in the form", async () => {
      const id = await start();
      const { c } = await loadCase(reporter, id);
      const row = { ...form().suspectedMedicines[0], name: "Dolo 500", batchLot: "" };
      await saveDraft(reporter, id, c.lockVersion, { ...toFormValues(c), suspectedMedicines: [row] });
      await show(id, ["prescription", crocin]);
      const { reviewerReads, report } = await approve(id);
      expect(report.suspectedMedicines.map((m) => m.name)).toEqual(["Dolo 500"]);
      expect(reviewerReads.join(" ")).toContain(both("the prescription"));
    });

    it("takes the brand of the paper once the reporter says so, and then has nothing to tell", async () => {
      const id = await start();
      await say(id, "Dolo 500");
      await show(id, ["prescription", crocin]);
      await say(id, "Sorry, it was Crocin 500", [["Crocin 500", "name", "Crocin 500"]]);
      const { reviewerReads, report } = await approve(id);
      expect(report.suspectedMedicines.map((m) => m.name)).toEqual(["Crocin 500"]);
      expect(reviewerReads.join(" ")).not.toContain("another brand");
    });

    it("still asks when a pack of the other brand is photographed too", async () => {
      const id = await start();
      await say(id, "Dolo 500");
      const view = await show(id, ["prescription", crocin], ["pack", { name: "Crocin 500", batchLot: "CR55555" }]);
      expect(view.question?.field).toBe("taken");
      await say(id, "Crocin 500");
      const { reviewerReads, report } = await approve(id);
      expect(report.suspectedMedicines.map((m) => [m.name, m.batchLot])).toEqual([["Crocin 500", "CR55555"]]);
      expect(reviewerReads.join(" ")).toContain('The report said "Dolo 500"');
    });

    it("changes nothing for a generic name, or for a brand that is only prescribed", async () => {
      const generic = await start();
      await say(generic, "Paracetamol 500 mg");
      await show(generic, ["prescription", crocin]);
      const prescribed = await start();
      await show(prescribed, ["prescription", crocin], ["pack", { name: "Calpol 500", batchLot: "CP55555" }]);
      for (const [id, name] of [
        [generic, "Crocin 500"],
        [prescribed, "Crocin 500 (Calpol 500)"],
      ]) {
        const { reviewerReads, report } = await approve(id);
        expect(report.suspectedMedicines.map((m) => m.name)).toEqual([name]);
        expect(reviewerReads.join(" ")).not.toContain("another brand");
      }
    });
  });

  describe("a medicine that was not given, in answer to how the reaction was treated", () => {
    /** Up to the question about treatment and history, with a suspected medicine and nothing about either. */
    async function askedAboutTreatment() {
      const id = await start();
      const { c } = await loadCase(reporter, id);
      const { suspectedMedicines } = form();
      const blank = { reactionManagement: "", medicalHistory: "" };
      await saveDraft(reporter, id, c.lockVersion, { ...toFormValues(c), ...blank, suspectedMedicines });
      let view = await getReportChat(reporter, id);
      for (let i = 0; i < 8 && view.question && view.question.field !== "treatmentHistory"; i++)
        view = await say(id, "not known");
      expect(view.question?.field).toBe("treatmentHistory");
      return id;
    }
    /** The reader calls it a treatment, whatever the words around it say. */
    const asTreatment = (name: string, quote: string) =>
      [
        [
          [name, "name", name, quote],
          [name, "usedToTreatReaction", "true", quote],
          ["", "reactionManagement", quote, quote],
        ] as Read[],
        [{ entityName: name, role: "TREATMENT", sourceText: quote }],
      ] as const;

    it.each([
      "Cetirizine 10 mg was not given",
      "Cetirizine wasn't given",
      "Cetirizine wasn\u2019t given",
      "We didn't give cetirizine",
      "No cetirizine was given",
      "Cetirizine could not be given",
      "Cetirizine couldn't be given",
      "Cetirizine was prescribed but the patient refused it",
      "Cetirizine was offered but she declined to take it",
      "Cetirizine was advised but never administered",
      "Cetirizine withheld",
      "Cetirizine was not needed",
    ])(
      "is no treatment in the report or the PDF: %s",
      async (text) => {
        const name = /cetirizine(?: 10 mg)?/i.exec(text)![0];
        for (const [updates, roles] of [asTreatment(name, text), [[], []] as const]) {
          const id = await askedAboutTreatment();
          const view = await say(id, text, [...updates], [...roles]);
          expect(view.messages.at(-1)?.content).not.toMatch(/given to treat/);
          const { report, pdf } = await approve(id);
          expect(report.concomitantProducts).toEqual([]);
          // Only in the reporter's own words, or not at all.
          expect(report.reaction.management ?? "").toBe(updates.length && report.reaction.management ? text : "");
          expect(pdf).not.toMatch(/Given for the reaction/i);
        }
      },
      60_000,
    );

    it.each([
      ["Gave cetirizine", ["cetirizine"]],
      ["Cetirizine 10 mg given, second dose not needed", ["Cetirizine 10 mg"]],
      ["Cetirizine given and not needed again", ["Cetirizine"]],
      ["Cetirizine withheld, hydrocortisone 100 mg IV given", ["hydrocortisone 100 mg"]],
    ])("keeps what was given: %s", async (text, given) => {
      const id = await askedAboutTreatment();
      await say(id, text);
      const { report } = await approve(id);
      expect(report.concomitantProducts.map((m) => [m.name, m.usedToTreatReaction])).toEqual(
        given.map((name) => [name, true]),
      );
    });

    it("does not lose a suspected medicine that was withheld after the reaction", async () => {
      const id = await start();
      const words = "Rash after Cefixime 200 mg tablet, cefixime withheld";
      await say(id, words, [["Cefixime 200 mg tablet", "name", "Cefixime 200 mg tablet"]]);
      const { report } = await approve(id);
      expect(report.suspectedMedicines.map((m) => m.name)).toEqual(["Cefixime 200 mg tablet"]);
    });
  });

  describe("an ingredient more that was hard to read", () => {
    const [one, two] = ["Telmisartan 40 mg", "Telmisartan 40 mg + Hydrochlorothiazide 12.5 mg"];
    const clear = { name: "Zorvix 40", composition: one, batchLot: "AA11111", expiryDate: "2028-01" };
    const unclear = { name: "Zorvix 40", composition: `~${two}`, batchLot: "BB22222", expiryDate: "2029-05" };
    const readings = `One photo says that it contains "${one}", and another, which was hard to read, "${two}".`;

    it.each([
      ["the clear one first", [clear, unclear]],
      ["the unclear one first", [unclear, clear]],
      ["a front without a batch number", [{ name: clear.name, composition: one }, unclear]],
    ])("both people read both, and no pack lends its batch number: %s", async (_, packs) => {
      const id = await start();
      const view = await show(id, ...packs.map((p): Photo => ["pack", p]));
      expect(reporterReads(view).join(" ")).toContain(readings);
      const { reviewerReads, report } = await approve(id);
      expect(reviewerReads.join(" ")).toContain(readings);
      const [medicine, ...more] = report.suspectedMedicines;
      expect(more).toEqual([]);
      const own = [clear, unclear].find((p) => p.batchLot === medicine.batchLot);
      expect(medicine.expiryDate).toBe(own?.expiryDate);
      expect(medicine.name).toContain(own?.composition.replace("~", ""));
    });

    it("has nothing to tell once a clear photo of the same batch, or the reporter, has settled it", async () => {
      const again = await start();
      await show(again, ["pack", unclear], ["pack", { ...unclear, composition: one }]);
      const chosen = await start();
      let view = await show(chosen, ["pack", clear], ["pack", unclear]);
      for (let i = 0; i < 8 && view.question && view.question.field !== "pack"; i++)
        view = await say(chosen, "not known");
      expect(view.question?.field).toBe("pack");
      await say(chosen, "AA11111");
      for (const id of [again, chosen]) {
        const { reviewerReads, report } = await approve(id);
        expect(report.suspectedMedicines.map((m) => m.name)).toEqual([`Zorvix 40 (${one})`]);
        expect(reviewerReads.join(" ")).not.toContain("hard to read");
      }
    });
  });

  describe("the two numbers of a mixture the other way round", () => {
    const contents = "Telmisartan 40 mg + Amlodipine 5 mg";

    it.each([
      ["typed", "The report"],
      ["prescribed", "The prescription"],
    ])("asks, and both read both orders as printed: %s", async (how, says) => {
      const id = await start();
      if (how === "typed") await say(id, "Zorvix 5/40");
      else await show(id, ["prescription", { name: "Zorvix 5/40" }]);
      const view = await show(id, ["pack", { name: "Zorvix 40/5", composition: contents, batchLot: "MX12345" }]);
      expect(view.question?.text).toBe(
        `${says} says "Zorvix 5/40", the pack "Zorvix 40/5". Which one did the patient take?`,
      );
      const { reviewerReads, report, pdf } = await approve(id);
      expect(reviewerReads.join(" ")).toContain(`${says} says "Zorvix 5/40", the pack "Zorvix 40/5"`);
      expect(report.suspectedMedicines.map((m) => [m.name, m.batchLot ?? ""])).toEqual([["Zorvix 5/40", ""]]);
      expect(pdf).toContain("Zorvix 5/40");
      expect(pdf).not.toContain("MX12345");
    });

    it("says so when the contents beside one order were read on the pack of the other", async () => {
      for (const [batch, name, told] of [
        ["QQ99999", "Zorvix 5/40", true],
        ["MX12345", "Zorvix 40/5", false],
      ] as const) {
        const id = await start();
        const view = await show(
          id,
          ["pack", { name: "Zorvix 5/40", batchLot: "QQ99999" }],
          ["pack", { name: "Zorvix 40/5", composition: contents, batchLot: "MX12345" }],
        );
        expect(view.question?.field).toBe("pack");
        await say(id, batch);
        const { reviewerReads, report } = await approve(id);
        expect(report.suspectedMedicines.map((m) => [m.name, m.batchLot])).toEqual([[`${name} (${contents})`, batch]]);
        const note = `"${contents}" in this name was read on the pack of "Zorvix 40/5", another product.`;
        expect(reviewerReads.join(" ").includes(note)).toBe(told);
      }
    });

    it("takes a mixed insulin written 30/70 and 70/30 as one, and another mixture as another", async () => {
      const same = await start();
      await show(
        same,
        ["prescription", { name: "Human Mixtard 30/70", dose: "10 units" }],
        ["pack", { name: "Human Mixtard 70/30", batchLot: "MX12345" }],
      );
      const { report } = await approve(same);
      expect(report.suspectedMedicines.map((m) => [m.name, m.dose, m.batchLot])).toEqual([
        ["Human Mixtard 30/70", "10 units", "MX12345"],
      ]);
      const other = await start();
      await show(other, ["prescription", { name: "Human Mixtard 30/70" }]);
      const view = await show(other, ["pack", { name: "Human Mixtard 50/50", batchLot: "MX55555" }]);
      expect(view.question?.field).toBe("taken");
    });
  });
});
