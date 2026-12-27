// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { toFormValues } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { db } from "@/server/db";
import { createDraft, loadCase } from "@/server/workflow/cases";
import { processChatJob, startReportChatDocuments, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { hasTestDb, userFor } from "./helpers";

type User = Awaited<ReturnType<typeof userFor>>;
type View = Awaited<ReturnType<typeof getReportChat>>;
/** What the AI takes from a message: entity ("" for the patient and reaction), field, value and the words used. */
type Read = [entityName: string, field: string, value: string, words: string];
type Role = [name: string, role: "SUSPECTED" | "CONCOMITANT" | "TREATMENT", words: string];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const shown = (v?: string) => (v ? { ...none, value: v, sourceText: v } : none);

/**
 * The course of a conversation (CHAT-05): what is answered or on a photo is not asked, "not known" is an answer that is
 * neither "no" nor asked again, words about something else change nothing, and only new evidence changes what is known.
 */
describe.skipIf(!hasTestDb)("the course of a conversation (CHAT-05)", () => {
  let user: User;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    user = await userFor("pharmacist@demo.test");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  const replies = (output: unknown) =>
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: structuredClone(output),
      ...{ provider: "fixture", model: "test", meta: {}, attempts: [] },
    } as never);
  let shade = 0;
  /** A photo of a prescription or a pack, read as the given medicines. */
  async function photo(
    id: string,
    kind: "PRESCRIPTION" | "MEDICINE_PACK",
    medicines: Record<string, string>[],
    patient: Record<string, string> = {},
  ) {
    const background = { r: ++shade, g: 60, b: 200 };
    const bytes = await sharp({ create: { width: 500, height: 400, channels: 3, background } })
      .png()
      .toBuffer();
    const file = new File([new Uint8Array(bytes)], `photo-${shade}.png`, { type: "image/png" });
    await uploadChatBatch(user, id, randomUUID(), [file]);
    const fields = ["name", "dose", "route", "frequency", "startDate", "stopDate", "duration", "indication"];
    const spy = replies({
      documentType: kind,
      readability: "CLEAR",
      patient: Object.fromEntries(
        ["initials", "age", "ageUnit", "gender", "weightKg"].map((k) => [k, shown(patient[k])]),
      ),
      reaction: Object.fromEntries(
        ["terms", "startDate", "stopDate", "description", "management"].map((k) => [k, none]),
      ),
      medicalHistory: none,
      investigations: [],
      medications: medicines.map((m) =>
        Object.fromEntries([...fields, "manufacturer", "batchLot", "expiryDate"].map((k) => [k, shown(m[k])])),
      ),
      documentNotes: "",
    });
    while ((await processChatJob(id, user)).processed);
    spy.mockRestore();
    return getReportChat(user, id);
  }
  async function say(id: string, content: string, reads: Read[] = [], roles: Role[] = [], asked = true) {
    const view = await getReportChat(user, id);
    const spy = replies({
      updates: reads.map(([entityName, field, value, sourceText]) => ({
        ...{ entity: entityName ? "medicine" : "case", entityName, field, value, sourceText },
        ...{ approximate: false, uncertain: false },
      })),
      roles: roles.map(([entityName, role, sourceText]) => ({ entityName, role, sourceText })),
    });
    const next = await sendReportChatMessage(user, id, {
      ...{ requestId: randomUUID(), revision: view.revision, lockVersion: view.lockVersion, content },
      questionKey: asked ? (view.question?.key ?? null) : null,
      ...(asked && view.question?.fields ? { questionFields: view.question.fields } : {}),
    });
    spy.mockRestore();
    return next;
  }
  const report = async (id: string) => toFormValues((await loadCase(user, id)).c);
  async function start() {
    const { id } = await createDraft(user);
    await startReportChatDocuments(user, id);
    return id;
  }
  const RX = {
    ...{ name: "Amoxicillin 500 mg capsule", dose: "1 cap", route: "Oral", frequency: "TDS" },
    ...{ startDate: "2026-10-12", indication: "Sore throat" },
  };
  const rash = (id: string) =>
    say(
      id,
      "Itchy rash since 14/10/2026, we suspect amoxicillin",
      [
        ["", "reactionTerms", "Itchy rash", "Itchy rash"],
        ["", "reactionStartDate", "2026-10-14", "since 14/10/2026"],
      ],
      [["Amoxicillin 500 mg capsule", "SUSPECTED", "we suspect amoxicillin"]],
      false,
    );
  /** Answers every question the same way until none is left, and gives the keys in the order they were asked. */
  async function answerAll(id: string, answer: (v: View) => string, most = 25) {
    const asked: string[] = [];
    for (let v = await getReportChat(user, id); v.question; v = await getReportChat(user, id)) {
      asked.push(`${v.question.key}|${v.question.fields?.join() ?? ""}`);
      if (asked.length > most) throw new Error(`Never ends: ${asked.slice(-6).join("  ")}`);
      await say(id, answer(v));
    }
    return asked;
  }

  it("does not ask what a photo or an earlier message already said", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K.", age: "34", ageUnit: "YEARS", gender: "FEMALE" });
    await rash(id);
    const known = ["patient", "ageValue", "gender", "reactionTerms", "reactionStartDate", "dose", "route"];
    const asked: string[] = [];
    await answerAll(id, ({ question }) => {
      asked.push(...(question!.fields ?? [question!.field]), question!.text);
      return "not known";
    });
    expect(asked.filter((a) => known.includes(a))).toEqual([]);
    const r = await report(id);
    expect(r).toMatchObject({ patientInitials: "R.K.", ageValue: "34", gender: "FEMALE", reactionTerms: "Itchy rash" });
    expect(r.suspectedMedicines).toMatchObject([{ name: RX.name, dose: "1 cap", frequency: "TDS" }]);
  });

  it("takes 'not known' once for each question, ends, and never turns it into 'no'", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    const asked = await answerAll(id, () => "not known");
    expect(new Set(asked).size).toBe(asked.length);
    const r = await report(id);
    expect(r.seriousAnswer).not.toBe("NO");
    expect(r.seriousnessCriteria).toEqual([]);
    expect(["", "UNKNOWN"]).toContain(r.outcome);
    const [m] = r.suspectedMedicines;
    expect(["", "UNKNOWN"]).toContain(m.actionTaken);
    expect([m.batchLot, m.manufacturer, m.expiryDate.value, m.stopDate.value]).toEqual(["", "", "", ""]);
    expect(m.ongoing).toBeFalsy();
    // Opened again later: still nothing to ask.
    expect((await getReportChat(user, id)).question).toBeNull();
  });

  it.each(["I don't know", "no idea", "NA", "not sure", "unknown", "can't say", "dont remember"])(
    "understands '%s' as not known",
    async (words) => {
      const id = await start();
      await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
      await rash(id);
      const first = (await getReportChat(user, id)).question!;
      await say(id, words);
      const next = (await getReportChat(user, id)).question;
      expect(next && `${next.key}|${next.fields}`).not.toBe(`${first.key}|${first.fields}`);
    },
  );

  it("does not ask when a medicine was stopped once it is said to be still taken", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    await say(
      id,
      "She is still taking the amoxicillin, same dose",
      [
        [RX.name, "ongoing", "true", "still taking the amoxicillin"],
        [RX.name, "actionTaken", "DOSE_NOT_CHANGED", "same dose"],
      ],
      [],
      false,
    );
    const asked = await answerAll(id, () => "not known");
    expect(asked.filter((a) => /stopDate/.test(a.split("|")[1]) || /\.stopDate\|/.test(a))).toEqual([]);
    const [m] = (await report(id)).suspectedMedicines;
    expect(m).toMatchObject({ ongoing: true, stopDate: { value: "" }, actionTaken: "DOSE_NOT_CHANGED" });
  });

  it("changes nothing for words about something else, and comes back to its question", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    const [before, first] = [await report(id), (await getReportChat(user, id)).question!];
    for (const words of ["ok thanks", "please wait, the ward is busy", "who made this app?", "call me later"])
      await say(id, words);
    expect(await report(id)).toEqual(before);
    // Put off for the others, not dropped.
    const asked = await answerAll(id, () => "not known");
    expect(asked.map((a) => a.split("|")[0])).toContain(first.key);
  });

  it("takes what is found out later, by message or photo, without asking again", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    await answerAll(id, () => "not known");
    await photo(id, "MEDICINE_PACK", [
      { name: "Amoxicillin 500 mg capsule", batchLot: "LT4471", expiryDate: "2027-10", manufacturer: "Fictional Labs" },
    ]);
    await say(
      id,
      "The rash was gone on 20/10/2026, she has recovered",
      [
        ["", "reactionStopDate", "2026-10-20", "gone on 20/10/2026"],
        ["", "outcome", "RECOVERED", "she has recovered"],
      ],
      [],
      false,
    );
    const r = await report(id);
    expect(r).toMatchObject({ reactionStopDate: { value: "2026-10-20" }, outcome: "RECOVERED" });
    expect(r.suspectedMedicines).toMatchObject([{ batchLot: "LT4471", manufacturer: "Fictional Labs" }]);
    expect((await getReportChat(user, id)).question).toBeNull();
  });

  it("takes a correction of an answer, and does not go back to the old value", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    await answerAll(id, () => "not known");
    await say(
      id,
      "Sorry, the rash began on 13/10/2026",
      [["", "reactionStartDate", "2026-10-13", "began on 13/10/2026"]],
      [],
      false,
    );
    expect((await report(id)).reactionStartDate.value).toBe("2026-10-13");
    await say(id, "ok", [], [], false);
    expect((await report(id)).reactionStartDate.value).toBe("2026-10-13");
    expect((await getReportChat(user, id)).question).toBeNull();
  });

  it("asks only about the new medicine when one is added after everything was answered", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    await answerAll(id, () => "not known");
    await photo(id, "PRESCRIPTION", [{ name: "Pantoprazole 40 mg tablet", dose: "1 tab", frequency: "OD" }]);
    const asked = await answerAll(id, ({ question }) =>
      question!.kind === "role" || question!.kind === "suspect" ? "Also taken, not suspected" : "not known",
    );
    expect(asked.filter((a) => !/pantoprazole|suspect|name/i.test(a))).toEqual([]);
    const r = await report(id);
    expect(r.suspectedMedicines.map((m) => m.name)).toEqual([RX.name]);
  });

  /** Brings the conversation to the question about the given field. */
  async function until(id: string, field: string) {
    for (let i = 0; i < 25; i++) {
      const { question } = await getReportChat(user, id);
      if (!question) break;
      if (question.key.endsWith(`.${field}`) || question.fields?.includes(field)) return question;
      await say(id, "not known");
    }
    throw new Error(`Never asked for ${field}`);
  }

  it.each([
    ["read by the AI", [["", "reactionStartDate", "2026-10-14", "14/10/2026"]] as Read[]],
    ["not read by the AI", []],
  ])("keeps a date given alone for 'what and when', and asks only for the reaction then: %s", async (_, reads) => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K.", age: "34", ageUnit: "YEARS", gender: "FEMALE" });
    const question = await until(id, "reactionTerms");
    expect(question.fields).toContain("reactionStartDate");
    await say(id, "14/10/2026", reads);
    expect((await report(id)).reactionStartDate.value).toBe("2026-10-14");
    const next = (await getReportChat(user, id)).question!;
    expect(next.fields ?? [next.field]).not.toContain("reactionStartDate");
  });

  it("keeps the known half of an answer and does not ask for the other half again", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    await until(id, "ageValue");
    await say(id, "34 years, gender not known", [
      ["", "ageValue", "34", "34 years"],
      ["", "ageUnit", "YEARS", "34 years"],
    ]);
    const asked = await answerAll(id, () => "not known");
    expect(asked.filter((a) => /ageValue|gender/.test(a))).toEqual([]);
    expect(await report(id)).toMatchObject({ ageValue: "34", ageUnit: "YEARS" });
  });

  it("keeps 'no' and 'not known' about seriousness apart", async () => {
    const answers = [];
    for (const words of ["No", "not known"]) {
      const id = await start();
      await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
      await rash(id);
      await until(id, "seriousness").catch(() => until(id, "seriousAnswer"));
      await say(id, words);
      answers.push((await report(id)).seriousAnswer);
    }
    expect(answers[0]).toBe("NO");
    expect(answers[1]).not.toBe("NO");
  });

  it("asks nothing again after thanks at the end, and takes a serious turn told later", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [RX], { initials: "R.K." });
    await rash(id);
    await answerAll(id, () => "not known");
    const before = await report(id);
    await say(id, "thanks, bye", [], [], false);
    expect(await report(id)).toEqual(before);
    expect((await getReportChat(user, id)).question).toBeNull();
    await say(
      id,
      "She had to be admitted to the ICU yesterday because of it",
      [["", "seriousnessCriteria", '["HOSPITALISATION"]', "had to be admitted to the ICU"]],
      [],
      false,
    );
    const r = await report(id);
    expect(r.seriousnessCriteria).toEqual(["HOSPITALISATION"]);
    // Not "not known" beside a reason, and urgent for the reviewers.
    expect(r.unknownFields).not.toContain("seriousAnswer");
    expect((await loadCase(user, id)).c.isPotentiallySerious).toBe(true);
  });

  it("follows the reporter when the suspected medicine turns out to be another one", async () => {
    const id = await start();
    await photo(
      id,
      "PRESCRIPTION",
      [RX, { name: "Cefixime 200 mg tablet", dose: "1 tab", route: "Oral", frequency: "BD", startDate: "2026-10-12" }],
      { initials: "R.K." },
    );
    await rash(id);
    await say(
      id,
      "Sorry, it was not the amoxicillin, we suspect cefixime. Amoxicillin was taken as well",
      [],
      [
        ["Cefixime 200 mg tablet", "SUSPECTED", "we suspect cefixime"],
        ["Amoxicillin 500 mg capsule", "CONCOMITANT", "Amoxicillin was taken as well"],
      ],
      false,
    );
    const r = await report(id);
    expect(r.suspectedMedicines.map((m) => m.name)).toEqual(["Cefixime 200 mg tablet"]);
    expect(r.concomitantProducts.map((m) => m.name)).toEqual(["Amoxicillin 500 mg capsule"]);
    expect(r.concomitantProducts).toMatchObject([{ dose: "1 cap", frequency: "TDS" }]);
    await answerAll(id, () => "not known");
  });

  describe("details given before anyone said which of two medicines is suspected", () => {
    const CEF = "Cefixime 200 mg tablet";
    const both = (value: string, words: string): Read[] => [
      [RX.name, "dose", value, words],
      [CEF, "dose", "1 tab", "1 tab"],
    ];
    const suspected = async (id: string) => {
      expect((await report(id)).suspectedMedicines.filter((m) => m.name)).toEqual([]);
      const roles: Role[] = [
        [RX.name, "SUSPECTED", "We suspect amoxicillin"],
        [CEF, "CONCOMITANT", "cefixime was taken as well"],
      ];
      await say(id, "We suspect amoxicillin, cefixime was taken as well", [], roles, false);
      return (await report(id)).suspectedMedicines;
    };
    const first = (dose: string) => `Amoxicillin 500 mg capsule ${dose} and cefixime 200 mg tablet 1 tab`;

    it("keeps the reporter's dose, not the one on a photo sent after it", async () => {
      const id = await start();
      await say(id, first("2 caps"), both("2 caps", "2 caps"), [], false);
      await photo(id, "PRESCRIPTION", [RX, { name: CEF, dose: "1 tab" }], { initials: "R.K." });
      expect(await suspected(id)).toMatchObject([{ name: RX.name, dose: "2 caps" }]);
    });

    it("keeps the corrected dose, not the first one", async () => {
      const id = await start();
      await say(id, first("1 cap"), both("1 cap", "1 cap"), [], false);
      const words = "Sorry, amoxicillin 500 mg capsule was 2 caps";
      await say(id, words, [[RX.name, "dose", "2 caps", "was 2 caps"]], [], false);
      expect(await suspected(id)).toMatchObject([{ name: RX.name, dose: "2 caps" }]);
    });
  });

  it("does not ask for the gender again when only the age is still missing", async () => {
    const id = await start();
    await until(id, "ageValue");
    await say(id, "R.K., gender not known", [["", "patientInitials", "R.K.", "R.K."]]);
    const asked: string[] = [];
    await answerAll(id, ({ question }) => {
      asked.push(...(question!.fields ?? [question!.field]));
      return "not known";
    });
    expect(asked).toContain("ageValue");
    expect(asked).not.toContain("gender");
    expect(asked).not.toContain("patientInitials");
  });

  it("does not ask for what the reporter ticked as unknown on the form", async () => {
    const id = await start();
    await db.adrCase.update({ where: { id }, data: { unknownFields: ["gender", "outcome", "medicalHistory"] } });
    const asked: string[] = [];
    await answerAll(id, ({ question }) => {
      asked.push(...(question!.fields ?? [question!.field]));
      return "not known";
    });
    expect(asked).toContain("ageValue");
    expect(asked.filter((f) => ["gender", "outcome", "medicalHistory"].includes(f))).toEqual([]);
  });

  it("does not ask for a part of a question again after 'not known' to the whole of it", async () => {
    const id = await start();
    await photo(id, "PRESCRIPTION", [{ name: RX.name }], {});
    await say(id, "We suspect amoxicillin", [], [[RX.name, "SUSPECTED", "We suspect amoxicillin"]], false);
    const seen: string[] = [];
    const again: string[] = [];
    await answerAll(id, ({ question }) => {
      const { entityKey, fields, field } = question!;
      for (const f of fields ?? [field]) {
        const key = `${entityKey}.${f}`;
        if (seen.includes(key)) again.push(key);
        seen.push(key);
      }
      return "not known";
    });
    expect(again).toEqual([]);
  });
});
