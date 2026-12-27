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
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Answers that are unclear: what they leave open is asked in one question or shown for a look, never filled in as if it
// had been said, and "not known" leaves no guess in the report.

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
const values = async (user: User, id: string) => toFormValues((await loadCase(user, id)).c);
async function start(details?: object) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  if (details) await saveDraft(user, id, 0, form({ suspectedMedicines: [], concomitantProducts: [], ...details }));
  return { user, id };
}
const M = "T. Zorvix 10";

const P = "T. Plimota 5";
const details = { reactionStartDate: { value: "2026-11-22", approx: false }, outcome: "" };
const notes = async (id: string) =>
  chatState((await db.reportChat.findUnique({ where: { caseId: id }, select: { state: true } }))?.state).notes;
/** Skips questions as not known until this one comes up, or none is left. */
async function until(user: User, id: string, view: View, field: string) {
  for (let i = 0; i < 20 && view.question && view.question.field !== field; i++)
    view = await say(user, id, view, "Not known");
  return view;
}
/** Two medicines, both entered as suspected because nobody knows which one it was. */
async function two(user: User, id: string) {
  const view = await show(user, id, "prescription", { name: M, ...RX }, { name: P, ...RX });
  return say(user, id, await until(user, id, view, "name"), "Not known");
}
const stopped = (name: string) => ({
  ...update("x", "stopDate", "2026-11-25", "stopped on 25/11/2026"),
  entityName: name,
});

describe.skipIf(!hasTestDb)("unclear answers", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  // The AI leaves the name out, or picks one.
  it.each(["", M])(
    "asks which medicine a detail is of, and keeps the detail (%j)",
    async (guess) => {
      const { user, id } = await start(details);
      let view = await until(user, id, await two(user, id), "outcome");
      view = await say(user, id, view, "It was stopped on 25/11/2026", [stopped(guess)]);
      expect(view.question).toMatchObject({ kind: "which", options: { [M]: M, [P]: P } });
      expect(view.question?.text).toBe("Which medicine is this about: “It was stopped on 25/11/2026”?");
      for (const m of (await values(user, id)).suspectedMedicines) expect(m.stopDate.value).toBe("");
      view = await say(user, id, view, "plimota", [stopped(P)]);
      const by = Object.fromEntries((await values(user, id)).suspectedMedicines.map((m) => [m.name, m.stopDate.value]));
      expect(by).toEqual({ [M]: "", [P]: "2026-11-25" });
      expect(view.question?.kind).not.toBe("which");
      // The reporter's own words stay as they were written.
      expect(view.messages.filter((m) => m.role === "USER").at(-1)?.content).toBe("plimota");
      // It stays so when the report is opened again.
      await getReportChat(user, id);
      expect((await values(user, id)).suspectedMedicines.map((m) => m.stopDate.value).sort()).toEqual([
        "",
        "2026-11-25",
      ]);
    },
    90_000,
  );

  it("fills it in for both when it was both", async () => {
    const { user, id } = await start(details);
    let view = await until(user, id, await two(user, id), "outcome");
    view = await say(user, id, view, "It was stopped on 25/11/2026", [stopped("")]);
    await say(user, id, view, "both", [stopped(M), stopped(P)]);
    expect((await values(user, id)).suspectedMedicines.map((m) => m.stopDate.value)).toEqual([
      "2026-11-25",
      "2026-11-25",
    ]);
  }, 90_000);

  it.each(["Not known", "He is better now"])(
    "does not ask which one for ever: %s",
    async (words) => {
      const { user, id } = await start(details);
      let view = await until(user, id, await two(user, id), "outcome");
      view = await say(user, id, view, "It was stopped on 25/11/2026", [stopped("")]);
      view = await say(
        user,
        id,
        view,
        words,
        words === "Not known" ? [] : [update("", "outcome", "RECOVERING", words)],
      );
      expect(view.question?.kind).not.toBe("which");
      for (const m of (await values(user, id)).suspectedMedicines) expect(m.stopDate.value).toBe("");
    },
    90_000,
  );

  it("gives a detail without a name to the only medicine there is", async () => {
    const { user, id } = await start(details);
    const view = await until(user, id, await show(user, id, "prescription", { name: M, ...RX }), "outcome");
    await say(user, id, view, "It was stopped on 25/11/2026", [stopped("")]);
    expect((await values(user, id)).suspectedMedicines[0].stopDate.value).toBe("2026-11-25");
  }, 90_000);

  it("takes 'either of two' as not known which, and marks both", async () => {
    const { user, id } = await start(details);
    let view = await show(
      user,
      id,
      "prescription",
      { name: M, ...RX },
      { name: P, ...RX },
      { name: "T. Quarnel 2", ...RX },
    );
    view = await until(user, id, view, "name");
    view = await say(user, id, view, "either Zorvix or Plimota");
    const v = await values(user, id);
    expect(v.suspectedMedicines.map((m) => m.name)).toEqual([M, P]);
    expect(v.concomitantProducts.map((m) => m.name)).toEqual(["T. Quarnel 2"]);
    expect((await notes(id)).some((n) => n.kind === "UNDECIDED")).toBe(true);
    expect(view.question?.kind).not.toBe("suspect");
  }, 90_000);

  it("asks again what was done when a stopped medicine is still taken after all", async () => {
    const { user, id } = await start(details);
    let view = await until(user, id, await show(user, id, "prescription", { name: M, ...RX }), "actionTaken");
    view = await say(user, id, view, "DRUG_WITHDRAWN");
    view = await say(user, id, view, "stopped on 25/11/2026", [stopped(M)]);
    view = await say(user, id, view, "Sorry, he is still taking it", [
      update(M, "ongoing", "true", "he is still taking it"),
    ]);
    let [m] = (await values(user, id)).suspectedMedicines;
    expect([m.actionTaken, m.ongoing, m.stopDate.value]).toEqual(["", true, ""]);
    expect((await until(user, id, view, "actionTaken")).question?.entityName).toBe(M);
    view = await say(user, id, await getReportChat(user, id), "DOSE_REDUCED");
    [m] = (await values(user, id)).suspectedMedicines;
    expect([m.actionTaken, m.ongoing, m.stopDate.value]).toEqual(["DOSE_REDUCED", true, ""]);
  }, 90_000);

  it("never makes 'a bit better' recovered, and shows a doubt for a look", async () => {
    const { user, id } = await start(details);
    let view = await until(user, id, await show(user, id, "prescription", { name: M, ...RX }), "outcome");
    view = await say(user, id, view, "he is a bit better, eating again", [
      update("", "outcome", "RECOVERED", "he is a bit better"),
    ]);
    expect((await values(user, id)).outcome).toBe("RECOVERING");
    await say(user, id, view, "I think he recovered on Monday", [update("", "outcome", "RECOVERED", "he recovered")]);
    const v = await values(user, id);
    expect([v.outcome, v.reactionOngoing]).toEqual(["RECOVERED", false]);
    const kept = await notes(id);
    expect(kept.filter((n) => n.key === "outcome").map((n) => n.kind)).toContain("UNCLEAR");
    expect(kept.some((n) => n.key === "reactionOngoing")).toBe(false);
  }, 90_000);

  it.each([
    ["outcome", "Recovered", "RECOVERED"],
    ["reactionStartDate", "22/11/2026", "2026-11-22"],
  ] as const)("shows a value typed with a question mark for a look: %s", async (field, said, value) => {
    for (const mark of ["", "?"]) {
      const { user, id } = await start({ outcome: "", reactionStartDate: { value: "", approx: false } });
      const view = await until(user, id, await getReportChat(user, id), field);
      expect(view.question?.field).toBe(field);
      await say(user, id, view, said + mark, [update("", field, value, said)]);
      const held = (await values(user, id))[field];
      expect(typeof held === "object" ? held.value : held).toBe(value);
      const shown = (await notes(id)).filter((n) => n.key === field && n.kind === "UNCLEAR");
      expect(shown, `${said}${mark}`).toHaveLength(mark ? 1 : 0);
    }
  });
  it("leaves no batch of a guessed pack when it is not known which one was taken", async () => {
    const { user, id } = await start(details);
    const pack = (batchLot: string, expiryDate: string) =>
      show(user, id, "pack", { name: "Zorvix 10", batchLot, expiryDate });
    await show(user, id, "prescription", { name: M, ...RX });
    await pack("ZA1001", "2027-10");
    let view = await until(user, id, await pack("ZB2002", "2028-01"), "pack");
    expect(view.question?.kind).toBe("pack");
    view = await say(user, id, view, "Not known");
    const batch = async () => {
      const [m] = (await values(user, id)).suspectedMedicines;
      return [
        m.batchLot,
        m.expiryDate.value,
        m.unknownFields.includes("batchLot"),
        m.unknownFields.includes("expiryDate"),
      ];
    };
    expect(await batch()).toEqual(["", "", true, true]);
    const packs = (await notes(id)).find((n) => n.key.startsWith("packs:"));
    expect(packs?.message).toMatch(/ZA1001.*ZB2002.*no batch number or expiry date was entered/);
    // Another photo of one of them does not tell either.
    await pack("ZA1001", "2027-10");
    expect(await batch()).toEqual(["", "", true, true]);
    // The reporter finds the box after all.
    await say(user, id, await getReportChat(user, id), "Zorvix batch is ZB2002", [
      update(M, "batchLot", "ZB2002", "batch is ZB2002"),
    ]);
    expect((await batch())[0]).toBe("ZB2002");
  }, 90_000);
});
