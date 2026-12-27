import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, escalateCase, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { chatState } from "@/lib/domain/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Statements that cannot both be true, about death and seriousness: from an answer, a discharge summary or a
// prescription. Both sides are shown, nothing is decided for the reporter, and the case can be escalated meanwhile.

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
const reply = (view: View) => view.messages.filter((m) => m.role === "ASSISTANT").at(-1)?.content ?? "";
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
async function doc(user: User, id: string, facts: Case[], medicines: Shown[] = [], kind = "DISCHARGE_SUMMARY") {
  const { output } = await provider
    .configuredProviders({ AI_PROVIDER: "fixture" })[0]
    .generate({ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema });
  const blank = Object.fromEntries(Object.keys(output.medications[0]).map((k) => [k, none])) as Med;
  await uploadChatBatch(user, id, randomUUID(), [await photo(kind)]);
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      ...output,
      documentType: kind,
      patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none },
      documentDate: null,
      investigations: [],
      medications: medicines.map(
        ({ composition: _, ...f }) =>
          ({ ...blank, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, read(v)])) }) as Med,
      ),
      extraFields: facts.map(([field, value, sourceText]) => ({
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
const ICU: Case = ["seriousnessCriteria", '["HOSPITALISATION"]', "admitted to the ICU on 12/11/2026"];
const DIED: Case = ["outcome", "FATAL", "patient expired on 14/11/2026"];
const toldIcu = [update("", "seriousnessCriteria", '["HOSPITALISATION"]', "admitted to the ICU")];
const blank = { reactionManagement: "None", medicalHistory: "None", outcome: "", seriousAnswer: "" };
/** Answers "not known" until this is asked. */
const until = async (user: User, id: string, view: View, field: string) => {
  for (let i = 0; i < 15 && view.question && view.question.field !== field; i++)
    view = await say(user, id, view, "Not known");
  expect(view.question?.field).toBe(field);
  return view;
};
/** A report with one medicine from a prescription, at this question. */
async function at(field: string) {
  const { user, id } = await start(blank);
  return { user, id, view: await until(user, id, await doc(user, id, [], [{ name: M }], "PRESCRIPTION"), field) };
}
const about = async (user: User, id: string) => {
  const { seriousAnswer, seriousnessCriteria, outcome } = await values(user, id);
  return { serious: seriousAnswer, criteria: seriousnessCriteria, outcome };
};
const stateOf = async (id: string) =>
  chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state);

describe.skipIf(!hasTestDb)("answers, photos and prescriptions that contradict each other (CHAT-03)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it("asks which is right when a hospital admission is told after 'not serious'", async () => {
    const { user, id, view } = await at("seriousness");
    let next = await say(user, id, view, "NOT_SERIOUS");
    next = await say(user, id, next, "she was admitted to the ICU", toldIcu);
    expect(next.question?.field).toBe("seriousCheck");
    expect(next.question?.text).toMatch(/Hospitalisation.*Not serious/);
    expect(next.potentiallySerious).toBe(true);
    next = await say(user, id, next, "SERIOUS");
    expect(await about(user, id)).toMatchObject({ serious: "YES", criteria: ["HOSPITALISATION"] });
    expect(next.question?.field).not.toBe("seriousCheck");
  });

  it("asks which is right when a discharge summary shows an admission, in either order", async () => {
    for (const first of ["answer", "document"]) {
      const { user, id, view } = await at("seriousness");
      let next = view;
      if (first === "answer") {
        next = await say(user, id, next, "NOT_SERIOUS");
        next = await doc(user, id, [ICU]);
      } else {
        next = await doc(user, id, [ICU]);
        next = await say(user, id, next, "it was not serious", [
          update("", "seriousAnswer", "NO", "it was not serious"),
        ]);
      }
      expect(next.question?.field, first).toBe("seriousCheck");
      next = await say(user, id, next, "NOT_SERIOUS");
      expect(await about(user, id)).toMatchObject({ serious: "NO", criteria: [] });
      expect(next.question?.field).not.toBe("seriousCheck");
      expect(next.potentiallySerious).toBe(false);
    }
  });

  it("asks whether the patient died, and keeps the case urgent, when a document says so", async () => {
    const { user, id, view } = await at("outcome");
    let next = await say(user, id, view, "RECOVERED");
    next = await doc(user, id, [DIED]);
    expect(next.question?.field).toBe("died");
    expect(next.question?.text).toMatch(/patient expired on 14\/11\/2026.*Recovered.*Did the patient die\?/);
    // Nothing is decided for the reporter, and the urgent contacts can be reached at once.
    expect(await about(user, id)).toMatchObject({ outcome: "RECOVERED" });
    expect(next.potentiallySerious).toBe(true);
    await expect(escalateCase(user, id, "The summary says the patient died")).resolves.toMatchObject({
      id: expect.any(String),
    });
    next = await say(user, id, next, "YES");
    expect(await about(user, id)).toEqual({ serious: "YES", criteria: ["DEATH"], outcome: "FATAL" });
    expect(next.question?.field).not.toBe("died");
  });

  it("keeps what the document says when the reporter says the patient did not die, and asks once", async () => {
    const { user, id, view } = await at("outcome");
    let next = await say(user, id, view, "RECOVERED");
    next = await doc(user, id, [DIED]);
    next = await say(user, id, next, "NO");
    expect(await about(user, id)).toMatchObject({ outcome: "RECOVERED" });
    expect(next.potentiallySerious).toBe(false);
    expect(next.question?.field).toBe("seriousness");
    const { notes } = await stateOf(id);
    expect(notes.filter((n) => n.key === "outcome").map((n) => n.message)).toEqual([
      expect.stringMatching(/patient expired on 14\/11\/2026/),
    ]);
    // Another photo that says nothing about it does not open it again; another document that does, does.
    next = await doc(user, id, [], [{ name: M, dose: "10 mg" }], "PRESCRIPTION");
    expect(next.question?.field).toBe("seriousness");
    next = await doc(user, id, [["outcome", "FATAL", "declared dead at 5 pm"]]);
    expect(next.question?.field).toBe("died");
    expect(next.question?.text).toMatch(/declared dead/);
  });

  it("asks again how the patient is, when a death in the report was wrong", async () => {
    const { user, id } = await start(blank);
    let view = await doc(user, id, [DIED], [{ name: M }]);
    view = await until(user, id, view, "seriousness");
    view = await say(user, id, view, "NOT_SERIOUS");
    expect(view.question?.field).toBe("died");
    expect(view.question?.text).toMatch(/patient expired on 14\/11\/2026.*Not serious/);
    view = await say(user, id, view, "NO");
    expect(await about(user, id)).toEqual({ serious: "NO", criteria: [], outcome: "" });
    expect(view.question?.field).toBe("outcome");
    view = await say(user, id, view, "RECOVERED");
    expect(view.question?.field).not.toBe("died");
    expect(await about(user, id)).toMatchObject({ outcome: "RECOVERED" });
  });

  it.each([
    ["she died", "FATAL"],
    ["yes, expired on 14/11", "FATAL"],
    ["no she is alive", "RECOVERED"],
    ["did not die", "RECOVERED"],
  ])("understands '%s' typed to it", async (typed, outcome) => {
    const { user, id, view } = await at("outcome");
    await say(user, id, view, "RECOVERED");
    const next = await say(user, id, await doc(user, id, [DIED]), typed);
    expect(await about(user, id)).toMatchObject({ outcome });
    expect(next.question?.field).not.toBe("died");
  });

  it("leaves it open, urgent and asked last when nobody knows", async () => {
    const { user, id, view } = await at("outcome");
    await say(user, id, view, "RECOVERED");
    let next = await say(user, id, await doc(user, id, [DIED]), "Not known");
    expect(await about(user, id)).toMatchObject({ outcome: "RECOVERED" });
    expect(reply(next)).toMatch(/stays open/i);
    expect(next.question?.field).toBe("seriousness");
    for (let i = 0; i < 20 && next.question && next.question.field !== "died"; i++)
      next = await say(user, id, next, "Not known");
    expect(next.question?.field).toBe("died");
    expect(next.potentiallySerious).toBe(true);
  });

  it("finds two documents that contradict each other, in either order", async () => {
    const recovered: Case = ["outcome", "RECOVERED", "recovered at discharge"];
    for (const [a, b] of [
      [recovered, DIED],
      [DIED, recovered],
    ]) {
      const { user, id } = await start(blank);
      await doc(user, id, [a], [{ name: M }]);
      const view = await doc(user, id, [b]);
      expect(view.question?.field).toBe("died");
      expect(view.potentiallySerious).toBe(true);
    }
  });

  const doses = async (user: User, id: string) => (await values(user, id)).suspectedMedicines.map((m) => m.dose);
  const told = (dose: string) => [update(M, "dose", dose, `the dose of Zorvix was ${dose}`)];
  it.each([
    ["10 mg", "10 mg"],
    ["5 mg", "5 mg"],
  ])("asks once which dose was taken when a prescription differs from the answer: %s", async (chosen, dose) => {
    const { user, id } = await start(blank);
    let view = await doc(user, id, [], [{ name: M }], "PRESCRIPTION");
    view = await say(user, id, view, "the dose of Zorvix was 5 mg", told("5 mg"));
    view = await doc(user, id, [], [{ name: M, dose: "10 mg" }], "PRESCRIPTION");
    view = await until(user, id, view, "dose");
    expect(view.question?.text).toMatch(/5 mg.*PRESCRIPTION.*10 mg.*Which dose was taken/);
    expect(view.question?.options).toEqual({ "5 mg": "5 mg", "10 mg": "10 mg" });
    view = await say(user, id, view, chosen);
    expect(await doses(user, id)).toEqual([dose]);
    expect(view.question?.field).not.toBe("dose");
    // What the prescription says is still shown, and no longer as something to look at.
    const notes = (await stateOf(id)).notes.filter((n) => /\.dose$/.test(n.key) && n.value === dose);
    expect(notes.map((n) => n.kind)).not.toContain("CONFLICT");
    expect(notes.map((n) => n.message).join()).toMatch(chosen === "5 mg" ? /10 mg/ : /5 mg/);
  });

  it("does not ask about a dose the reporter corrected, the strength on a pack, or an amount in other units", async () => {
    const { user, id } = await start(blank);
    await doc(user, id, [], [{ name: M, dose: "10 mg" }], "PRESCRIPTION");
    let view = await doc(user, id, [], [{ name: M, dose: "20 mg" }], "MEDICINE_PACK");
    view = await say(user, id, view, "the dose of Zorvix was 5 mg", told("5 mg"));
    view = await doc(user, id, [], [{ name: M, dose: "1 tablet" }], "PRESCRIPTION");
    for (let i = 0; i < 20 && view.question; i++) {
      expect(view.question.field).not.toBe("dose");
      view = await say(user, id, view, "Not known");
    }
    expect(await doses(user, id)).toEqual(["5 mg"]);
  });

  it("asks nothing when they agree, or when the patient got worse or better over time", async () => {
    const { user, id } = await start({
      ...blank,
      outcome: "RECOVERED",
      seriousAnswer: "YES",
      seriousnessCriteria: ["HOSPITALISATION"],
    });
    let view = await doc(user, id, [ICU, ["outcome", "RECOVERING", "recovering, afebrile"]], [{ name: M }]);
    expect(["died", "seriousCheck"]).not.toContain(view.question?.field);
    view = await doc(user, id, [["seriousAnswer", "YES", "serious adverse reaction"]]);
    expect(["died", "seriousCheck"]).not.toContain(view.question?.field);
  });
});
