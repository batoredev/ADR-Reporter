import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, writeDescription } from "@/server/workflow/report-chat";
import { chatState } from "@/lib/domain/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Every medical fact in the report is said by an answer or by a readable document. What a quote denies, only warns of or
// says of something else is not in the report, nor in the description the app writes (CHAT-08).

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
type Med = ChatExtraction["medications"][number];
type Shown = Partial<Record<keyof Med | "composition", string>>;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (raw: string) => {
  const value = raw.replace(/^~/, "");
  return { value, sourceText: value, uncertain: raw.startsWith("~"), approximate: false };
};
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
type Update = { entity: "case" | "medicine"; entityName: string; field: string; value: string; sourceText: string };
const update = (entityName: string, field: string, value: string, sourceText: string): Update => ({
  entity: entityName ? "medicine" : "case",
  entityName,
  field,
  value,
  sourceText,
});
/** An answer, with what the AI makes of it. */
async function say(user: User, id: string, view: View, content: string, updates: Update[] = []) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: { updates: updates.map((u) => ({ ...u, approximate: false, uncertain: false })), roles: [] },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  const after = await sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
  spy.mockRestore();
  return after;
}
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
async function start(details?: object) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  if (details) await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [], ...details }));
  return { user, id };
}
const M = "T. Zorvix 10";
type Case = [field: string, value: string, quote: string];
/** A discharge summary or prescription that gives facts about the case and, if any, medicines. */
async function doc(
  user: User,
  id: string,
  facts: Case[],
  medicines: Shown[] = [],
  { kind = "DISCHARGE_SUMMARY", initials }: { kind?: string; initials?: string } = {},
) {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  const single = Object.fromEntries(
    facts
      .filter(([field]) => field.startsWith("reaction.") || field === "medicalHistory")
      .map(([field, value, sourceText]) => [field, { value, sourceText, uncertain: false, approximate: false }]),
  );
  await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      ...output,
      documentType: kind,
      patient: { initials: initials ? read(initials) : none, age: none, ageUnit: none, gender: none, weightKg: none },
      documentDate: null,
      investigations: [],
      medications: medicines.map(
        ({ composition: _, ...f }) =>
          ({ ...blank, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, read(v)])) }) as Med,
      ),
      reaction: Object.fromEntries(
        ["terms", "startDate", "stopDate", "description", "management"].map((k) => [
          k,
          single[`reaction.${k}`] ?? none,
        ]),
      ) as ChatExtraction["reaction"],
      medicalHistory: single.medicalHistory ?? none,
      extraFields: facts
        .filter(([field]) => !(field in single))
        .map(([field, value, sourceText]) => ({
          entity: "case",
          medicationIndex: null,
          field,
          reading: { value, sourceText, uncertain: false, approximate: false },
        })),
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
const stateOf = async (id: string) =>
  chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state);
const blank = {
  patientInitials: "R.K.",
  reactionTerms: "",
  reactionManagement: "",
  medicalHistory: "",
  outcome: "",
  seriousAnswer: "",
  reactionDescription: "",
  reactionStartDate: { value: "", approx: false },
  reactionStopDate: { value: "", approx: false },
};
const MED = [{ name: M }];

describe.skipIf(!hasTestDb)("only what is said gets into the report (CHAT-08)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("leaves out what a document denies, foresees or advises, and asks for it", async () => {
    const { user, id } = await start(blank);
    const view = await doc(
      user,
      id,
      [
        ["reaction.terms", "Fever", "no fever, rash or vomiting"],
        ["medicalHistory", "Diabetes", "No h/o diabetes"],
        ["reaction.management", "Inj. Avil given", "Inj. Avil not given"],
        ["reaction.stopDate", "2026-11-14", "rash not resolved on 14/11/2026"],
        ["outcome", "FATAL", "no death"],
        ["seriousnessCriteria", '["HOSPITALISATION"]', "not admitted"],
        ["historyFlags", '["ALLERGY"]', "no known allergies"],
      ],
      MED,
    );
    const v = await values(user, id);
    expect([v.reactionTerms, v.medicalHistory, v.reactionManagement, v.outcome, v.reactionStopDate.value]).toEqual([
      "",
      "",
      "",
      "",
      "",
    ]);
    expect([v.seriousnessCriteria, v.historyFlags, v.seriousAnswer]).toEqual([[], [], ""]);
    // What was not said is no statement either: nothing contradicts it, and the reaction is asked.
    expect((await stateOf(id)).claims ?? []).toEqual([]);
    expect(view.question?.field).toMatch(/reaction/);
  });

  it("keeps the part of a list that the document does say", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [
      ["reaction.terms", "Rash, fever", "rash since yesterday, no fever"],
      ["medicalHistory", "Known diabetic, hypertension", "Known diabetic, no hypertension"],
    ]);
    const v = await values(user, id);
    expect([v.reactionTerms, v.medicalHistory]).toEqual(["Rash", "Known diabetic"]);
    expect((await stateOf(id)).notes.filter((n) => n.kind === "UNCLEAR")).toEqual([]);
  });

  it("takes the outcome that the words of the document give, marked for a look", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [["outcome", "RECOVERED", "rash not yet recovered"]]);
    expect((await values(user, id)).outcome).toBe("NOT_RECOVERED");
    expect((await stateOf(id)).notes.filter((n) => n.key === "outcome").map((n) => n.kind)).toEqual(["UNCLEAR"]);
  });

  it("marks for a look what is doubted, about a relative, or the date of something else", async () => {
    const { user, id } = await start(blank);
    const view = await doc(user, id, [
      ["reaction.terms", "Drug rash", "? drug rash"],
      ["medicalHistory", "Diabetes", "Family h/o diabetes"],
      ["reaction.startDate", "2026-11-12", "Date: 12/11/2026"],
    ]);
    const unsure = view.summary.attention.filter((n) => n.kind === "UNCLEAR").map((n) => n.key);
    expect(unsure.sort()).toEqual(["medicalHistory", "reactionStartDate", "reactionTerms"]);
  });

  it("names the unsure details that the app's own description repeats, until they are settled", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [["reaction.terms", "Drug rash", "? drug rash"]], MED);
    let view = await writeDescription(user, id);
    expect((await values(user, id)).reactionDescription).toMatch(/drug rash/i);
    const about = () => view.summary.info.concat(view.summary.attention).find((n) => n.key === "reactionDescription");
    expect(about()?.message).toMatch(/marked to check.*Reaction or symptoms/i);
    view = await say(user, id, view, "the reaction was itching", [
      update("", "reactionTerms", "Itching", "the reaction was itching"),
    ]);
    expect((await values(user, id)).reactionDescription).not.toMatch(/drug rash/i);
    expect(about()?.message ?? "").not.toMatch(/marked to check/i);
  });

  it.each<[string, Update[], (v: Awaited<ReturnType<typeof values>>) => unknown, unknown]>([
    ["there was no fever", [update("", "reactionTerms", "Fever", "fever")], (v) => v.reactionTerms, ""],
    [
      "rash all over but no fever",
      [update("", "reactionTerms", "Rash, fever", "rash all over but no fever")],
      (v) => v.reactionTerms,
      "Rash",
    ],
    [
      "he has no diabetes",
      [update("", "medicalHistory", "Diabetes", "diabetes")],
      (v) => v.medicalHistory,
      "he has no diabetes",
    ],
    [
      "nobody was admitted, she was not admitted",
      [update("", "seriousnessCriteria", '["HOSPITALISATION"]', "admitted")],
      (v) => v.seriousnessCriteria,
      [],
    ],
    [
      "Zorvix was not stopped",
      [update(M, "actionTaken", "DRUG_WITHDRAWN", "stopped")],
      (v) => v.suspectedMedicines[0]?.actionTaken,
      "",
    ],
  ])("does not turn round what the reporter says: %s", async (content, updates, field, expected) => {
    const { user, id } = await start(blank);
    const view = await doc(user, id, [], MED, { kind: "PRESCRIPTION" });
    await say(user, id, view, content, updates);
    expect(field(await values(user, id))).toEqual(expected);
  });

  it("says why a denied reaction was not recorded, and still asks for the reaction", async () => {
    const { user, id } = await start(blank);
    let view = await doc(user, id, [], MED, { kind: "PRESCRIPTION" });
    for (let i = 0; i < 10 && !/^reaction/.test(view.question?.field ?? ""); i++)
      view = await say(user, id, view, "Not known");
    const asked = view.question?.key;
    view = await say(user, id, view, "there was no fever", [update("", "reactionTerms", "Fever", "fever")]);
    expect(view.messages.filter((m) => m.role === "ASSISTANT").at(-1)?.content).toMatch(/Not recorded.*Fever.*none/);
    expect((await values(user, id)).reactionTerms).toBe("");
    expect(view.question?.key).toBe(asked);
  });

  it("puts nothing from another patient's page into the report, its description or its statements", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [["reaction.terms", "Rash", "rash"]], MED, { initials: "R.K." });
    let view = await doc(
      user,
      id,
      [
        ["medicalHistory", "Asthma", "asthma"],
        ["outcome", "FATAL", "expired on 14/11/2026"],
      ],
      [{ name: "T. Qualdex 5" }],
      { initials: "S.T." },
    );
    view = await writeDescription(user, id);
    const v = await values(user, id);
    expect(JSON.stringify([v, (await stateOf(id)).claims ?? []])).not.toMatch(/asthma|qualdex|FATAL|expired/i);
    expect(view.question?.text ?? "").not.toMatch(/qualdex|died/i);
  });

  it("a page that says 'no death' and 'not admitted' never holds up the approval", async () => {
    const { user, id } = await start({ suspectedMedicines: form().suspectedMedicines });
    await doc(user, id, [
      ["outcome", "FATAL", "no death"],
      ["seriousnessCriteria", '["HOSPITALISATION","DEATH"]', "not admitted, did not die"],
    ]);
    expect((await stateOf(id)).claims ?? []).toEqual([]);
    const { c } = await loadCase(user, id);
    expect(c.isPotentiallySerious).toBe(false);
    await submitCase(user, id, { lockVersion: c.lockVersion, declaration: true });
    const reviewer = await userFor("hod@demo.test");
    await claimCase(reviewer, id);
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
    await expect(approveCase(reviewer, id, 1)).resolves.toMatchObject({ versionNo: 2 });
  });

  it("leaves what was typed in the form alone, whatever a document denies", async () => {
    const { user, id } = await start({ ...blank, reactionTerms: "Fever", medicalHistory: "Diabetes" });
    await doc(user, id, [
      ["reaction.terms", "Fever", "no fever"],
      ["medicalHistory", "Diabetes", "no diabetes"],
    ]);
    const v = await values(user, id);
    expect([v.reactionTerms, v.medicalHistory]).toEqual(["Fever", "Diabetes"]);
  });

  it.each([
    ["Loss of appetite", "No appetite since 3 days"],
    ["Difficulty in breathing", "Could not breathe properly after the injection"],
    ["Rash", "Rash was not present before starting the tablet"],
    ["Rash", "Never had rash before this tablet"],
    ["Rash, itching", "No relief from rash or itching"],
    ["Vomiting", "No of episodes of vomiting 4"],
  ])("records %s, typed and from a paper: %s", async (reaction, words) => {
    const typed = await start(blank);
    const asked = await getReportChat(typed.user, typed.id);
    const view = await say(typed.user, typed.id, asked, words, [update("", "reactionTerms", reaction, words)]);
    expect((await values(typed.user, typed.id)).reactionTerms).toBe(reaction);
    expect(view.messages.at(-1)?.content).not.toMatch(/there was none/);
    expect(view.question?.text).not.toBe(asked.question?.text);
    const paper = await start(blank);
    await doc(paper.user, paper.id, [["reaction.terms", reaction, words]]);
    expect((await values(paper.user, paper.id)).reactionTerms).toBe(reaction);
  });

  it("records what may be denied, marks it and says so, also when the AI quotes one word", async () => {
    const { user, id } = await start(blank);
    const view = await say(user, id, await getReportChat(user, id), "No fever and vomiting", [
      update("", "reactionTerms", "Vomiting", "vomiting"),
    ]);
    expect((await values(user, id)).reactionTerms).toBe("Vomiting");
    expect(view.messages.at(-1)?.content).toContain("Check the reaction “Vomiting”");
    expect(view.summary.attention.map((n) => [n.key, n.kind])).toContainEqual(["reactionTerms", "UNCLEAR"]);
  });

  it("marks an outcome that the whole answer leaves open", async () => {
    const { user, id } = await start({ ...blank, reactionTerms: "Rash" });
    const view = await say(user, id, await getReportChat(user, id), "Not recovered until 14/11/2026", [
      update("", "outcome", "RECOVERED", "recovered"),
    ]);
    expect((await values(user, id)).outcome).toBe("RECOVERED");
    expect(view.summary.attention.map((n) => [n.key, n.kind])).toContainEqual(["outcome", "UNCLEAR"]);
  });

  it.each([
    ["This medicine can cause drowsiness", "Drowsiness", "something that can happen"],
    ["Side effects may include nausea", "Nausea", "something that can happen"],
    ["Seizures: N", "Seizures", "there was none"],
  ])("says why nothing was recorded: %s", async (words, reaction, why) => {
    const { user, id } = await start(blank);
    const view = await say(user, id, await getReportChat(user, id), words, [
      update("", "reactionTerms", reaction, words),
    ]);
    expect((await values(user, id)).reactionTerms).toBe("");
    expect(view.messages.at(-1)?.content).toContain(why);
  });

  it.each([
    ["Diabetes", "T2DM on metformin"],
    ["Diabetes", "DM since 5 yrs"],
    ["Diabetes", "sugar patient"],
    ["Hypertension", "BP patient, takes amlodipine"],
    ["Ischaemic heart disease", "IHD, stent done 2021"],
    ["Tuberculosis", "TB treated in 2019"],
    ["Stroke", "CVA 2 years ago"],
    ["Liver disease", "cirrhosis"],
    ["Malignancy", "breast cancer, operated 2020"],
  ])("keeps %s told in passing, typed in the reporter's words and read from a paper: %s", async (illness, words) => {
    const typed = await start({ ...blank, reactionTerms: "Rash" });
    const view = await say(typed.user, typed.id, await getReportChat(typed.user, typed.id), words, [
      update("", "medicalHistory", illness, words),
    ]);
    expect((await values(typed.user, typed.id)).medicalHistory).toBe(words);
    expect(view.messages.at(-1)?.content).not.toMatch(/No report detail/);
    const paper = await start({ ...blank, reactionTerms: "Rash" });
    await doc(paper.user, paper.id, [["medicalHistory", illness, words]]);
    expect((await values(paper.user, paper.id)).medicalHistory).toBe(illness);
  });

  it.each([
    ["Diabetes", "DM - No"],
    ["Hypertension", "HTN: nil"],
    ["Asthma", "Asthma: N"],
  ])("does not take %s from a paper that says %s", async (illness, words) => {
    const { user, id } = await start({ ...blank, reactionTerms: "Rash" });
    await doc(user, id, [["medicalHistory", illness, words]]);
    expect((await values(user, id)).medicalHistory).toBe("");
  });
});
