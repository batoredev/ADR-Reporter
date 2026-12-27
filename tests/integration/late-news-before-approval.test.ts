import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { toFormValues } from "@/lib/domain/case-form";
import * as provider from "@/server/ai/provider";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { approveCase, claimCase, recordChecklistItem } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

/**
 * News about life and death that the reporter types while the chat asks about something else, and that the reader makes
 * nothing of. It has to open "Did the patient die?", and the report is not approved before that is answered.
 */

/** A death, in words that people really use, beside a report that says "recovering". */
const DEATHS = [
  "I lost him at 3 am after we tried CPR.",
  "The family lost her that same night.",
  "She has passed over to the other side.",
  "We handed her remains over to the family.",
  "The body of the patient was sent for embalming.",
  "We lost the little girl during the night.",
  "Her life was lost on the way to hospital.",
  "Sadly the ADR cost him his life.",
  "He was killed by the reaction.",
  "The reaction proved lethal to this patient.",
  "Patient no more after injection.",
  "Pt no more as per notes from the ward.",
  "The doctor pronounced him at 03:15 and released his body to us.",
  "The patient has passsed away.",
  "She passted away after the injection.",
  "He diied two days later.",
  "The patient is decesed.",
  "The patient didnt surive.",
  "The patient did'nt survive in ICU.",
  "Outcome not related to the drug. The patient did die, however.",
];
/** What takes a recorded death back. */
const CORRECTIONS = [
  "No, I meant his father, not the patient.",
  "He is alive.",
  "The patient is alive. I was talking about his brother.",
  "That was incorrect. She has recovered.",
  "She did not die. It was her mother.",
  "The patient did not die.",
  "Correction: the patient did not die, he was discharged alive.",
  "I entered the wrong outcome. She is alive.",
  "Please remove the death. It was another patient.",
  "He is alive and well.",
  "It was the medication that expired. The patient did not die.",
  "I made a mistake, the patient is not dead.",
];
/** Answers to the question about the medicine: they say nothing about a death, and hold nothing up. */
const PLAIN = ["The tablet was stopped.", "Dose not changed.", "We do not know.", "The rash is still there."];

describe.skipIf(!hasTestDb)("late news about life and death, before approval", () => {
  let reporter: CurrentUser, reviewer: CurrentUser;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    [reporter, reviewer] = await Promise.all(["pharmacist", "hod"].map((name) => userFor(`${name}@demo.test`)));
    vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: { updates: [], roles: [] },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  async function say(id: string, content: string) {
    const view = await getReportChat(reporter, id);
    await sendReportChatMessage(reporter, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: view.question?.key ?? null,
    });
    return getReportChat(reporter, id);
  }
  async function draft(values: Parameters<typeof form>[0] = {}) {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form(values));
    return id;
  }
  const valuesOf = async (id: string) => toFormValues((await loadCase(reporter, id)).c);
  async function toTheReviewer(id: string) {
    const { lockVersion } = await db.adrCase.findUniqueOrThrow({ where: { id } });
    await submitCase(reporter, id, { lockVersion, declaration: true });
    await claimCase(reviewer, id);
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  }

  it.each(DEATHS)("a report that says recovering is not approved after: %s", async (words) => {
    const id = await draft();
    const asked = (await getReportChat(reporter, id)).question;
    expect(asked?.field).not.toBe("outcome");
    const view = await say(id, words);
    expect(view.question).toMatchObject({ field: "died" });
    expect(await valuesOf(id)).toMatchObject({ outcome: "RECOVERING", seriousnessCriteria: [] });
    await toTheReviewer(id);
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/the reporter can say which is right/);
  });

  it.each(CORRECTIONS)("a recorded death is asked about again, and not approved, after: %s", async (words) => {
    const id = await draft({ outcome: "", seriousAnswer: "" });
    await say(id, "The patient died on 14/12/2026");
    expect(await valuesOf(id)).toMatchObject({ outcome: "FATAL", deathDate: { value: "2026-12-14" } });
    const view = await say(id, words);
    expect(view.question).toMatchObject({ field: "died" });
    await toTheReviewer(id);
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/Return/);
  });

  it("takes the outcome, the date and the reason back together, and leaves the other reasons", async () => {
    const id = await draft({ outcome: "", seriousAnswer: "YES", seriousnessCriteria: ["HOSPITALISATION"] });
    await say(id, "The patient died on 14/12/2026");
    expect((await valuesOf(id)).seriousnessCriteria).toEqual(expect.arrayContaining(["DEATH", "HOSPITALISATION"]));
    await say(id, "The patient is alive. I was talking about his brother.");
    await say(id, "NO");
    const now = await valuesOf(id);
    expect(now.outcome).not.toBe("FATAL");
    expect(now.deathDate.value).toBe("");
    expect(now.seriousnessCriteria).toEqual(["HOSPITALISATION"]);
  });

  it.each(PLAIN)("a report without such news is approved after: %s", async (words) => {
    const id = await draft();
    const view = await say(id, words);
    expect(view.question?.field).not.toBe("died");
    await toTheReviewer(id);
    await expect(approveCase(reviewer, id, 1)).resolves.toHaveProperty("versionNo", 2);
  });
});
