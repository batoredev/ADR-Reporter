// Readings the chat model really gave in the live test of 20 December 2026, put through the assistant: what the
// reporter did not say must not reach the report.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage, type ReportChatView } from "@/server/workflow/report-chat";
import { emptyConcomitantProduct, emptySuspectedMedicine, type CaseFormValues } from "@/lib/domain/case-form";
import { todayInAppZone } from "@/lib/format";
import * as provider from "@/server/ai/provider";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

type Reading = [entityName: string, field: string, value: string, sourceText: string];
const role = (entityName: string, sourceText: string, role = "TREATMENT") => ({ entityName, role, sourceText });

/** Opens a draft, skips to the question about `field`, and gives the answer as the model read it. */
async function answer(
  draft: Partial<CaseFormValues>,
  field: string,
  content: string,
  updates: Reading[],
  roles: ReturnType<typeof role>[] = [],
) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form(draft));
  const say = (view: ReportChatView, text: string) =>
    sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content: text,
      questionKey: view.question?.key ?? null,
    });
  let view = await getReportChat(user, id);
  for (let i = 0; i < 15 && view.question && view.question.field !== field; i++) view = await say(view, "not known");
  expect(view.question?.field).toBe(field);
  vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      updates: updates.map(([entityName, field, value, sourceText]) => ({
        entity: entityName ? "medicine" : "case",
        entityName,
        field,
        value,
        sourceText,
        approximate: false,
        uncertain: false,
      })),
      roles,
    },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  });
  const next = async (text: string) => {
    view = await say(view, text);
    const { c } = await loadCase(user, id);
    const names = [c.suspectedMedicines, c.concomitantProducts].map((list) => list.map((m) => m.name));
    return { view, c, suspected: names[0], others: names[1], reply: view.messages.at(-1)?.content };
  };
  return { ...(await next(content)), next };
}

describe.skipIf(!hasTestDb)("readings of the chat model are held to the reporter's words", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("does not record a medicine the patient refused as given", async () => {
    const said = "patient refused cetirizine, no allergies";
    const { c } = await answer(
      {},
      "treatmentHistory",
      said,
      [
        ["", "reactionManagement", "Patient refused cetirizine (treatment for reaction)", "patient refused cetirizine"],
        ["", "medicalHistory", "No allergies, no long-term illnesses (as per patient)", "patient refused cetirizine"],
        ["cetirizine", "name", "cetirizine", "cetirizine"],
        ["cetirizine", "usedToTreatReaction", "true", "patient refused cetirizine"],
      ],
      [role("cetirizine", "patient refused cetirizine")],
    );
    expect(c.concomitantProducts).toEqual([]);
    expect(c.reactionManagement).toBe("patient refused cetirizine");
    expect(c.medicalHistory).toBe("no allergies");
  });

  it("does not record a medicine that was only advised as given", async () => {
    const said = "cetirizine was advised but not given, known diabetic";
    const { c } = await answer(
      {},
      "treatmentHistory",
      said,
      [
        [
          "",
          "reactionManagement",
          "Cetirizine (oral) was advised but not given for the reaction; no treatment administered",
          said,
        ],
        ["", "medicalHistory", "Diabetes mellitus (known)", said],
        ["cetirizine", "name", "cetirizine", "cetirizine"],
        ["cetirizine", "usedToTreatReaction", "true", "cetirizine was advised but not given"],
      ],
      [role("cetirizine", "cetirizine was advised but not given")],
    );
    expect(c.concomitantProducts).toEqual([]);
    expect(c.reactionManagement).toBe("cetirizine was advised but not given");
    expect(c.medicalHistory).toBe("known diabetic");
  });

  it("writes the history as the reporter told it, without an illness the AI made up", async () => {
    const said = "No specific treatment. He also takes Tab Clopidogrel 75 mg daily.";
    const { c } = await answer({}, "treatmentHistory", said, [
      ["", "reactionManagement", "No specific treatment.", "No specific treatment."],
      ["", "medicalHistory", "Clopidogrel (for anticoagulation)", said],
      ["Tab Clopidogrel", "name", "Tab Clopidogrel", "Tab Clopidogrel"],
      ["Tab Clopidogrel", "dose", "75 mg", "75 mg"],
      ["Tab Clopidogrel", "indication", "anticoagulation", said],
    ]);
    expect(c.medicalHistory).toBe("He also takes Tab Clopidogrel 75 mg daily");
    expect(c.reactionManagement).toBe("No specific treatment");
    expect(JSON.stringify(c)).not.toMatch(/anticoag/i);
  });

  it("takes 'still has slight rash today' as not over, not as the day it ended", async () => {
    const { c, view } = await answer({ outcome: "RECOVERED" }, "reactionStopDate", "still has slight rash today", [
      ["", "reactionStopDate", todayInAppZone(), "still has slight rash today"],
    ]);
    expect(c.reactionStopDate).toBeNull();
    expect(c.reactionOngoing).toBe(true);
    expect(view.question?.field).not.toBe("reactionStopDate");
    // "Recovered" was said before: the later words mean recovering, which is shown for a look.
    expect(c.outcome).toBe("RECOVERING");
    expect(view.messages.at(-1)?.content).toMatch(/Outcome Recovered → Recovering/);
    expect(view.summary.attention.map((n) => n.label)).toContain("Outcome");
    expect(view.completeness.warnings.filter((w) => w.path === "outcome")).toEqual([]);
  });

  it("changes the outcome as well when 'still there' is read without the AI", async () => {
    const { c } = await answer({ outcome: "RECOVERED" }, "reactionStopDate", "still ongoing", []);
    expect([c.reactionOngoing, c.outcome, c.reactionStopDate]).toEqual([true, "RECOVERING", null]);
  });

  it("keeps the outcome when the reaction left something behind", async () => {
    const { c } = await answer({ outcome: "RECOVERED_WITH_SEQUELAE" }, "reactionStopDate", "still has a scar", [
      ["", "reactionOngoing", "true", "still has a scar"],
    ]);
    expect(c.outcome).toBe("RECOVERED_WITH_SEQUELAE");
  });

  it("takes two medicines named in answer to which one is suspected as both suspected", async () => {
    const { c, view } = await answer({ suspectedMedicines: [] }, "name", "amoxicillin and paracetamol", [
      ["amoxicillin", "name", "amoxicillin", "amoxicillin"],
      ["paracetamol", "name", "paracetamol", "paracetamol"],
    ]);
    expect(c.suspectedMedicines.map((m) => m.name)).toEqual(["amoxicillin", "paracetamol"]);
    expect(view.question?.kind).not.toBe("suspect");
  });

  it("says that the medicines were noted when each one's part is still to be asked", async () => {
    const said = "amoxicillin and paracetamol were both given";
    const { c, view } = await answer({ suspectedMedicines: [], outcome: "" }, "name", said, [
      ["amoxicillin", "name", "amoxicillin", "amoxicillin"],
      ["paracetamol", "name", "paracetamol", "paracetamol"],
    ]);
    expect(c.suspectedMedicines).toEqual([]);
    expect(Object.keys(view.question?.options ?? {})).toEqual(["amoxicillin", "paracetamol"]);
    expect(view.messages.at(-1)?.content).toBe("Noted: amoxicillin, paracetamol.");
  });

  describe("after two medicines were named without saying which one is suspected", () => {
    const named = () =>
      answer({ suspectedMedicines: [], outcome: "" }, "name", "amoxicillin and paracetamol were both given", [
        ["amoxicillin", "name", "amoxicillin", "amoxicillin"],
        ["paracetamol", "name", "paracetamol", "paracetamol"],
      ]);

    it("enters both as suspected, marked for a look, when that is not known", async () => {
      const { suspected, others, reply, view } = await (await named()).next("not known");
      expect([suspected, others]).toEqual([["amoxicillin", "paracetamol"], []]);
      expect(reply).toMatch(/^Recorded as not known\. amoxicillin and paracetamol are entered as suspected, marked/);
      expect(view.summary.attention.map((n) => n.kind)).toEqual(["UNDECIDED"]);
    });

    it.each([
      ["The doctor says amoxicillin caused it", ["amoxicillin"], ["paracetamol"]],
      ["Amoxicillin caused a rash in 2019 as well", ["amoxicillin", "paracetamol"], []],
      ["The doctor says amoxicillin or paracetamol caused it", ["amoxicillin", "paracetamol"], []],
      ["She is allergic to amoxicillin", ["amoxicillin", "paracetamol"], []],
      ["Past history of asthma. The doctor says amoxicillin caused it", ["amoxicillin"], ["paracetamol"]],
    ])("hears later which one it was, also when the AI gives no role: %s", async (said, suspected, others) => {
      const { next } = await named();
      await next("not known");
      vi.mocked(provider.generateWithFallback).mockResolvedValue({
        provider: "fixture",
        model: "test",
        meta: {},
        output: { updates: [], roles: [] },
        attempts: [],
      });
      const last = await next(said);
      expect([last.suspected, last.others]).toEqual([suspected, others]);
      expect(last.view.summary.attention.map((n) => n.kind)).toEqual(suspected.length > 1 ? ["UNDECIDED"] : []);
    });

    it("says which one is suspected now, and what became of the other", async () => {
      const { next } = await named();
      await next("not known");
      const { reply } = await next("The doctor now says amoxicillin caused it");
      expect(reply).toMatch(/^Recorded: amoxicillin is suspected of causing the reaction; paracetamol is another/);
    });

    it("understands that nobody knows which one, without the AI", async () => {
      const { suspected, others, reply } = await (await named()).next("could be either of them");
      expect([suspected, others]).toEqual([["amoxicillin", "paracetamol"], []]);
      expect(reply).toMatch(/^Recorded as not known\. amoxicillin and paracetamol are entered as suspected/);
      expect(provider.generateWithFallback).toHaveBeenCalledTimes(1);
    });

    it("takes the one that is left when the other is denied, without the AI", async () => {
      const { suspected, others, reply } = await (await named()).next("not paracetamol");
      expect([suspected, others]).toEqual([["amoxicillin"], ["paracetamol"]]);
      expect(reply).toMatch(/^Recorded: amoxicillin is suspected of causing the reaction; paracetamol is another/);
      expect(provider.generateWithFallback).toHaveBeenCalledTimes(1);
    });

    it("enters them as other medicines when it was neither, and asks for the name without offering them", async () => {
      const { next } = await named();
      const { suspected, others, reply, view } = await next("none of these");
      expect([suspected, others]).toEqual([[], ["amoxicillin", "paracetamol"]]);
      expect(reply).toMatch(
        /^Recorded: amoxicillin and paracetamol are other medicines the patient was taking\. Type the name of the suspected medicine\./,
      );
      expect([view.question?.kind, view.question?.options]).toEqual(["suspect", undefined]);
      expect(provider.generateWithFallback).toHaveBeenCalledTimes(1);
      // They were said not to be it, so "not known" does not make them suspected.
      const last = await next("not known");
      expect([last.suspected, last.others]).toEqual([[], ["amoxicillin", "paracetamol"]]);
    });
  });

  // An answer about the patient removed the second entry without a word (21 December 2026).
  it.each([
    ["Metformin 500 mg", "Metformin XR 500 mg", 2],
    ["Metoprolol tartrate 50 mg", "Metoprolol succinate 50 mg", 2],
    ["Dolo 500", "Dolo 650", 2],
    ["Amoxicillin 500 mg + Clavulanate 125 mg", "Amoxicillin 500 mg + Clavulanate 62.5 mg", 2],
    ["Diclofenac gel", "Diclofenac 50 mg", 2],
    ["Amoxycillin 500 mg", "Amoxicillin 500 mg", 1],
  ])("loses no medicine over another answer: %s and %s", async (a, b, entries) => {
    const suspectedMedicines = [a, b].map((name) => ({ ...emptySuspectedMedicine(), name }));
    const { suspected, view } = await answer({ patientInitials: "", suspectedMedicines }, "patient", "AB, 32 M", []);
    // Both are there, so nothing may say that they are one.
    if (entries > 1) expect(JSON.stringify(view.summary)).not.toMatch(/entered once|are now one/);
    expect(suspected).toEqual([a, b].slice(0, entries));
    const twice = view.completeness.warnings.filter((w) => w.message.includes("is listed twice"));
    expect(twice).toHaveLength(entries - 1);
  });

  it("does not ask again whether a medicine is suspected after a no", async () => {
    const metformin = { ...emptyConcomitantProduct(), name: "Metformin 500 mg" };
    const { others, reply, view } = await answer(
      { suspectedMedicines: [], concomitantProducts: [metformin], outcome: "" },
      "name",
      "no",
      [],
    );
    expect(others).toEqual(["Metformin 500 mg"]);
    expect(reply).toBe("Type the name of the suspected medicine.");
    expect([view.question?.kind, view.question?.options]).toEqual(["suspect", undefined]);
  });

  it("never stores a kind of medicine as the suspected one, and says what is needed", async () => {
    const { c, view } = await answer(
      { suspectedMedicines: [], outcome: "" },
      "name",
      "the antibiotic",
      [["the antibiotic", "name", "the antibiotic", "the antibiotic"]],
      [role("the antibiotic", "the antibiotic", "SUSPECTED")],
    );
    expect([c.suspectedMedicines, c.concomitantProducts]).toEqual([[], []]);
    expect(view.question?.kind).toBe("suspect");
    expect(view.messages.at(-1)?.content).toBe("Type the name of the suspected medicine.");
  });

  it("still records a kind of medicine given for the reaction, in the reporter's words", async () => {
    const { c } = await answer({}, "treatmentHistory", "steroid injection given, no allergies", [
      ["", "reactionManagement", "Steroid injection given", "steroid injection given"],
      ["", "medicalHistory", "No allergies", "no allergies"],
    ]);
    expect([c.reactionManagement, c.medicalHistory]).toEqual(["steroid injection given", "no allergies"]);
  });

  it("says at once when two dates cannot both be right, and only once", async () => {
    const { reply, next } = await answer(
      { reactionStartDate: { value: "2026-12-17", approx: false }, outcome: "RECOVERED" },
      "reactionStopDate",
      "27/11/2026",
      [],
    );
    expect(reply).toBe(
      "Added to the report: Reaction stop date: 27 November 2026. Please check: The reaction stop date is before its start date.",
    );
    expect((await next("not known")).reply).not.toContain("Please check");
  });

  it("never stores a stop date nobody gave", async () => {
    const said = "2 mg orally once daily before breakfast, since 12/11/2026, for type 2 diabetes";
    const { c } = await answer({}, "details", said, [
      ["Amoxicillin", "dose", "2 mg", said],
      ["Amoxicillin", "startDate", "2026-11-12", said],
      ["Amoxicillin", "stopDate", todayInAppZone(), said],
    ]);
    const [m] = c.suspectedMedicines;
    expect(JSON.stringify(m.startDate)).toContain("2026-11-12");
    expect(m.stopDate).toBeNull();
  });
});
