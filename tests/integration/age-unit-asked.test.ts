import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { db } from "@/server/db";
import { toFormValues } from "@/lib/domain/case-form";
import type { ChatExtraction } from "@/lib/domain/chat-extraction";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { getReportChat, sendReportChatMessage, type ReportChatView } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// "6" can be six years or six months, and the dose of a child depends on it. Under 18 the unit is asked when nobody
// wrote it, also when the AI returns years. From 18 on a number alone is in years.

type User = Awaited<ReturnType<typeof userFor>>;
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const read = (value: string, sourceText = value) => ({ value, sourceText, uncertain: false, approximate: false });

async function start() {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ patientInitials: "", ageValue: "", ageUnit: "", gender: "" }));
  return { user, id };
}
/** An answer; `updates` is what the AI makes of it, and null stands for an AI that is away. */
async function say(user: User, id: string, content: string, updates: object[] | null = null) {
  const spy = vi.spyOn(provider, "generateWithFallback");
  if (updates)
    spy.mockResolvedValue({
      output: { roles: [], updates },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
  else spy.mockRejectedValue(new Error("no AI"));
  const view = await getReportChat(user, id);
  return sendReportChatMessage(user, id, {
    requestId: randomUUID(),
    revision: view.revision,
    lockVersion: view.lockVersion,
    content,
    questionKey: view.question?.key ?? null,
  });
}
const said = (field: string, value: string, sourceText: string) => ({
  entity: "case",
  entityName: "",
  field,
  value,
  sourceText,
  approximate: false,
  uncertain: false,
});
async function prescription(user: User, id: string, patient: Partial<ChatExtraction["patient"]>) {
  const tag = randomUUID();
  const buffer = await sharp({ create: { width: 400, height: 300, channels: 3, background: "white" } })
    .withExif({ IFD0: { ImageDescription: tag } })
    .png()
    .toBuffer();
  await uploadChatBatch(user, id, randomUUID(), [
    new File([new Uint8Array(buffer)], `${tag}.png`, { type: "image/png" }),
  ]);
  vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: {
      patient: { initials: none, age: none, ageUnit: none, gender: none, weightKg: none, ...patient },
      reaction: { terms: none, startDate: none, stopDate: none, description: none, management: none },
      medicalHistory: none,
      medications: [],
      investigations: [],
      documentNotes: null,
      extraFields: [],
      documentType: "PRESCRIPTION",
      documentDate: null,
    } as unknown as ChatExtraction,
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  expect(await processChatJob(id, user)).toEqual({ processed: true });
  return getReportChat(user, id);
}
const age = async (user: User, id: string) => {
  const { ageValue, ageUnit } = toFormValues((await loadCase(user, id)).c);
  return [ageValue, ageUnit];
};
const asksUnit = (view: ReportChatView) => view.question?.field === "ageUnit";

describe.skipIf(!hasTestDb)("an age without a unit", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  it.each([
    ["R.K., 6, M", "6"],
    ["R.K. 17/F", "17"],
    ["R.K. 2 F", "2"],
  ])("%s: years or months is asked, and nothing is entered before", async (typed, value) => {
    const { user, id } = await start();
    const view = await say(user, id, typed);
    expect(await age(user, id)).toEqual([value, ""]);
    expect(view.question).toMatchObject({
      field: "ageUnit",
      text: `Is the patient ${value} years or ${value} months old?`,
      required: true,
    });
    expect(Object.keys(view.question!.options!)).toEqual(["YEARS", "MONTHS", "WEEKS", "DAYS"]);
  });

  it.each([
    ["YEARS", "YEARS"],
    ["MONTHS", "MONTHS"],
    ["years", "YEARS"],
    ["months.", "MONTHS"],
    ["6 years", "YEARS"],
    ["he is 6 months old", "MONTHS"],
    ["6 mahine", "MONTHS"],
    ["6 साल", "YEARS"],
  ])("the answer %s settles it without the AI", async (typed, unit) => {
    const { user, id } = await start();
    await say(user, id, "R.K., 6, M");
    const view = await say(user, id, typed);
    expect(await age(user, id)).toEqual(["6", unit]);
    expect(asksUnit(view)).toBe(false);
    const row = view.summary.sections.flatMap((s) => s.rows).find((r) => r.path === "age");
    expect(row?.notes).toEqual([]);
  });

  it.each(["6", "yes", "not sure, 6 or 7 maybe"])("%s does not say the unit: it is asked again", async (typed) => {
    const { user, id } = await start();
    await say(user, id, "R.K., 6, M");
    const view = await say(user, id, typed);
    expect(await age(user, id)).toEqual(["6", ""]);
    expect(asksUnit(view)).toBe(true);
  });

  it("“not known” leaves it open and does not become years", async () => {
    const { user, id } = await start();
    await say(user, id, "R.K., 6, M");
    const view = await say(user, id, "I don't know");
    expect(await age(user, id)).toEqual(["6", ""]);
    expect(asksUnit(view)).toBe(false);
    expect(view.completeness.missing.map((m) => m.message)).toContain("Unit of the age: years, months, weeks or days");
  });

  it("years that only the AI says are asked, for a message", async () => {
    const { user, id } = await start();
    const words = "The patient R.K. is a boy of 6 with a rash";
    const view = await say(user, id, words, [
      said("patientInitials", "R.K.", "R.K."),
      said("ageValue", "6", "a boy of 6"),
      said("ageUnit", "YEARS", "a boy of 6"),
      said("gender", "MALE", "a boy"),
    ]);
    expect(await age(user, id)).toEqual(["6", ""]);
    expect(asksUnit(view)).toBe(true);
    // The answer stands against the AI's reading, and nothing is left to check.
    const after = await say(user, id, "MONTHS");
    expect(await age(user, id)).toEqual(["6", "MONTHS"]);
    expect(after.summary.attention).toEqual([]);
  });

  it.each([
    ["6", "6", "", true],
    ["6 / M", "6", "", true],
    ["6 Y / M", "6", "YEARS", false],
    ["6 yrs", "6", "YEARS", false],
    ["Age (yrs): 6", "6", "YEARS", false],
    ["34 / F", "34", "YEARS", false],
    ["18", "18", "YEARS", false],
  ])("a prescription with “%s”, read as years: %s %s", async (quote, value, unit, asked) => {
    const { user, id } = await start();
    const view = await prescription(user, id, {
      initials: read("R.K."),
      age: read(value, quote),
      ageUnit: read("YEARS", quote),
      gender: read("MALE", "M"),
    });
    expect(await age(user, id)).toEqual([value, unit]);
    expect(asksUnit(view)).toBe(asked);
    // Opening the report again changes nothing.
    await getReportChat(user, id);
    expect(await age(user, id)).toEqual([value, unit]);
  });

  it("another photo that says the unit answers the question", async () => {
    const { user, id } = await start();
    await prescription(user, id, { initials: read("R.K."), age: read("6"), ageUnit: read("YEARS", "6") });
    const view = await prescription(user, id, {
      initials: read("R.K."),
      age: read("6", "6 months"),
      ageUnit: read("MONTHS", "6 months"),
    });
    expect(await age(user, id)).toEqual(["6", "MONTHS"]);
    expect(asksUnit(view)).toBe(false);
  });
});
