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
import { chatState } from "@/lib/domain/report-chat";
import { date, form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Answers as they are typed on a phone: short, misspelt, with a name or an amount that can mean two things. What is
// clear is taken, what is not is asked, and no medicine becomes another one.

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

const full = { reactionManagement: "None", medicalHistory: "None" };
const until = async (user: User, id: string, view: View, field: string) => {
  const wanted = (q: View["question"]) => q?.field === field || q?.fields?.includes(field);
  for (let i = 0; i < 15 && view.question && !wanted(view.question); i++) view = await say(user, id, view, "Not known");
  return view;
};
/** A report with these medicines from a prescription, at the question for this field. */
async function at(field: string, names: string[], details: object = full, extra: Shown = {}) {
  const { user, id } = await start(details);
  const view = await show(user, id, "prescription", ...names.map((name) => ({ name, ...extra })));
  return { user, id, view: await until(user, id, view, field) };
}
const notes = async (id: string) =>
  chatState((await db.reportChat.findUniqueOrThrow({ where: { caseId: id } })).state).notes;
const names = async (user: User, id: string) => {
  const v = await values(user, id);
  return [v.suspectedMedicines, v.concomitantProducts].map((list) => list.map((m) => m.name).filter(Boolean));
};

describe.skipIf(!hasTestDb)("informal, misspelt and ambiguous answers (CHAT-01)", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each([
    ["telma", ["Telma 40", "Telma H", "Telma AM"], "telma h", "Telma H"],
    ["celip", ["T. Celin 500", "T. Celib 100"], "celin", "T. Celin 500"],
  ])("asks which one when %s could be several", async (typed, offered, answer, meant) => {
    const { user, id, view } = await at("name", offered);
    let next = await say(user, id, view, typed);
    expect(reply(next)).toContain(offered.join(", ").replace(/, ([^,]*)$/, " and $1"));
    expect(next.question?.kind).toBe("suspect");
    expect((await names(user, id))[0]).toEqual([]);
    next = await say(user, id, next, answer);
    expect((await names(user, id))[0]).toEqual([meant]);
  });

  it("asks which one also when the AI chose one", async () => {
    const { user, id, view } = await at("name", ["Telma 40", "Telma H", M]);
    const words = "the doctor says telma caused this";
    let next = await say(user, id, view, words, [update("Telma 40", "name", "Telma 40", words)]);
    expect(reply(next)).toContain("Telma 40 and Telma H");
    expect((await names(user, id))[0]).toEqual([]);
    const full = "the doctor says telma h caused this";
    next = await say(user, id, next, full, [update("Telma", "name", "Telma", full)]);
    expect((await names(user, id))[0]).toEqual(["Telma H"]);
  });

  it("changes neither of two alike medicines in the report until the full name is given", async () => {
    const { user, id, view } = await at("name", ["Telma 40", "Telma H", M]);
    let next = await until(user, id, await say(user, id, view, "zorvix"), "treatmentHistory");
    const stopped = async (name: string) =>
      (await values(user, id)).concomitantProducts.find((m) => m.name === name)!.stopDate.value;
    next = await say(user, id, next, "telma was stopped on 12/12/2026", [
      update("Telma 40", "stopDate", "2026-12-12", "telma was stopped on 12/12/2026"),
    ]);
    expect(reply(next)).toMatch(/Telma 40.*Telma H.*full name/);
    expect([await stopped("Telma 40"), await stopped("Telma H")]).toEqual(["", ""]);
    await say(user, id, next, "telma h was stopped on 12/12/2026", [
      update("Telma", "stopDate", "2026-12-12", "telma h was stopped on 12/12/2026"),
    ]);
    expect([await stopped("Telma 40"), await stopped("Telma H")]).toEqual(["", "2026-12-12"]);
  });

  it("asks before it takes a misspelt name for the medicine in the report", async () => {
    const { user, id, view } = await at("name", ["T. Amlokind 5", "T. Telmikind 40"]);
    let next = await say(user, id, view, "amlokid");
    expect(next.question).toMatchObject({ kind: "pair" });
    next = await say(user, id, next, "SAME");
    expect(await names(user, id)).toEqual([["T. Amlokind 5"], ["T. Telmikind 40"]]);
  });

  it("keeps the name that was typed when the AI makes another medicine of it", async () => {
    const { user, id, view } = await at("actionTaken", [M]);
    let next = await say(user, id, view, "she also took celin", [
      update("Celecoxib", "name", "Celecoxib", "she also took celin"),
    ]);
    expect(reply(next)).toContain("celin");
    next = await say(user, id, next, M);
    expect(await names(user, id)).toEqual([[M], ["celin"]]);
  });

  it("asks for a name that it cannot find in the words", async () => {
    const { user, id, view } = await at("actionTaken", [M]);
    const next = await say(user, id, view, "she took celin with pantop", [
      update("Celecoxib", "name", "Celecoxib", "she took celin with pantop"),
    ]);
    expect(reply(next)).toMatch(/name.*as it is printed/i);
    expect(JSON.stringify(await names(user, id))).not.toMatch(/celecoxib/i);
  });

  it("does not put what is said of another product on the one in the report", async () => {
    const { user, id, view } = await at("name", ["Ecosprin 75", M]);
    let next = await say(user, id, view, "zorvix");
    next = await say(user, id, next, "ecosprin av was stopped", [
      update("Ecosprin AV", "actionTaken", "DRUG_WITHDRAWN", "ecosprin av was stopped"),
    ]);
    expect(reply(next)).toMatch(/Added to the report: ecosprin av/i);
    expect((await names(user, id))[1]).toHaveLength(2);
    expect((await notes(id)).find((n) => n.key.endsWith(".actionTaken"))?.message).toMatch(/said it was stopped/);
  });

  it("names what it noted before the medicines are in the report", async () => {
    const { user, id, view } = await at("name", ["T. Amlokind 5", "T. Telmikind 40"]);
    const next = await say(user, id, view, "amlokind stopped", [
      update("T. Amlokind 5", "actionTaken", "DRUG_WITHDRAWN", "amlokind stopped"),
    ]);
    expect(reply(next)).toBe("Noted for T. Amlokind 5.");
    await say(user, id, next, "amlokind");
    expect((await values(user, id)).suspectedMedicines).toMatchObject([
      { name: "T. Amlokind 5", actionTaken: "DRUG_WITHDRAWN" },
    ]);
  });

  describe("a dose without its unit, or with an unclear one", () => {
    it("is asked once, and the answer replaces it", async () => {
      const { user, id, view } = await at("dose", [M]);
      let next = await say(user, id, view, "5", [update(M, "dose", "5", "5")]);
      expect(next.question).toMatchObject({ field: "dose", options: { "5 mg": "5 mg", "5 tablets": "5 tablets" } });
      next = await say(user, id, next, "5 mg");
      const [m] = (await values(user, id)).suspectedMedicines;
      expect(m.dose).toBe("5 mg");
      expect(next.question?.field).not.toBe("dose");
      expect((await notes(id)).filter((n) => n.key.endsWith(".dose") && n.kind !== "CHANGED")).toEqual([]);
    });
    it("is asked also when the AI adds a unit nobody gave", async () => {
      const { user, id, view } = await at("dose", [M]);
      const next = await say(user, id, view, "5 od", [update(M, "dose", "5 mg", "5 od")]);
      expect((await values(user, id)).suspectedMedicines[0].dose).not.toMatch(/mg/);
      expect(next.question?.field).toBe("dose");
    });
    it.each(["mg", "it was 5 mg", "5mg"])("takes %s as the answer", async (words) => {
      const { user, id, view } = await at("dose", [M]);
      const next = await say(user, id, view, "5", [update(M, "dose", "5", "5")]);
      await say(user, id, next, words, [update(M, "dose", "5 mg", words)]);
      expect((await values(user, id)).suspectedMedicines[0].dose.replace(/\s/g, "")).toBe("5mg");
    });
    it("stays as it was written when nobody knows, and is not asked again", async () => {
      const { user, id, view } = await at("dose", [M]);
      let next = await say(user, id, view, "5", [update(M, "dose", "5", "5")]);
      next = await say(user, id, next, "Not known");
      const [m] = (await values(user, id)).suspectedMedicines;
      expect([m.dose, m.unknownFields.includes("dose")]).toEqual(["5", false]);
      while (next.question) {
        expect(next.question.field).not.toBe("dose");
        next = await say(user, id, next, "Not known");
      }
    });
    it("is asked for a dose on a prescription, too, and not for a plain '1'", async () => {
      const unclear = await at("dose", [M], full, { dose: "05 mg", frequency: "OD" });
      expect(unclear.view.question?.options).toEqual({ "0.5 mg": "0.5 mg", "5 mg": "5 mg" });
      const { user, id } = await start(full);
      let view = await show(user, id, "prescription", { name: M, dose: "1", frequency: "OD" });
      for (let i = 0; i < 15 && view.question; i++) {
        expect(view.question.field).not.toBe("dose");
        view = await say(user, id, view, "Not known");
      }
    });
  });

  it("never records pounds as kilograms", async () => {
    const { user, id } = await start({ ...full, weightKg: "" });
    let view = await getReportChat(user, id);
    view = await say(user, id, view, "weight 110 lbs", [update("", "weightKg", "110", "110 lbs")]);
    expect((await values(user, id)).weightKg).toBe("49.9");
    expect((await notes(id)).find((n) => n.key === "weightKg")?.message).toMatch(/110 lbs.*49\.9/);
    await say(user, id, view, "sorry, 52,5 kg", [update("", "weightKg", "52,5", "52,5 kg")]);
    expect((await values(user, id)).weightKg).toBe("52.5");
  });

  it("converts pounds in the patient line", async () => {
    const { user, id } = await start({ ...full, patientInitials: "", ageValue: "", gender: "", weightKg: "" });
    const view = await getReportChat(user, id);
    await say(user, id, view, "RK 34 M 110 lbs", [update("", "weightKg", "110", "110 lbs")]);
    expect(await values(user, id)).toMatchObject({ patientInitials: "R.K.", ageValue: "34", weightKg: "49.9" });
  });

  it.each([
    ["n", "NO"],
    ["nope", "NO"],
    ["y", "YES"],
  ])("takes %s for the seriousness", async (typed, answer) => {
    const { user, id, view } = await at("seriousness", [M], { ...full, seriousAnswer: "" });
    const next = await say(user, id, view, typed);
    expect((await values(user, id)).seriousAnswer).toBe(answer);
    if (answer === "YES") expect(next.question?.field).toBe("seriousnessCriteria");
    else expect(next.question?.field).not.toMatch(/serious/);
  });

  it.each(["dk", "idk", "dont knw"])("takes %s for not known", async (typed) => {
    const { user, id, view } = await at("outcome", [M], { ...full, outcome: "" });
    const next = await say(user, id, view, typed);
    expect(reply(next)).toBe("Recorded as not known.");
  });

  it("asks back about such a date also when the AI gives one, and keeps the rest", async () => {
    const { user, id, view } = await at("reaction", [M], { ...full, reactionTerms: "", reactionStartDate: date() });
    let next = await say(user, id, view, "itching since last mon", [
      update("", "reactionTerms", "itching", "itching since last mon"),
      update("", "reactionStartDate", "2026-12-21", "since last mon"),
    ]);
    expect(await values(user, id)).toMatchObject({ reactionTerms: "itching", reactionStartDate: { value: "" } });
    expect(reply(next)).toMatch(/itching.*Last Monday or last month/i);
    next = await until(user, id, next, "startDate");
    next = await say(user, id, next, "5 mg od orally from 31/02/2026 for bp", [
      update(M, "startDate", "2026-02-28", "from 31/02/2026"),
    ]);
    const [m] = (await values(user, id)).suspectedMedicines;
    expect(m).toMatchObject({ dose: "5 mg", startDate: { value: "" } });
    expect(reply(next)).toMatch(/“31\/02\/2026” is not a date/);
    expect(next.question?.fields).toContain("startDate");
  });

  it("asks back about a date that is none, or that could be a month", async () => {
    const { user, id, view } = await at("reactionStartDate", [M], { ...full, reactionStartDate: date() });
    let next = await say(user, id, view, "31/02/2026");
    expect(reply(next)).toMatch(/“31\/02\/2026” is not a date/);
    next = await say(user, id, next, "last mon");
    expect(reply(next)).toMatch(/Last Monday or last month/);
    expect((await values(user, id)).reactionStartDate.value).toBe("");
    await say(user, id, next, "2 dys bck");
    expect((await values(user, id)).reactionStartDate.value).not.toBe("");
  });
});
