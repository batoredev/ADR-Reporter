import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { emptySuspectedMedicine } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

// Words that answer a question without giving the detail are never saved as the detail, and a unit the app took by
// itself is always shown as such.

type User = Awaited<ReturnType<typeof userFor>>;
async function start(values: Parameters<typeof form>[0]) {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form(values));
  return { user, id };
}
async function say(user: User, id: string, content: string, updates: object[] = [], questionKey: string | null = null) {
  const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
    output: { reply: "", roles: [], updates },
    provider: "fixture",
    model: "test",
    meta: {},
    attempts: [],
  } as never);
  try {
    const view = await getReportChat(user, id);
    return await sendReportChatMessage(user, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey,
    });
  } finally {
    spy.mockRestore();
  }
}
const ageRow = async (user: User, id: string) =>
  (await getReportChat(user, id)).summary.sections.flatMap((s) => s.rows).find((r) => r.path === "age");

describe.skipIf(!hasTestDb)("answers that give no detail", () => {
  beforeEach(() => vi.stubEnv("AI_PROVIDER", "fixture"));
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  it.each([
    ["both", false],
    ["the first one", false],
    ["DL-123456", true],
    ["AB 12 C", true],
  ])("a batch number the AI quotes from %s is saved: %s", async (value, saved) => {
    const { user, id } = await start({
      suspectedMedicines: [{ ...emptySuspectedMedicine(), name: "Amoxicillin 500 mg", batchLot: "OLD1234" }],
    });
    const update = { entity: "medicine", entityName: "Amoxicillin 500 mg", field: "batchLot", value };
    await say(user, id, value, [{ ...update, sourceText: value, approximate: false, uncertain: false }]);
    const { c } = await loadCase(user, id);
    expect(c.suspectedMedicines[0].batchLot).toBe(saved ? value : "OLD1234");
  });

  it("shows that an age with no unit was taken as years, until the unit is given", async () => {
    const { user, id } = await start({ patientInitials: "R.K.", ageValue: "", ageUnit: "" });
    const asked = (await getReportChat(user, id)).question;
    expect(asked?.fields ?? [asked?.field]).toContain("ageValue");
    await say(user, id, "30", [], asked!.key);
    let row = await ageRow(user, id);
    expect(row?.value).toBe("30 years");
    expect(row?.source).toBe("Your answer");
    expect(row?.notes.map((n) => n.message)).toEqual(["No unit was given, so this was taken as years."]);

    const age = (value: string, field: string, sourceText: string) => ({
      entity: "case",
      entityName: "",
      field,
      value,
      sourceText,
      approximate: false,
      uncertain: false,
    });
    await say(user, id, "the age is 30 years", [
      age("30", "ageValue", "30 years"),
      age("YEARS", "ageUnit", "30 years"),
    ]);
    row = await ageRow(user, id);
    expect([row?.value, row?.notes]).toEqual(["30 years", []]);
  });

  it.each([
    ["R.K. 34/F", "34 years", true],
    ["R.K. — 6 — M", "6", false],
    ["R.K. 6 yrs M", "6 years", false],
    ["R.K. 6Y/M", "6 years", false],
    ["R.K. 6 months M", "6 months", false],
    ["R.K. 62/F", "62 years", false],
  ])("the patient typed as %s is %s, with a note: %s", async (typed, value, noted) => {
    const { user, id } = await start({ patientInitials: "", ageValue: "", ageUnit: "", gender: "" });
    await say(user, id, typed, [], (await getReportChat(user, id)).question!.key);
    const row = await ageRow(user, id);
    expect([row?.value, Boolean(row?.notes.length)]).toEqual([value, noted]);
  });

  it("drops the note about years when the unit turns out to be months", async () => {
    const { user, id } = await start({ patientInitials: "R.K.", ageValue: "", ageUnit: "" });
    await say(user, id, "20", [], (await getReportChat(user, id)).question!.key);
    await db.adrCase.update({ where: { id }, data: { ageUnit: "MONTHS" } });
    const row = await ageRow(user, id);
    expect([row?.value, row?.notes]).toEqual(["20 months", []]);
  });
});
