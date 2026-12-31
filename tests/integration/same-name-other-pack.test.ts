import { randomUUID } from "node:crypto";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { notesForReviewer } from "@/server/workflow/report-summary";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// "Are Crocin 500 and Crocin 650 the same medicine?" is about two written names. That they are the same says nothing about
// a pack: the batch of a pack of 500 mg never stands with the 650 mg that was typed, unless the reporter says so.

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
const told = (view: View) => view.summary.attention.map((n) => n.message).join(" ");
const reviewerReads = async (user: User, id: string) =>
  (await notesForReviewer(db, id, await values(user, id))).map((n) => n.message).join(" ");
/** What the approved version has, when the report is sent as it is. */
async function approved(user: User, id: string) {
  await submitCase(user, id, { lockVersion: (await loadCase(user, id)).c.lockVersion, declaration: true });
  const reviewer = await userFor("hod@demo.test");
  await claimCase(reviewer, id);
  for (const item of Object.values(ChecklistItemKey))
    await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  const { versionNo } = await approveCase(reviewer, id, 1);
  const { snapshot } = await db.caseVersion.findFirstOrThrow({ where: { caseId: id, versionNo } });
  return (snapshot as { suspectedMedicines: { name: string; batchLot: string | null }[] }).suspectedMedicines;
}

const LOT = { batchLot: "PK77001", expiryDate: "2027-08", manufacturer: "Sava" };
const PACK = "Calpol 500";
const PACKED = `${PACK} | PK77001 | 2027-08 | Sava`;
const NAMES = [
  ["Crocin 500", "Crocin 650"],
  ["Calpol 500", "Calpol 650"],
] as const;
const PAPERS = ["prescription", "LAB_REPORT", "OTHER"] as const;
const CONTENTS = [undefined, "Paracetamol Tablets IP 500 mg"] as const;

describe.skipIf(!hasTestDb)("two written names that are the same medicine, and a pack that fits only one", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  const pack = (composition?: string): Photo => [
    "pack",
    { name: PACK, ...LOT, ...(composition ? { composition } : {}) },
  ];
  /** The paper, the typed name and the pack, and "the same medicine" to the two names. */
  async function same(paper: (typeof PAPERS)[number], [written, typed]: (typeof NAMES)[number], composition?: string) {
    const { user, id } = await start();
    let view = await say(user, id, await show(user, id, [paper, { name: written }]), typed);
    view = await show(user, id, pack(composition));
    expect(view.question?.text).toBe(`Are "${written}" and "${typed}" the same medicine?`);
    return { user, id, view: await say(user, id, view, "SAME") };
  }
  const cases = PAPERS.flatMap((paper) =>
    NAMES.flatMap((names) => CONTENTS.map((composition) => [paper, names[1], composition, names] as const)),
  );

  it.each(cases)(
    "asks which one was taken, and keeps the pack apart: %s, %s, %s",
    async (paper, typed, composition, names) => {
      const { user, id, view } = await same(paper, names, composition);
      const question = `The report says "${typed}", the pack "${PACK}". Which one did the patient take?`;
      for (const now of [view, await getReportChat(user, id)]) {
        expect(now.question?.text).toBe(question);
        expect(await report(user, id)).toEqual([`${typed} |  |  | `]);
        expect(told(now)).toContain("Check which one the patient took.");
      }
      expect(await reviewerReads(user, id)).toContain("Check which one the patient took.");
      expect(await approved(user, id)).toEqual([expect.objectContaining({ name: typed, batchLot: null })]);
    },
    60_000,
  );

  it.each(cases)(
    "has what was taken with its own details: %s, %s, %s",
    async (paper, typed, composition, names) => {
      for (const [said, rows] of [
        [typed, [`${typed} |  |  | `]],
        [PACK, [PACKED]],
      ] as const) {
        const { user, id, view } = await same(paper, names, composition);
        const after = await say(user, id, view, said);
        expect(after.question?.field).not.toBe("taken");
        for (const now of [after, await getReportChat(user, id)]) {
          expect(now.question?.field).not.toBe("pair");
          expect((await report(user, id)).map((r) => r.replace(/ \([^)]*\)/, ""))).toEqual(rows);
        }
      }
    },
    60_000,
  );

  it.each(PAPERS)("without a pack the two are one entry, and nothing more is asked: %s", async (paper) => {
    for (const [written, typed] of NAMES) {
      const { user, id } = await start();
      let view = await say(user, id, await show(user, id, [paper, { name: written }]), typed);
      view = await say(user, id, view, "SAME");
      expect(await report(user, id)).toEqual([`${typed} |  |  | `]);
      expect(["pair", "taken"]).not.toContain(view.question?.field);
    }
  });

  it.each(PAPERS)("a pack of the strength that was typed goes with it: %s", async (paper) => {
    const { user, id } = await start();
    let view = await say(user, id, await show(user, id, [paper, { name: "Calpol 500" }]), "Calpol 650");
    view = await say(user, id, view, "SAME");
    view = await show(user, id, ["pack", { name: "Calpol 650", ...LOT }]);
    expect(await report(user, id)).toEqual(["Calpol 650 | PK77001 | 2027-08 | Sava"]);
    expect(view.question?.field).not.toBe("taken");
  });

  // Whatever came first, and whatever was answered to the question about the two names.
  it.each(
    PAPERS.flatMap((paper) => ["XTP", "XPT", "TXP", "TPX", "PXT", "PTX"].map((order) => [paper, order] as const)),
  )(
    "never has the batch of the pack with another strength: %s, %s",
    async (paper, order) => {
      for (const [written, typed] of NAMES) {
        const { user, id } = await start();
        let view = await getReportChat(user, id);
        for (const step of [...order, "same"]) {
          if (step === "X") view = await show(user, id, [paper, { name: written }]);
          else if (step === "P") view = await show(user, id, pack());
          else if (step === "T") view = await say(user, id, view, `The patient took ${typed}`);
          if (view.question?.field === "pair") view = await say(user, id, view, "SAME");
          for (const row of await report(user, id)) if (row.startsWith(typed)) expect(row).not.toContain("PK77001");
        }
      }
    },
    60_000,
  );
});
