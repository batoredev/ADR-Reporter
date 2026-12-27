import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { emptySuspectedMedicine } from "@/lib/domain/case-form";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Answers that come together, late or out of order: each goes to the medicine and the detail it was given for.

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
const date = (value: string) => ({ value, approx: false });
/** One suspected medicine with nothing but its name, so its details are asked for in one question. */
async function start(more: Partial<ReturnType<typeof emptySuspectedMedicine>> = {}, others: string[] = []) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(
    user,
    id,
    0,
    form({
      suspectedMedicines: [
        { ...emptySuspectedMedicine(), name: "Amoxicillin 500 mg", actionTaken: "DRUG_WITHDRAWN", ...more },
        ...others.map((name) => ({ ...emptySuspectedMedicine(), name, actionTaken: "DRUG_WITHDRAWN" as const })),
      ],
    }),
  );
  return { user, id };
}
type View = Awaited<ReturnType<typeof getReportChat>>;
/** The AI gives nothing, so only what the question makes of the words counts. */
async function say(user: User, id: string, view: View, content: string, updates: object[] = []) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: { reply: "", roles: [], updates },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  try {
    return await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
      questionFields: view.question?.fields,
    });
  } finally {
    spy.mockRestore();
  }
}
async function first(user: User, id: string) {
  const { c } = await loadCase(user, id);
  const m = c.suspectedMedicines[0];
  return { dose: m.dose ?? "", frequency: m.frequency ?? "", start: m.startDate ?? "", stop: m.stopDate ?? "" };
}
/** Skips ahead to the question about the medicine's details. */
async function atDetails(user: User, id: string) {
  let view = await getReportChat(user, id);
  for (let i = 0; i < 12 && view.question && view.question.field !== "details"; i++)
    view = await say(user, id, view, "not known");
  expect(view.question?.field).toBe("details");
  return view;
}

describe.skipIf(!hasTestDb)("answers given together, late or out of order", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it("keeps a typed detail that a photo filled while it was typed", async () => {
    const { user, id } = await start({ route: "Oral", indication: "fever", stopDate: date("2026-10-09") });
    const view = await atDetails(user, id);
    expect(view.question?.fields).toEqual(["dose", "frequency", "startDate"]);
    await show(user, id, "prescription", { name: "Amoxicillin 500 mg", dose: "250 mg" });
    expect((await first(user, id)).dose).toBe("250 mg");
    await say(user, id, view, "500 mg twice a day from 05/10/2026");
    expect(await first(user, id)).toMatchObject({ dose: "500 mg", start: "2026-10-05" });
  }, 60_000);

  it("still understands an answer whose question a photo has settled", async () => {
    const { user, id } = await start({
      dose: "500 mg",
      route: "Oral",
      indication: "fever",
      startDate: date("2026-10-01"),
      stopDate: date("2026-10-09"),
    });
    const view = await atDetails(user, id);
    expect(view.question?.fields).toEqual(["frequency"]);
    await show(user, id, "prescription", { name: "Amoxicillin 500 mg", frequency: "1-0-1" });
    await say(user, id, view, "three times a day");
    expect((await first(user, id)).frequency.toLowerCase()).toMatch(/three|tds|thrice/);
    expect((await first(user, id)).start).toBe("2026-10-01");
  }, 60_000);

  it("does not take a late answer for the question shown now", async () => {
    const { user, id } = await start({}, ["Cefuroxime 250 mg"]);
    const view = await atDetails(user, id);
    expect(view.question?.entityName).toBe("Amoxicillin 500 mg");
    const next = await say(user, id, view, "500 mg twice a day oral from 05/10/2026 to 08/10/2026 for fever");
    expect(next.question?.entityName).toBe("Cefuroxime 250 mg");
    // The same page again, from another tab: the first medicine's question.
    await say(user, id, view, "1 capsule three times a day");
    const { c } = await loadCase(user, id);
    expect((await first(user, id)).frequency.toLowerCase()).toMatch(/three|tds|thrice/);
    expect(c.suspectedMedicines[1]).toMatchObject({ dose: null, frequency: null, startDate: null });
  }, 60_000);

  it("leaves what a photo filled when the late answer is that it is not known", async () => {
    const { user, id } = await start({
      dose: "500 mg",
      route: "Oral",
      indication: "fever",
      startDate: date("2026-10-01"),
      stopDate: date("2026-10-09"),
    });
    const view = await atDetails(user, id);
    await show(user, id, "prescription", { name: "Amoxicillin 500 mg", frequency: "1-0-1" });
    await say(user, id, view, "not known");
    expect((await first(user, id)).frequency).toBe("1-0-1");
    expect((await loadCase(user, id)).c.suspectedMedicines[0].unknownFields).not.toContain("frequency");
  }, 60_000);

  it.each([
    ['asks which medicine "it" is', "", false],
    ['takes "it" for the medicine named just before', "Cefuroxime 250 mg was for cough", true],
  ])(
    "%s",
    async (_, earlier, used) => {
      const { user, id } = await start({}, ["Cefuroxime 250 mg"]);
      let view = await getReportChat(user, id);
      if (earlier) view = await say(user, id, { ...view, question: null }, earlier);
      const dose = {
        entity: "medicine",
        entityName: "Cefuroxime 250 mg",
        field: "frequency",
        value: "twice a day",
        sourceText: "twice a day",
        approximate: false,
        uncertain: false,
      };
      view = await say(user, id, { ...view, question: null }, "it was given twice a day", [dose]);
      const { c } = await loadCase(user, id);
      expect(c.suspectedMedicines.map((m) => Boolean(m.frequency))).toEqual([false, used]);
      expect(/Which medicine is this about/.test(view.messages.at(-1)!.content)).toBe(!used);
    },
    60_000,
  );

  it("does not guess whose dose is corrected, and takes it once the medicine is named", async () => {
    const { user, id } = await start({ dose: "500 mg" }, ["Cefuroxime 250 mg"]);
    let view = await getReportChat(user, id);
    const dose = (sourceText: string) => [
      {
        entity: "medicine",
        entityName: "Amoxicillin 500 mg",
        field: "dose",
        value: "50 mg",
        sourceText,
        approximate: false,
        uncertain: false,
      },
    ];
    view = await say(user, id, { ...view, question: null }, "sorry, 50 mg", dose("50 mg"));
    expect((await first(user, id)).dose).toBe("500 mg");
    expect(view.messages.at(-1)!.content).toContain("Which medicine is this about?");
    await say(user, id, { ...view, question: null }, "Amoxicillin was 50 mg", dose("50 mg"));
    expect((await first(user, id)).dose).toBe("50 mg");
  }, 60_000);

  it("takes the medicine from the reviewer's note when the report was returned for it", async () => {
    const { user, id } = await start({ dose: "500 mg" }, ["Cefuroxime 250 mg"]);
    let view = await getReportChat(user, id);
    // An older message about the other medicine does not win over the newer note.
    await say(user, id, { ...view, question: null }, "Cefuroxime is a new brand here");
    await db.adrCase.update({ where: { id }, data: { status: "RETURNED" } });
    await db.reviewDecision.create({
      data: {
        caseId: id,
        versionNo: 1,
        reviewerId: (await userFor("hod@demo.test")).id,
        decision: "RETURN",
        reason: "Please check the dose of amoxicillin with the ward.",
      },
    });
    view = await getReportChat(user, id);
    const update = {
      entity: "medicine",
      entityName: "Amoxicillin 500 mg",
      field: "dose",
      value: "250 mg",
      sourceText: "250 mg",
      approximate: false,
      uncertain: false,
    };
    await say(user, id, { ...view, question: null }, "the ward says 250 mg", [update]);
    expect((await first(user, id)).dose).toBe("250 mg");
  }, 60_000);
});
