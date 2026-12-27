import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { contradictionsBeforeApproval, createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// A death that is only guessed at, or that is somebody else's, never gets into the report, whoever read it so. When it
// may be the patient's, the reporter is asked, and the report is not approved before that is settled.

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
  if (details) await saveDraft(user, id, 0, form(details));
  return { user, id };
}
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

const FATAL = (words: string) => [
  update("", "outcome", "FATAL", words),
  update("", "seriousnessCriteria", '["DEATH"]', words),
];
const about = async (user: User, id: string) => {
  const { outcome, seriousnessCriteria, deathDate } = await values(user, id);
  return { outcome, criteria: seriousnessCriteria, date: deathDate.value };
};
/** Nearly everything is still asked. */
const ALL_OPEN = {
  patientInitials: "",
  ageValue: "",
  ageUnit: "",
  gender: "",
  outcome: "",
  seriousAnswer: "",
  reactionManagement: "",
  medicalHistory: "",
} as const;
const urgent = async (id: string) => (await db.adrCase.findUniqueOrThrow({ where: { id } })).isPotentiallySerious;
const NOTHING = { criteria: [], date: "" };
const stops = async (user: User, id: string) => {
  const { c } = await loadCase(user, id);
  return contradictionsBeforeApproval(db, c, toFormValues(c));
};
/** A report with everything but the outcome, or with how the patient is and not whether it was serious. */
async function asking(field: "outcome" | "seriousness") {
  const { user, id } = await start({ outcome: field === "outcome" ? "" : "RECOVERING", seriousAnswer: "" });
  const view = await getReportChat(user, id);
  expect(view.question?.field).toBe(field);
  return { user, id, view, before: field === "outcome" ? "" : "RECOVERING" };
}
const both = ["outcome", "seriousness"] as const;

describe.skipIf(!hasTestDb)("a death that is not told beyond doubt", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  for (const field of both) {
    it.each(["Maybe he died", "I think the patient expired", "Heard that she passed away", "The mother died"])(
      `is asked about, and not recorded, at the question about the ${field}: %s`,
      async (words) => {
        const { user, id, view, before } = await asking(field);
        const after = await say(user, id, view, words, FATAL(words));
        expect(await about(user, id)).toEqual({ outcome: before, ...NOTHING });
        expect(after.question?.field).toBe("died");
        expect(after.question?.text).toContain(`“${words}”`);
        expect(Object.keys(after.question?.options ?? {})).toEqual(["YES", "NO"]);
        // It may be urgent, and nobody approves it before this is settled.
        expect(await urgent(id)).toBe(true);
        expect((await stops(user, id)).join()).toContain(words);
      },
    );
    it.each(["Her father died", "The medicine expired", "Another patient died of this"])(
      `is somebody or something else's at the question about the ${field}: %s`,
      async (words) => {
        const { user, id, view, before } = await asking(field);
        const after = await say(user, id, view, words, FATAL(words));
        expect(await about(user, id)).toEqual({ outcome: before, ...NOTHING });
        expect(after.question?.field).toBe(field);
        expect(await stops(user, id)).toEqual([]);
      },
    );
    it.each([
      "Patient expired on 22/10/2026",
      "He passed away yesterday",
      "death due to anaphylaxis",
      "The patient died in the ICU.",
    ])(`is recorded when it is told, at the question about the ${field}: %s`, async (words) => {
      const { user, id, view } = await asking(field);
      const after = await say(user, id, view, words, FATAL(words));
      expect(await about(user, id)).toMatchObject({ outcome: "FATAL", criteria: ["DEATH"] });
      expect(after.question?.field).not.toBe("died");
      expect(await stops(user, id)).toEqual([]);
    });
    it.each([
      "Took one dose in the evening, developed a rash and swelling of the face, went into shock and died the next day",
      "After the second dose she collapsed. She was given adrenaline but she died in the ICU.",
    ])(`is asked about once when a story tells it, at the question about the ${field}: %s`, async (words) => {
      const { user, id, view, before } = await asking(field);
      const after = await say(user, id, view, words, FATAL(words));
      expect(await about(user, id)).toEqual({ outcome: before, ...NOTHING });
      expect(after.question?.field).toBe("died");
      expect(await urgent(id)).toBe(true);
      const now = await say(user, id, after, "YES");
      expect(await about(user, id)).toMatchObject({ outcome: "FATAL", criteria: ["DEATH"] });
      expect(now.question?.field).not.toBe("died");
      expect(await stops(user, id)).toEqual([]);
    });
  }

  describe.each([
    ["no reading", () => []],
    ["a wrong reading", FATAL],
  ] as const)("is not recorded with %s", (_, reading) => {
    it.each([
      "He died. Actually he survived.",
      "Patient died. Sorry, wrong patient.",
      "The report says he died, but that is wrong",
      "He died and was revived",
      "Tell me when he died",
      "No evidence of death",
      "Date of death: not recorded",
      "Outcome options: recovered, fatal, unknown",
      "The baby died",
      "Cause of death: ____",
      "Cause of death: pending",
      "Patient died on dd/mm/yyyy",
      "The following is just an example. The patient died.",
      "Patient passed away from our care",
      "patient expire yesterday",
      "Body handed over to relatives",
      "Patient mar gaya",
      "मरीज की मृत्यु हो गई",
    ])("and is asked about: %s", async (words) => {
      const { user, id, view } = await asking("outcome");
      const after = await say(user, id, view, words, reading(words));
      expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
      expect(after.question?.field).toBe("died");
      expect(await stops(user, id)).toHaveLength(1);
      await say(user, id, after, "No, the patient did not die");
      expect(await stops(user, id)).toEqual([]);
    });
    it.each(["Patient has expired tablets", "Patient took expired medicines at home", "Died: 0"])(
      "nor asked about: %s",
      async (words) => {
        const { user, id, view } = await asking("outcome");
        await say(user, id, view, words, reading(words));
        expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
        expect(await stops(user, id)).toEqual([]);
      },
    );
  });

  describe("in simple English or another language, without a reading", () => {
    it.each([
      "patient expire yesterday",
      "Body handed over to relatives",
      "Uski saans band ho gayi",
      "Dawai se expire ho gaya",
      "Uske pita ki maut ho gayi dawa lene ke baad",
      "His father died after taking this medicine",
      "Patient mar gaya",
      "मरीज की मृत्यु हो गई",
      "ರೋಗಿ ತೀರಿಕೊಂಡರು",
      "രോഗി മരിച്ചു",
      "நோயாளி இறந்தார்",
      "రోగి చనిపోయాడు",
    ])("is asked about once, and the approval waits: %s", async (words) => {
      const { user, id, view } = await asking("outcome");
      const open = await say(user, id, view, words);
      expect(open.question?.field).toBe("died");
      expect(await urgent(id)).toBe(true);
      expect((await stops(user, id)).join()).toContain(words);
      expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
      let next = await say(user, id, open, "NO");
      expect(await stops(user, id)).toEqual([]);
      const asked: string[] = [];
      for (let n = 0; n < 40 && next.question; n++) {
        asked.push(next.question.field ?? next.question.kind ?? "");
        next = await say(user, id, next, "Not known");
      }
      expect(asked.length).toBeGreaterThan(2);
      expect(asked).not.toContain("died");
      expect(await stops(user, id)).toEqual([]);
    });
    it("is recorded when the button says so", async () => {
      const { user, id, view } = await asking("outcome");
      await say(user, id, await say(user, id, view, "Patient mar gaya"), "YES");
      expect(await about(user, id)).toMatchObject({ outcome: "FATAL", criteria: ["DEATH"] });
      expect(await stops(user, id)).toEqual([]);
    });
    it.each([
      "Maut ka dar lag raha tha",
      "Dawai expire ho gayi thi",
      "Strip khatam ho gayi",
      "Patient ke pita ki maut heart attack se hui thi",
      "मौत का डर लग रहा था",
      "ಸಾವಿನ ಭಯ ಇತ್ತು",
      "മരണഭയം ഉണ്ടായിരുന്നു",
      "மரண பயம் இருந்தது",
      "మరణ భయం",
    ])("is not asked about when nobody died: %s", async (words) => {
      const { user, id, view } = await asking("outcome");
      const after = await say(user, id, view, words);
      expect(after.question?.field).not.toBe("died");
      expect(await stops(user, id)).toEqual([]);
    });
  });

  // "Expired" beside a medicine is not the medicine's expiry: once these were passed over, even when read rightly.
  describe.each([
    ["no reading", () => []],
    ["the right reading", FATAL],
  ] as const)("beside a medicine or a relative, with %s", (_, reading) => {
    it.each([
      "Patient expired after taking tablets",
      "Patient expired due to injection",
      "He expired after 2 tablets of the drug",
      "Patient on this medicine expired",
      "The patient given this injection expired",
      "Found dead by her husband",
      "My father died",
      "Our patient is no longer alive.",
      "She has since passed on.",
    ])("is asked about: %s", async (words) => {
      const { user, id, view } = await asking("outcome");
      const after = await say(user, id, view, words, reading(words));
      expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
      expect(after.question?.field).toBe("died");
      expect(await stops(user, id)).toHaveLength(1);
      await say(user, id, after, "YES");
      expect(await about(user, id)).toMatchObject({ outcome: "FATAL", criteria: ["DEATH"] });
    });
  });
  it.each([
    ["Patient expired in the ICU", "FATAL"],
    ["Patient expired after taking tablets", ""],
    ["Patient on this medicine expired", ""],
  ])("is not lost from a paper: %s", async (words, outcome) => {
    const { user, id } = await start({ outcome: "", seriousAnswer: "" });
    const view = await doc(user, id, [["outcome", "FATAL", words]]);
    expect((await about(user, id)).outcome).toBe(outcome);
    if (!outcome) expect(view.question?.field).toBe("died");
  });
  it("“Expired” is the expiry only to a question about the print on the pack", async () => {
    const asked = async (field: string) => {
      const { user, id } = await start({ outcome: "RECOVERING" });
      let view = await getReportChat(user, id);
      for (let n = 0; n < 30 && view.question && view.question.field !== field; n++)
        view = await say(user, id, view, "Not known");
      expect(view.question?.field).toBe(field);
      expect(view.question?.entity).toBe("medicine");
      return { user, id, after: await say(user, id, view, "Expired") };
    };
    const { user, id } = await start({ outcome: "RECOVERING" });
    const first = await getReportChat(user, id);
    expect(first.question?.entity).toBe("medicine");
    expect(first.question?.field).not.toBe("optionalDetails");
    expect((await say(user, id, first, "Expired")).question?.field).toBe("died");
    expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
    const pack = await asked("optionalDetails");
    expect(await about(pack.user, pack.id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
    expect(await stops(pack.user, pack.id)).toEqual([]);
  });

  it("is not told by a yes or no to any of the other questions", async () => {
    for (const words of ["yes", "y", "no"]) {
      const { user, id } = await start(ALL_OPEN);
      let view = await getReportChat(user, id);
      const asked: string[] = [];
      for (let n = 0; n < 40 && view.question; n++) {
        asked.push(view.question.field ?? view.question.kind ?? "");
        view = await say(user, id, view, asked.filter((f) => f === asked.at(-1)).length > 2 ? "Not known" : words);
        expect(await about(user, id), `${words} to ${asked.at(-1)}`).toEqual({ outcome: "", ...NOTHING });
      }
      expect(new Set(asked).size).toBeGreaterThan(5);
      expect(asked).not.toContain("died");
    }
  });
  describe("beside a paper that says so, and a report that says otherwise", () => {
    const answered = async (words: string) => {
      const { user, id } = await start({ outcome: "RECOVERING" });
      const view = await doc(user, id, [["outcome", "FATAL", "Patient expired on 22/10/2026"]]);
      expect(view.question?.field).toBe("died");
      return { user, id, after: await say(user, id, view, words) };
    };
    it.each([
      "Patient passed away from our care",
      "She passed away from follow-up",
      "He was discharged alive yesterday",
      "Recovered on 14/10/2026",
    ])("stays open, and is not approved, after: %s", async (words) => {
      const { user, id, after } = await answered(words);
      expect(after.question?.field).toBe("died");
      expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
      expect(await stops(user, id)).toHaveLength(1);
    });
    it.each([
      ["No, he was discharged alive yesterday", "RECOVERING"],
      ["Yes, she passed away from sepsis", "FATAL"],
    ])("is settled by: %s", async (words, outcome) => {
      const { user, id, after } = await answered(words);
      expect(after.question?.field).not.toBe("died");
      expect((await about(user, id)).outcome).toBe(outcome);
      expect(await stops(user, id)).toEqual([]);
    });
  });
  it("says why nothing was recorded", async () => {
    const { user, id, view } = await asking("outcome");
    expect(reply(await say(user, id, view, "Maybe he died"))).toBe(
      "Not recorded as a death, because the answer does not say so for certain.",
    );
  });
  it.each([
    ["Patient expired on 22/10/2026", "2026-10-22"],
    ["The patient died in the ICU on 23/10/2026 at 5 pm", "2026-10-23"],
    ["he died", ""],
    ["FATAL", ""],
  ])("fills all that follows from it, also when the AI reads nothing: %s", async (words, date) => {
    const { user, id, view } = await asking("outcome");
    const after = await say(user, id, view, words);
    expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date });
    expect((await values(user, id)).seriousAnswer).toBe("YES");
    // A death makes the reaction serious: only the day is still asked, when it was not told.
    expect(after.question?.field).not.toBe("seriousness");
    expect(after.question?.field === "deathDate").toBe(!date);
    expect(after.summary.attention).toEqual([]);
  });
  it("keeps the other reasons it was serious", async () => {
    const { user, id } = await start({ outcome: "", seriousAnswer: "YES", seriousnessCriteria: ["HOSPITALISATION"] });
    const after = await say(user, id, await getReportChat(user, id), "FATAL");
    expect((await about(user, id)).criteria).toEqual(["HOSPITALISATION", "DEATH"]);
    expect(after.question?.field).toBe("deathDate");
  });
  it("takes the day from the answer to “Did the patient die?”", async () => {
    const { user, id, view } = await asking("outcome");
    await say(user, id, await say(user, id, view, "Maybe he died"), "Yes, he died on 22/10/2026");
    expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "2026-10-22" });
  });
  it.each(["batch AB1234, expired 10/2026", "The strip had expired"])(
    "is not the expiry of a pack: %s",
    async (words) => {
      const { user, id } = await start({ outcome: "RECOVERING" });
      const row = (await values(user, id)).suspectedMedicines[0];
      const view = await getReportChat(user, id);
      const after = await say(user, id, view, words, [update(row.name, "expiryDate", "2026-10", words)]);
      expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
      expect(after.question?.field).not.toBe("died");
    },
  );

  it("is asked about also when the AI made nothing of it", async () => {
    const { user, id, view } = await asking("outcome");
    expect((await say(user, id, view, "Maybe he died")).question?.field).toBe("died");
  });
  it("is settled by yes", async () => {
    const { user, id, view } = await asking("outcome");
    const after = await say(user, id, await say(user, id, view, "Maybe he died"), "YES");
    expect(await about(user, id)).toMatchObject({ outcome: "FATAL", criteria: ["DEATH"] });
    expect(after.question?.field).not.toBe("died");
    expect(await stops(user, id)).toEqual([]);
  });
  it("is settled by no, and how the patient is is asked then", async () => {
    const { user, id, view } = await asking("outcome");
    let now = await say(user, id, await say(user, id, view, "Maybe he died"), "NO");
    expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
    expect(now.question?.field).toBe("outcome");
    now = await say(user, id, now, "RECOVERING");
    expect((await about(user, id)).outcome).toBe("RECOVERING");
    expect(now.question?.field).not.toBe("died");
    expect(await stops(user, id)).toEqual([]);
  });
  it("stays open while nobody knows", async () => {
    const { user, id, view } = await asking("seriousness");
    let now = await say(user, id, view, "Maybe he died", FATAL("Maybe he died"));
    now = await say(user, id, now, "I do not know if he died", FATAL("he died"));
    expect(reply(now)).toContain("Not known, so this stays open");
    expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
    expect(await stops(user, id)).toHaveLength(1);
    expect(await urgent(id)).toBe(true);
  });
  it.each([
    ["with rash and shock, he may have died", FATAL("he may have died")],
    ["OK", [update("", "outcome", "RECOVERED", "OK")]],
    ["Possibly alive", [update("", "outcome", "RECOVERED", "Possibly alive")]],
  ])("is not settled by an answer that is not clear: %s", async (words, updates) => {
    const { user, id, view } = await asking("seriousness");
    const now = await say(user, id, await say(user, id, view, "Maybe he died"), words, updates);
    expect(reply(now)).toContain("Choose one of the two answers shown");
    expect(now.question?.field).toBe("died");
    expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
    expect(await stops(user, id)).toHaveLength(1);
  });
  it("closes by itself when the reporter tells of the death elsewhere", async () => {
    const { user, id, view } = await asking("seriousness");
    let now = await say(user, id, view, "Maybe he died");
    now = await say(user, id, now, "Not known");
    const words = "The patient expired on 22/10/2026";
    await say(user, id, now, words, FATAL(words));
    expect((await about(user, id)).outcome).toBe("FATAL");
    expect(await stops(user, id)).toEqual([]);
  });
  it("is asked about again when the reporter, who did not know, then tells a story of it", async () => {
    const { user, id, view } = await asking("seriousness");
    let now = await say(user, id, view, "Maybe he died");
    now = await say(user, id, now, "Not known");
    const words = "She collapsed and died on 22/10/2026";
    now = await say(user, id, now, words, FATAL(words));
    expect(now.question?.field).toBe("died");
    now = await say(user, id, now, "YES");
    expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "" });
    expect(await stops(user, id)).toEqual([]);
  });

  it.each(["?expired", "Possibly expired at home", "Father died of MI"])(
    "is asked about, and not filled in, from a paper: %s",
    async (words) => {
      const { user, id } = await start({ outcome: "", seriousAnswer: "" });
      const view = await doc(user, id, [
        ["outcome", "FATAL", words],
        ["seriousnessCriteria", '["DEATH","HOSPITALISATION"]', `admitted. ${words}`],
      ]);
      expect((await about(user, id)).outcome).toBe("");
      expect((await about(user, id)).criteria).not.toContain("DEATH");
      expect(view.question?.field).toBe("died");
      expect(view.question?.text).toContain(words);
      expect(await stops(user, id)).toHaveLength(1);
      await say(user, id, view, "No, the patient did not die");
      expect(await stops(user, id)).toEqual([]);
    },
  );
  // The print of a form, an example and a day that never was say nothing, even when the reading takes them for a death.
  const NOBODY_WROTE = [
    "Cause of death: enter disease here",
    "Cause of death: select illness",
    "Death due to shock (Y/N)",
    "Date of death: 99/99/9999",
    "Date of death: 31/02/2025",
    "Patient died on give date",
    "Patient died of embarrassment",
    "Outcome: fatal (0/1)",
    "Outcome: a. fatal",
    "Simulated patient. The patient died.",
    "Patient died of shock in the simulation",
    "The patient died on the screen in the training video",
    "Here is the sample statement. The patient died.",
  ];
  it.each(NOBODY_WROTE)("is asked about, and not filled in, when a form was not: %s", async (words) => {
    const { user, id } = await start({ outcome: "", seriousAnswer: "" });
    const view = await doc(user, id, [["outcome", "FATAL", words]]);
    expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
    expect(view.question?.field).toBe("died");
    expect(await stops(user, id)).toHaveLength(1);
  });
  it.each(NOBODY_WROTE)("is asked about, and not filled in, when it was typed: %s", async (words) => {
    const { user, id, view } = await asking("seriousness");
    const now = await say(user, id, view, words, FATAL(words));
    expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
    expect(now.question?.field).toBe("died");
    expect(await stops(user, id)).toHaveLength(1);
    const again = await say(user, id, now, words, FATAL(words));
    expect((await about(user, id)).outcome).toBe("RECOVERING");
    expect(again.question?.field).toBe("died");
  });
  it.each(["Cause of death: septic shock", "Date of death: 22/10/2026"])(
    "is filled in from a form that somebody filled in: %s",
    async (words) => {
      const { user, id } = await start({ outcome: "", seriousAnswer: "" });
      await doc(user, id, [["outcome", "FATAL", words]]);
      expect((await about(user, id)).outcome).toBe("FATAL");
    },
  );
  describe("on a day without a year", () => {
    const inDays = (days: number) => {
      const day = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
      return { words: `${day.getUTCDate()}/${day.getUTCMonth() + 1}`, iso: day.toISOString().slice(0, 10) };
    };
    const dayOfDeath = async (user: User, id: string) => (await values(user, id)).deathDate.value;
    it("is filled in when it was a short time ago", async () => {
      const { user, id, view } = await asking("seriousness");
      const day = inDays(-20);
      await say(user, id, view, `The patient died on ${day.words}`);
      expect((await about(user, id)).outcome).toBe("FATAL");
      expect(await dayOfDeath(user, id)).toBe(day.iso);
    });
    it("is not put a year back: the year is asked for, and then taken", async () => {
      const { user, id, view } = await asking("seriousness");
      const day = inDays(5);
      const now = await say(user, id, view, `The patient died on ${day.words}`);
      expect((await about(user, id)).outcome).toBe("FATAL");
      expect(await dayOfDeath(user, id)).toBe("");
      expect(reply(now)).toContain(`“${day.words}” would be a day in`);
      expect(now.question?.field).toBe("deathDate");
      let again = now;
      for (const words of ["", " at 1000 hrs", " after treatment", " after 1000 mg", ", after the first injection"]) {
        again = await say(user, id, again, `${day.words}${words}`);
        expect([words, await dayOfDeath(user, id)]).toEqual([words, ""]);
        expect([words, reply(again)]).toEqual([
          words,
          expect.stringContaining("Type the date of death with its year."),
        ]);
        expect(again.question?.field).toBe("deathDate");
      }
      const past = inDays(-3).iso;
      await say(user, id, again, past.split("-").reverse().join("/"));
      expect(await dayOfDeath(user, id)).toBe(past);
    });
  });
  describe("in a story, with a day", () => {
    const iso = (n: number) => new Date(Date.now() + (5.5 - 24 * n) * 3600_000).toISOString().slice(0, 10);
    const written = (n: number) => iso(n).split("-").reverse().join("/");
    const YES_NO = ["Yes, the patient died", "No, the patient did not die"];
    it("asks whether the patient died, and then for the day", async () => {
      const { user, id, view } = await asking("seriousness");
      const words = `She collapsed and died in the ICU on ${written(3)} at 4 am`;
      const asked = await say(user, id, view, words, FATAL(words));
      expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
      expect(asked.question?.text).toContain(words);
      expect(Object.values(asked.question!.options!)).toEqual(YES_NO);
      const yes = await say(user, id, asked, "YES");
      expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "" });
      expect(yes.question?.field).toBe("deathDate");
      const now = await say(user, id, yes, written(3));
      expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: iso(3) });
      expect(["died", "deathDate", "seriousness", "outcome"]).not.toContain(now.question?.field);
      expect(await stops(user, id)).toEqual([]);
    });
    it("does not leave the reaction as ongoing, which only “Recovering” had said", async () => {
      const { user, id, view } = await asking("seriousness");
      const asked = await say(user, id, view, `She collapsed and died on ${written(3)}`);
      expect((await values(user, id)).reactionOngoing).toBe(true);
      const now = await say(user, id, asked, "YES");
      expect((await values(user, id)).reactionOngoing).toBe(false);
      expect(JSON.stringify(now.summary)).not.toContain("recorded as ongoing");
    });
    it.each([
      "The drug then expired on 14/12/2026.",
      "The drug later expired on 14/12/2026.",
      "The drug, expired on 14/12/2026.",
      "Drug was in the ward and expired on 14/12/2026.",
      "Drug was in ICU and expired on 14/12/2026.",
      "The drug was in the ICU, expired on 14/12/2026.",
      "A drug then expired on 14/12/2026.",
      "The patient had a rash and the drug then expired on 14/12/2026.",
      "She collapsed and the drug later expired on 14/12/2026.",
      "The patient developed a rash and the drug, expired on 14/12/2026.",
      "The patient had fever and the drug suddenly expired on 14/12/2026.",
      "The drug in my ward then expired on 14/12/2026.",
    ])("the expiry of a drug never becomes the day: %s", async (words) => {
      const { user, id, view } = await asking("seriousness");
      const asked = await say(user, id, view, words, FATAL(words));
      expect(await about(user, id)).toEqual({ outcome: "RECOVERING", ...NOTHING });
      if (asked.question?.field !== "died") return;
      expect(Object.values(asked.question.options!)).toEqual(YES_NO);
      await say(user, id, asked, "YES");
      expect((await about(user, id)).date).toBe("");
    });
    it.each([
      "Patient is no more this morning.",
      "Our patient is no more ever since the second dose.",
      "He is no more at present.",
      "The patient is no more this afternoon.",
      "She is no more on this earth.",
      "He is no more post injection.",
      "Patient's no more after the second dose.",
    ])("“no more” is asked about without a reading too: %s", async (words) => {
      const { user, id, view } = await asking("outcome");
      const asked = await say(user, id, view, words);
      expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
      expect(asked.question?.field).toBe("died");
      expect(await stops(user, id)).not.toEqual([]);
    });
  });
  it("in the future is not a date of death: it is asked for again", async () => {
    const { user, id, view } = await asking("outcome");
    const asked = await say(user, id, view, "The patient died");
    expect(asked.question?.field).toBe("deathDate");
    const later = new Date(Date.now() + 5.5 * 3600_000 + 24 * 3600_000).toISOString().slice(0, 10);
    const day = later.split("-").reverse().join("/");
    const again = await say(user, id, asked, day, [update("", "deathDate", later, day)]);
    expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "" });
    expect(reply(again)).toContain("is still to come. Type the date of death again.");
    expect(again.question?.field).toBe("deathDate");
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    await say(user, id, again, today.split("-").reverse().join("/"));
    expect((await about(user, id)).date).toBe(today);
  });
  describe("in papers, with dates", () => {
    const STORY = "She collapsed in the ward and died.";
    const YES_NO = ["Yes, the patient died", "No, the patient did not die"];
    const DAY = (iso: string, quote = `Date of death: ${iso.split("-").reverse().join("/")}`): Case => [
      "deathDate",
      iso,
      quote,
    ];
    const DIED: Case = ["outcome", "FATAL", STORY];
    it.each<[string, Case[]]>([
      ["one plain day", [DIED, DAY("2026-12-14")]],
      ["two days", [DIED, DAY("2026-12-14"), DAY("2026-12-15")]],
      ["two days the other way round", [DIED, DAY("2026-12-15"), DAY("2026-12-14")]],
      ["two days before the story", [DAY("2026-12-14"), DAY("2026-12-15"), DIED]],
      ["the day of admission", [DIED, DAY("2026-12-14", "Admission date: 14/12/2026")]],
      ["one day or another", [DIED, DAY("2026-12-14", "Death date: 14/12/2026 or 15/12/2026")]],
      ["another day in the story", [["outcome", "FATAL", "She collapsed and died on 14/12/2026"], DAY("2026-12-15")]],
      ["another day in the quote", [DIED, DAY("2026-12-11", "Admission: 11/12/2026. Date of death: 14/12/2026")]],
      ["a day to come", [DIED, DAY("2030-12-14", "The patient died on 14/12/2030.")]],
      ["what may be the print on a pack", [DIED, DAY("2026-12-14", "expired on 14/12/2026")]],
    ])("offers no day, and fills none in after a plain yes: %s", async (_, facts) => {
      const { user, id } = await start({ outcome: "", seriousAnswer: "" });
      const view = await doc(user, id, facts);
      expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
      expect([view.question?.field, Object.values(view.question!.options!)]).toEqual(["died", YES_NO]);
      const now = await say(user, id, view, "YES");
      expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "" });
      expect(now.question?.field).toBe("deathDate");
    });
    it("offers no day when two papers do not agree", async () => {
      const { user, id } = await start({ outcome: "", seriousAnswer: "" });
      await doc(user, id, [DIED, DAY("2026-12-14")]);
      const second = await doc(user, id, [DIED, DAY("2026-12-15")]);
      expect(Object.values(second.question!.options!)).toEqual(YES_NO);
      await say(user, id, second, "YES");
      expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "" });
    });
    it.each([
      "She collapsed and died on 15/12/2026",
      "No, on 15/12/2026",
      "No, he died on 15/12/2026",
      "15/12/2026",
      "It was not the 14th. It was the 15th December.",
      "Not the date on that paper. She died yesterday.",
      "The date is wrong",
      "That was admission, not the date of death.",
      "The 14th is wrong. I don't know the date.",
      "It was on 15 Dec",
      "I meant 15/12 instead",
      "It was 15-12",
      "The death date was 15th December",
      "I meant December 15",
      "It was the next day",
    ])("offers no day when the reporter typed another: %s", async (words) => {
      const { user, id } = await start({ outcome: "", seriousAnswer: "" });
      const view = await doc(user, id, [DIED, DAY("2026-12-14")]);
      const now = await say(user, id, view, words);
      expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
      expect([now.question?.field, Object.values(now.question!.options!)]).toEqual(["died", YES_NO]);
      await say(user, id, now, "YES");
      expect(await about(user, id)).toEqual({ outcome: "FATAL", criteria: ["DEATH"], date: "" });
      expect(await stops(user, id)).toEqual([]);
    });
  });
  it("of somebody else in a paper says nothing about the patient", async () => {
    const { user, id } = await start({ outcome: "", seriousAnswer: "" });
    const view = await doc(user, id, [["outcome", "FATAL", "Family history: father died of MI"]]);
    expect(await about(user, id)).toEqual({ outcome: "", ...NOTHING });
    expect(view.question?.field).not.toBe("died");
    expect(await stops(user, id)).toEqual([]);
  });
  it("is filled in from a paper that tells of it", async () => {
    const { user, id } = await start({ outcome: "", seriousAnswer: "" });
    await doc(user, id, [["outcome", "FATAL", "Condition on discharge: Expired"]]);
    expect((await about(user, id)).outcome).toBe("FATAL");
  });

  it("does not become a recovery because a rash is better", async () => {
    const { user, id } = await start({ outcome: "FATAL", seriousAnswer: "" });
    const view = await getReportChat(user, id);
    const now = await say(user, id, view, "The rash is better", [update("", "outcome", "RECOVERING", "better")]);
    expect((await about(user, id)).outcome).toBe("FATAL");
    expect(now.question?.field).toBe("died");
    await say(user, id, now, "No, the patient did not die");
    expect((await about(user, id)).outcome).toBe("");
  });

  describe("taken back while something else is asked, with nothing read from the answer", () => {
    const died = { outcome: "FATAL", criteria: ["DEATH"], date: "2026-12-14" };
    async function dead() {
      const { user, id } = await start(ALL_OPEN);
      const view = await say(user, id, await getReportChat(user, id), "The patient died on 14/12/2026");
      expect(await about(user, id)).toEqual(died);
      expect(view.question?.field).not.toBe("died");
      return { user, id, view };
    }
    it("is asked about, and the words are shown", async () => {
      const { user, id, view } = await dead();
      const after = await say(user, id, view, "Sorry, that was the patient in the next bed.");
      expect(after.question?.field).toBe("died");
      expect(after.question?.text).toMatch(/next bed.*Did the patient die\?/);
      expect(reply(after)).toContain("still says that the patient died");
      expect(await about(user, id)).toEqual(died);
    });
    it("stays recorded after a yes, and is asked about again only after another correction", async () => {
      const { user, id, view } = await dead();
      const asked = await say(user, id, view, "He is alive.");
      let next = await say(user, id, asked, "YES");
      expect(await about(user, id)).toEqual(died);
      expect(next.question?.field).not.toBe("died");
      for (const words of ["He was treated in the ICU.", "His son told us about the tablets.", "We do not know."]) {
        next = await say(user, id, next, words);
        expect(next.question?.field).not.toBe("died");
      }
      next = await say(user, id, next, "I checked with the ward, she is alive.");
      expect(next.question?.field).toBe("died");
      await say(user, id, next, "NO");
      expect(await about(user, id)).toEqual({ outcome: "", criteria: [], date: "" });
    });
    it("is asked about again when nobody knew, and the reporter then hears more", async () => {
      const { user, id, view } = await dead();
      const asked = await say(user, id, view, "That was a mistake.");
      const unknown = await say(user, id, asked, "Not known");
      expect(unknown.question?.field).not.toBe("died");
      const after = await say(user, id, unknown, "The ward called back: he is alive and at home.");
      expect(after.question?.field).toBe("died");
      expect(after.question?.text).toContain("ward called back");
    });
  });
});
