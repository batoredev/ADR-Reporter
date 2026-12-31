import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptyConcomitantProduct, emptySuspectedMedicine, toFormValues } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// "He also took Cefixime 200 mg" with Cefixime 400 mg in the report: another strength, type, salt or form is another
// medicine. It never changes the one already entered, and it is not lost while the suspected one is being asked.

type User = Awaited<ReturnType<typeof userFor>>;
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
async function typed(suspected: string[], concomitant: string[] = []) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(
    user,
    id,
    0,
    form({
      suspectedMedicines: suspected.map((name) => ({ ...emptySuspectedMedicine(), name })),
      concomitantProducts: concomitant.map((name) => ({ ...emptyConcomitantProduct(), name })),
    }),
  );
  return { user, id };
}

type Update = { field: string; value: string; name?: string; quote?: string };
const FIRST = "Cefixime 400 mg tablet";
/** One prescribed medicine, then a message, with what the AI made of it. */
async function told(first: string, text: string, updates: Update[] = [], roles: object[] = []) {
  const { user, id } = await typed([]);
  const view = await show(user, id, "prescription", { name: first, dose: "1 tablet", frequency: "1-0-0" });
  return { user, id, view: await say(user, id, view, text, updates, roles) };
}
async function say(
  user: User,
  id: string,
  view: Awaited<ReturnType<typeof getReportChat>>,
  content: string,
  updates: Update[] = [],
  roles: object[] = [],
) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      updates: updates.map(({ field, value, name, quote }) => ({
        entity: "medicine",
        entityName: name ?? "Cefixime",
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
const report = async (user: User, id: string) => {
  const { c } = await loadCase(user, id);
  const shown = (m: { name: string | null; dose: string | null; frequency: string | null }) => [
    m.name,
    m.dose,
    m.frequency,
  ];
  return { suspected: c.suspectedMedicines.map(shown), others: c.concomitantProducts.map(shown) };
};
const waitingIn = (view: Awaited<ReturnType<typeof getReportChat>>) =>
  view.summary.attention.filter((n) => /not in the report yet/.test(n.message)).map((n) => n.message);

describe.skipIf(!hasTestDb)("a second product of a medicine already in the report, named by the reporter", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each([
    ["nothing", []],
    ["its name", [{ field: "name", value: "Cefixime 200 mg tablet" }]],
    [
      "its strength as a dose of cefixime",
      [
        { field: "name", value: "Cefixime 200 mg tablet", name: "Cefixime 200 mg tablet" },
        { field: "dose", value: "200 mg" },
      ],
    ],
  ] as [string, Update[]][])(
    "waits for the suspected medicine, and leaves the first alone, when the AI read %s",
    async (_, updates) => {
      const { user, id, view } = await told(FIRST, "He also took Cefixime 200 mg tablet", updates);
      expect(await report(user, id)).toEqual({ suspected: [[FIRST, "1 tablet", "1-0-0"]], others: [] });
      expect(view.question?.kind).toBe("suspect");
      expect(Object.keys(view.question?.options ?? {}).sort()).toEqual(["Cefixime 200 mg tablet", FIRST]);
      expect(view.messages.at(-1)?.content).toBe("Noted: Cefixime 200 mg tablet.");
      expect(waitingIn(view)).toEqual([expect.stringContaining("Cefixime 200 mg tablet")]);
      const after = await say(user, id, view, FIRST);
      const { suspected, others } = await report(user, id);
      expect(suspected).toEqual([[FIRST, "1 tablet", "1-0-0"]]);
      expect(others.map(([name]) => name)).toEqual(["Cefixime 200 mg tablet"]);
      expect(waitingIn(after)).toEqual([]);
    },
    60_000,
  );

  it("is entered beside the first when the AI says it was another medicine", async () => {
    const name = "Cefixime 200 mg tablet";
    const { user, id } = await told(
      FIRST,
      `He also took ${name} twice daily`,
      [
        { field: "name", value: name, name },
        { field: "frequency", value: "twice daily", name },
      ],
      [{ entityName: name, role: "CONCOMITANT", sourceText: `also took ${name}` }],
    );
    expect(await report(user, id)).toEqual({
      suspected: [[FIRST, "1 tablet", "1-0-0"]],
      others: [[name, null, "twice daily"]],
    });
  }, 60_000);

  // Until it is answered, the one that was typed is presumed, and that of the prescription waits: nobody said it was taken.
  const waits = (view: Awaited<ReturnType<typeof getReportChat>>, name: string) =>
    view.summary.attention.some((n) =>
      n.message
        .split(/ (?:is|are) not in the report yet/)[0]
        .split(", ")
        .includes(name),
    );

  it("is asked about when the words do not say that it was added", async () => {
    const { user, id, view } = await told(FIRST, "T. Cefixime 200 mg BD");
    expect(view.question?.kind).toBe("pair");
    expect(await report(user, id)).toEqual({ suspected: [["T. Cefixime 200 mg", null, "BD"]], others: [] });
    expect(waits(view, FIRST)).toBe(true);
    const after = await say(user, id, view, "DIFFERENT");
    expect(after.question?.kind).toBe("suspect");
    expect(waits(after, FIRST)).toBe(true);
    await say(user, id, after, "T. Cefixime 200 mg");
    expect(await report(user, id)).toEqual({
      suspected: [["T. Cefixime 200 mg", null, "BD"]],
      others: [[FIRST, "1 tablet", "1-0-0"]],
    });
  }, 60_000);

  // "Also" and "not" of another sentence say nothing about this medicine.
  it.each([
    ["Paracetamol 500 mg tablet", "She was taking Dolo 650 for fever. She also used a nasal spray.", "Dolo 650"],
    ["Paracetamol 500 mg tablet", "She was taking Dolo 650 for fever. It was not serious.", "Dolo 650"],
    [FIRST, "Inj. Ceftriaxone was also given. T. Cefixime 200 mg BD", "Cefixime 200 mg"],
  ])(
    "is asked about when another sentence has the word: %s, %s",
    async (first, text, second) => {
      const { user, id, view } = await told(first, text);
      expect(view.question?.kind).toBe("pair");
      expect(view.question?.text).toContain(second);
      const { suspected, others } = await report(user, id);
      expect(others).toEqual([]);
      expect(suspected).toHaveLength(1);
      expect(suspected[0][0]).toContain(second);
      expect(waits(view, first)).toBe(true);
      await say(user, id, await say(user, id, view, "DIFFERENT"), suspected[0][0] ?? "");
      const now = await report(user, id);
      expect(now.suspected).toEqual(suspected);
      expect(now.others).toContainEqual([first, "1 tablet", "1-0-0"]);
    },
    60_000,
  );

  // Before, the name kept 400 mg and the dose "1 tablet" became 200 mg.
  it.each([
    ["That is wrong. It was Cefixime 200 mg tablet.", []],
    ["It was Cefixime 200 mg tablet, not 400", [{ field: "name", value: "Cefixime 200 mg tablet" }]],
    ["It was 200 mg, not 400 mg", [{ field: "dose", value: "200 mg" }]],
  ] as [string, Update[]][])(
    "puts the strength of the first right: %s",
    async (text, updates) => {
      const { user, id, view } = await told(FIRST, text, updates);
      const right = { suspected: [["Cefixime 200 mg tablet", "1 tablet", "1-0-0"]], others: [] };
      expect(await report(user, id)).toEqual(right);
      expect(view.messages.at(-1)?.content).toBe(`Corrected: ${FIRST} is now Cefixime 200 mg tablet.`);
      // The prescription says 400 mg: that stays visible for the reviewer.
      expect(view.summary.attention.some((n) => /different strengths \(400 mg, 200 mg\)/.test(n.message))).toBe(true);
      // The same prescription photographed again changes nothing.
      await show(user, id, "prescription", { name: FIRST, dose: "1 tablet", frequency: "1-0-0" });
      expect(await report(user, id)).toEqual(right);
      // The pack of the right strength belongs to it.
      await show(user, id, "pack", { name: "Taxim-O 200", composition: "Cefixime Tablets 200 mg", batchLot: "TX2001" });
      const { c } = await loadCase(user, id);
      expect(c.suspectedMedicines.map((m) => [m.name, m.batchLot])).toEqual([["Cefixime 200 mg tablet", "TX2001"]]);
    },
    90_000,
  );

  it("puts a dose given as the strength right with it", async () => {
    const { user, id } = await typed([]);
    const view = await show(user, id, "prescription", { name: FIRST, dose: "400 mg", frequency: "1-0-0" });
    await say(user, id, view, "It was Cefixime 200 mg tablet, not 400");
    expect((await report(user, id)).suspected).toEqual([["Cefixime 200 mg tablet", "200 mg", "1-0-0"]]);
  }, 60_000);

  it("changes only the dose when the dose is corrected", async () => {
    const { user, id } = await told(FIRST, "The dose was 200 mg, not 400 mg", [{ field: "dose", value: "200 mg" }]);
    expect((await report(user, id)).suspected).toEqual([[FIRST, "200 mg", "1-0-0"]]);
  }, 60_000);

  it.each(["He did not take Cefixime 200 mg", "He was not given Cefixime 200 mg tablet"])(
    "is not entered when it was not taken: %s",
    async (text) => {
      const { user, id, view } = await told(FIRST, text, [{ field: "name", value: "Cefixime 200 mg tablet" }]);
      expect(await report(user, id)).toEqual({ suspected: [[FIRST, "1 tablet", "1-0-0"]], others: [] });
      expect(waitingIn(view)).toEqual([]);
      expect(view.question?.kind).not.toBe("pair");
    },
    60_000,
  );

  it.each([
    [FIRST, "Cefixime was 200 mg twice daily"],
    ["Metformin XR 500 mg tablet", "He also took metformin at night"],
    ["Amoxicillin 500 mg tablet", "He also took the amoxicillin 500 mg capsule at night"],
  ])(
    "is not seen in a looser name of the first: %s, %s",
    async (first, text) => {
      const { user, id, view } = await told(first, text);
      expect(waitingIn(view)).toEqual([]);
      expect(["pair", "suspect"]).not.toContain(view.question?.kind);
      const { suspected, others } = await report(user, id);
      expect([...suspected, ...others].map(([name]) => name)).toEqual([first]);
    },
    60_000,
  );

  it("is no longer called missing once it was added in the form", async () => {
    const { user, id, view } = await told(FIRST, "He also took Cefixime 200 mg tablet");
    expect(waitingIn(view)).toHaveLength(1);
    const { c } = await loadCase(user, id);
    const values = toFormValues(c);
    values.concomitantProducts.push({ ...emptyConcomitantProduct(), name: "Cefixime 200 mg tablet" });
    await saveDraft(user, id, c.lockVersion, values);
    expect(waitingIn(await getReportChat(user, id))).toEqual([]);
  }, 60_000);
});

describe.skipIf(!hasTestDb)("the questions about two products of one medicine", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  const SECOND = "Cefixime 200 mg tablet";
  /** Answers every question, "not known" where nothing is given, and lists what was asked about the medicines. */
  async function through(user: User, id: string, answers: Record<string, string>) {
    const texts: string[] = [];
    let view = await getReportChat(user, id);
    for (let i = 0; i < 30 && view.question; i++) {
      const { entityName, field, text } = view.question;
      const about = entityName ? `${entityName}: ${field}` : field;
      if (entityName) texts.push(about);
      const before = view.question.key;
      view = await say(user, id, view, answers[about] ?? "Not known");
      expect(view.question?.key, text).not.toBe(before);
    }
    expect(view.question).toBeNull();
    return texts;
  }
  const details = async (user: User, id: string) =>
    (await loadCase(user, id)).c.suspectedMedicines.map((m) => [m.name, m.actionTaken, m.dose, m.frequency]);

  it("are asked for each, and each answer goes to its own", async () => {
    const { user, id } = await typed([FIRST, SECOND]);
    const texts = await through(user, id, {
      [`${FIRST}: actionTaken`]: "DRUG_WITHDRAWN",
      [`${SECOND}: actionTaken`]: "DOSE_NOT_CHANGED",
      [`${FIRST}: details`]: "1 tablet twice daily by mouth from 10/10/2026 to 12/10/2026 for fever",
      [`${SECOND}: details`]: "2 tablets once daily by mouth from 11/10/2026 for cough",
    });
    for (const name of [FIRST, SECOND])
      for (const field of ["actionTaken", "details"])
        expect(texts.filter((t) => t === `${name}: ${field}`)).toHaveLength(1);
    expect(await details(user, id)).toEqual([
      [FIRST, "DRUG_WITHDRAWN", "1 tablet", expect.stringMatching(/twice daily|BD/i)],
      [SECOND, "DOSE_NOT_CHANGED", "2 tablets", expect.stringMatching(/once daily|OD/i)],
    ]);
  }, 90_000);

  it("are asked for the second when the first is not known", async () => {
    const { user, id } = await typed([FIRST, SECOND]);
    await through(user, id, { [`${SECOND}: actionTaken`]: "DRUG_WITHDRAWN" });
    expect((await details(user, id)).map(([name, action]) => [name, action])).toEqual([
      [FIRST, "UNKNOWN"],
      [SECOND, "DRUG_WITHDRAWN"],
    ]);
  }, 90_000);

  it("are asked for the suspected one with the other among the other medicines", async () => {
    const { user, id } = await typed([FIRST], [SECOND]);
    const texts = await through(user, id, { [`${FIRST}: actionTaken`]: "DRUG_WITHDRAWN" });
    expect(texts).toContain(`${FIRST}: actionTaken`);
    expect(texts.filter((t) => t.startsWith(SECOND))).toEqual([]);
    expect((await details(user, id))[0].slice(0, 2)).toEqual([FIRST, "DRUG_WITHDRAWN"]);
  }, 90_000);

  it("do not take details written for the other", async () => {
    const { user, id } = await typed([FIRST, SECOND]);
    await through(user, id, {
      [`${FIRST}: details`]: `${SECOND} 2 tablets once daily from 11/10/2026 for cough`,
    });
    const [first] = await details(user, id);
    expect(first[2]).not.toBe("2 tablets");
  }, 90_000);

  it("are not asked again for a medicine when another strength is added later", async () => {
    const { user, id } = await typed([FIRST]);
    await through(user, id, { [`${FIRST}: actionTaken`]: "DRUG_WITHDRAWN" });
    const { c } = await loadCase(user, id);
    const values = toFormValues(c);
    values.suspectedMedicines.push({ ...emptySuspectedMedicine(), name: SECOND });
    await saveDraft(user, id, c.lockVersion, values);
    const texts = await through(user, id, { [`${SECOND}: actionTaken`]: "DRUG_WITHDRAWN" });
    expect(texts.filter((t) => t.startsWith(FIRST))).toEqual([]);
    expect(texts).toContain(`${SECOND}: actionTaken`);
  }, 90_000);

  it("are not asked again for the one that is left after the other was removed", async () => {
    const { user, id } = await typed([FIRST, SECOND]);
    await through(user, id, { [`${SECOND}: actionTaken`]: "DRUG_WITHDRAWN" });
    const { c } = await loadCase(user, id);
    const values = toFormValues(c);
    values.suspectedMedicines = values.suspectedMedicines.filter((m) => m.name === SECOND);
    await saveDraft(user, id, c.lockVersion, values);
    expect(await through(user, id, {})).toEqual([]);
  }, 90_000);

  it.each(["typed", "prescribed"])(
    "are asked for the second when the first, %s and skipped, is removed or renamed in the form",
    async (how) => {
      for (const change of ["removed", "renamed"]) {
        const { user, id } = await typed(how === "typed" ? [FIRST, SECOND] : []);
        let view = await getReportChat(user, id);
        if (how === "prescribed") {
          await show(user, id, "prescription", { name: FIRST }, { name: SECOND });
          view = await getReportChat(user, id);
          expect(view.question?.kind).toBe("suspect");
          view = await say(
            user,
            id,
            view,
            "both are suspected",
            [],
            [FIRST, SECOND].map((entityName) => ({ entityName, role: "SUSPECTED", sourceText: "both are suspected" })),
          );
        }
        expect([view.question?.entityName, view.question?.field]).toEqual([FIRST, "actionTaken"]);
        await say(user, id, view, "Not known");
        const { c } = await loadCase(user, id);
        const values = toFormValues(c);
        if (change === "removed") values.suspectedMedicines.splice(0, 1);
        else values.suspectedMedicines[0].name = "Azithromycin 500 mg tablet";
        await saveDraft(user, id, c.lockVersion, values);
        const texts = await through(user, id, { [`${SECOND}: actionTaken`]: "DRUG_WITHDRAWN" });
        expect(texts, change).toContain(`${SECOND}: actionTaken`);
        expect(texts, change).not.toContain("Azithromycin 500 mg tablet: actionTaken");
        const last = (await details(user, id)).at(-1)!;
        expect(last.slice(0, 2), change).toEqual([SECOND, "DRUG_WITHDRAWN"]);
      }
    },
    90_000,
  );

  it("take the bare name in an answer for the one asked about", async () => {
    const { user, id } = await typed([FIRST, SECOND]);
    let view = await getReportChat(user, id);
    for (let i = 0; i < 30 && view.question?.entityName !== SECOND; i++) view = await say(user, id, view, "Not known");
    expect(view.question?.field).toBe("actionTaken");
    await say(user, id, view, "they cut the cefixime down", [
      { field: "actionTaken", value: "DOSE_REDUCED", quote: "cut the cefixime down" },
    ]);
    expect((await details(user, id)).map(([name, action]) => [name, action])).toEqual([
      [FIRST, "UNKNOWN"],
      [SECOND, "DOSE_REDUCED"],
    ]);
  }, 90_000);
});
