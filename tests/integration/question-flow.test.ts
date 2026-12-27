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

// The questions of one conversation: none comes back for ever, none is asked that the answers have made pointless, "not
// known" is not "no", and a correction or a new photo opens only what it changes.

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
const RX = { dose: "1 tablet", frequency: "1-0-1" };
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
/** Answers every question the same way until none is left, at most this many times. */
async function answerAll(user: User, id: string, view: View, content: string, most: number) {
  const asked: string[] = [];
  while (view.question && asked.length < most) {
    asked.push(view.question.key);
    view = await say(user, id, view, content);
  }
  return { view, asked };
}
const M = "T. Zorvix 10";

describe.skipIf(!hasTestDb)("the questions of a conversation", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  it("asks each question once when nothing is known, and says so on the form", async () => {
    const { user, id } = await start();
    const { view, asked } = await answerAll(
      user,
      id,
      await show(user, id, "prescription", { name: M, ...RX }),
      "Not known",
      40,
    );
    expect(view.question).toBeNull();
    expect(new Set(asked).size).toBe(asked.length);
    const v = await values(user, id);
    // Not known is neither "no" nor "none".
    expect([v.medicalHistory, v.reactionManagement, v.seriousAnswer, v.outcome]).toEqual(["", "", "", ""]);
    expect(v.unknownFields).toEqual(expect.arrayContaining(["gender", "outcome", "medicalHistory"]));
    expect(v.suspectedMedicines[0].actionTaken).toBe("UNKNOWN");
  }, 90_000);

  it("keeps none as an answer of its own", async () => {
    const { user, id } = await start({ medicalHistory: "", reactionManagement: "" });
    let view = await show(user, id, "prescription", { name: M, ...RX });
    for (let i = 0; i < 6 && view.question?.field !== "treatmentHistory"; i++)
      view = await say(user, id, view, "Not known");
    view = await say(user, id, view, "none");
    const v = await values(user, id);
    expect([v.medicalHistory, v.reactionManagement]).toEqual(["None", "No treatment given"]);
    expect(v.unknownFields).not.toContain("medicalHistory");
    view = await say(user, id, view, "Actually she is diabetic", [
      update("", "medicalHistory", "Diabetes", "she is diabetic"),
    ]);
    expect((await values(user, id)).medicalHistory).toBe("Diabetes");
  }, 90_000);

  it.each(["ok thanks", "no", "what do you mean?"])(
    "goes on with the other questions after two answers that say nothing: %s",
    async (words) => {
      const { user, id } = await start();
      let view = await show(user, id, "prescription", { name: M, ...RX });
      expect(view.question?.field).toBe("patient");
      view = await say(user, id, view, words);
      expect(view.question?.field).toBe("patient");
      view = await say(user, id, view, words);
      expect(reply(view)).toMatch(/asked again after the others/);
      expect(view.question?.field).toBe("reaction");
      // It comes back once the others are done, and is still answered then.
      const { view: end, asked } = await answerAll(user, id, view, words, 40);
      expect(end.question).toBeNull();
      expect(asked.filter((key) => key === "case.patient")).toHaveLength(2);
      const v = await values(user, id);
      // Nobody said that these are not known: they are left open on the form, not marked as unknown.
      expect(v.unknownFields).toEqual([]);
      expect(v.suspectedMedicines[0].unknownFields).toEqual([]);
      expect(v.suspectedMedicines[0].actionTaken).toBe("");
    },
    90_000,
  );

  it("takes the answer to a question that was left for the end", async () => {
    const { user, id } = await start();
    let view = await show(user, id, "prescription", { name: M, ...RX });
    for (const words of ["ok", "ok"]) view = await say(user, id, view, words);
    for (let i = 0; i < 20 && view.question && view.question.field !== "patient"; i++)
      view = await say(user, id, view, "Not known");
    expect(view.question?.field).toBe("patient");
    await say(user, id, view, "R.K., 34, female");
    const v = await values(user, id);
    expect([v.patientInitials, v.ageValue, v.gender]).toEqual(["R.K.", "34", "FEMALE"]);
  }, 90_000);

  it("fills from a later photo what was not known, and asks for nothing again", async () => {
    const { user, id } = await start();
    const first = await show(user, id, "prescription", { name: M });
    const { view } = await answerAll(user, id, first, "Not known", 40);
    expect(view.question).toBeNull();
    const after = await show(user, id, "prescription", { name: M, ...RX, startDate: "2026-11-20" });
    const [m] = (await values(user, id)).suspectedMedicines;
    expect([m.dose, m.frequency, m.startDate.value]).toEqual(["1 tablet", "1-0-1", "2026-11-20"]);
    for (const field of ["dose", "frequency", "startDate"]) expect(m.unknownFields).not.toContain(field);
    expect(m.unknownFields).toEqual(expect.arrayContaining(["stopDate", "indication"]));
    expect(after.question).toBeNull();
  }, 90_000);

  it("does not ask when a medicine was stopped that is still taken, until it was stopped after all", async () => {
    const { user, id } = await start({ reactionStartDate: { value: "2026-11-22", approx: false } });
    let view = await show(user, id, "prescription", { name: M, ...RX });
    expect(view.question?.field).toBe("actionTaken");
    view = await say(user, id, view, "DOSE_NOT_CHANGED");
    expect(view.question?.text).toBe(`${M}: start date and what it was for?`);
    ({ view } = await answerAll(user, id, view, "Not known", 20));
    expect((await values(user, id)).suspectedMedicines[0].ongoing).toBe(true);
    view = await say(user, id, view, "Sorry, it was stopped", [
      update(M, "actionTaken", "DRUG_WITHDRAWN", "it was stopped"),
    ]);
    let [m] = (await values(user, id)).suspectedMedicines;
    expect([m.actionTaken, m.ongoing]).toEqual(["DRUG_WITHDRAWN", false]);
    expect(view.question?.text).toBe(`When was ${M} stopped?`);
    // Opening the conversation again changes neither.
    expect((await getReportChat(user, id)).question?.text).toBe(view.question?.text);
    const chat = await db.reportChat.findUnique({ where: { caseId: id }, select: { state: true } });
    expect(JSON.stringify(chat?.state)).not.toMatch(/recorded as still taken/);
    view = await say(user, id, view, "23/11/2026");
    [m] = (await values(user, id)).suspectedMedicines;
    expect([m.stopDate.value, m.ongoing]).toEqual(["2026-11-23", false]);
    expect(view.question?.field).not.toBe("stopDate");
  }, 90_000);

  it("believes the later answer when the reporter first said that it is still taken", async () => {
    const { user, id } = await start();
    let view = await show(user, id, "prescription", { name: M, ...RX });
    view = await say(user, id, view, "He is still taking it", [
      update(M, "ongoing", "true", "He is still taking it"),
      update(M, "actionTaken", "DOSE_NOT_CHANGED", "He is still taking it"),
    ]);
    view = await say(user, id, view, "Now it was stopped", [
      update(M, "actionTaken", "DRUG_WITHDRAWN", "it was stopped"),
    ]);
    await getReportChat(user, id);
    const [m] = (await values(user, id)).suspectedMedicines;
    expect([m.actionTaken, m.ongoing]).toEqual(["DRUG_WITHDRAWN", false]);
    const { asked } = await answerAll(user, id, view, "Not known", 20);
    expect(asked.filter((key) => /stopDate|details/.test(key))).toHaveLength(1);
  }, 90_000);

  it("does not ask whether the treatment of the reaction caused it", async () => {
    const { user, id } = await start({ medicalHistory: "", reactionManagement: "" });
    const view = await show(user, id, "prescription", { name: M, ...RX });
    const after = await say(user, id, view, "He is asthmatic and was given Avil injection", [
      update("", "medicalHistory", "Asthma", "He is asthmatic"),
      update("", "reactionManagement", "Avil injection given", "was given Avil injection"),
    ]);
    expect(after.question?.kind).not.toBe("suspect");
    const v = await values(user, id);
    expect(v.suspectedMedicines.map((m) => m.name)).toEqual([M]);
    expect(v.concomitantProducts.map((m) => [m.name, m.usedToTreatReaction])).toEqual([["Avil injection", true]]);
  }, 90_000);

  it.each([
    "The medicine was stopped on 25/11/2026",
    "it was started on Monday",
    "She had it twice",
    "Dolo has been stopped",
  ])(
    "takes no name from a sentence: %s",
    async (words) => {
      const { user, id } = await start();
      const view = await show(user, id, "prescription", { name: M, ...RX }, { name: "T. Plimota 5", ...RX });
      const { question } = await answerAll(user, id, view, "Not known", 0).then(({ view: v }) => v);
      let now = view;
      for (let i = 0; i < 6 && now.question?.kind !== "suspect"; i++) now = await say(user, id, now, "Not known");
      expect(now.question?.kind, question?.text).toBe("suspect");
      await say(user, id, now, words);
      const v = await values(user, id);
      const names = [...v.suspectedMedicines, ...v.concomitantProducts].map((m) => m.name);
      expect(names).not.toContain(words);
    },
    90_000,
  );
});
