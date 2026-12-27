import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { toFormValues } from "@/lib/domain/case-form";
import { FILL_TRIES } from "@/lib/domain/report-chat";
import { editView } from "@/server/api/views";
import * as provider from "@/server/ai/provider";
import * as audit from "@/server/audit";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { getCaseDetails } from "@/server/workflow/case-details";
import { contradictionsBeforeApproval, createDraft, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import { approveCase, claimCase, recordChecklistItem, returnCase } from "@/server/workflow/review";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

/**
 * After several failed tries a report can be sent in although an answer or a photo is not in it, so that an urgent one is
 * not held up. What is missing may be that the patient died: it is not approved like that, and nobody is left unaware.
 */
describe.skipIf(!hasTestDb)("what the reporter said and the app could not put into the report, before approval", () => {
  let reporter: CurrentUser, reviewer: CurrentUser;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    [reporter, reviewer] = await Promise.all(["pharmacist", "hod"].map((name) => userFor(`${name}@demo.test`)));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  function failFilling() {
    const write = audit.writeAudit;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    return vi.spyOn(audit, "writeAudit").mockImplementation(async (entry, client) => {
      if (entry.action === "CHAT_DETAILS_AUTOFILLED") throw new Error("connection lost");
      return write(entry, client);
    });
  }
  async function say(id: string, content: string, updates: object[]) {
    const spy = vi.spyOn(provider, "generateWithFallback").mockResolvedValue({
      output: {
        updates: updates.map((u) => ({ entity: "case", entityName: "", approximate: false, uncertain: false, ...u })),
        roles: [],
      },
      provider: "fixture",
      model: "test",
      meta: {},
      attempts: [],
    } as never);
    const view = await getReportChat(reporter, id);
    await sendReportChatMessage(reporter, id, {
      requestId: randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      content,
      questionKey: null,
    });
    spy.mockRestore();
  }
  const lockOf = async (id: string) => (await db.adrCase.findUniqueOrThrow({ where: { id } })).lockVersion;

  const submit = async (id: string) => submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
  const verify = async (id: string) => {
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  };
  const words = "The patient died on 22/10/2026";
  /** A report sent in after every try to add this answer has failed. */
  async function sentWithoutIt() {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form());
    const failing = failFilling();
    await say(id, words, [{ field: "outcome", value: "FATAL", sourceText: words }]);
    for (let i = 0; i < FILL_TRIES + 1; i++) await getReportChat(reporter, id);
    failing.mockRestore();
    expect((await loadCase(reporter, id)).c.outcome).toBe("RECOVERING");
    await submit(id);
    await claimCase(reviewer, id);
    await verify(id);
    return id;
  }

  it("is not approved, and the reviewer and the record of the submission say why", async () => {
    const id = await sentWithoutIt();
    expect((await getCaseDetails(reviewer, id)).contradictions.join(" ")).toMatch(/could not be added.*Return/);
    await expect(approveCase(reviewer, id, 1)).rejects.toThrow(/could not be added.*Return/);
    const sent = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action: "CASE_SUBMITTED" } });
    expect((sent.details as { warnings: string[] }).warnings.join(" ")).toMatch(/could not be added/);
  }, 60_000);

  it("is added when the reporter opens the returned report", async () => {
    const id = await sentWithoutIt();
    await returnCase(reviewer, id, "Please open the report again", 1);
    const page = await editView(reporter, id);
    expect(page).toMatchObject({ editable: true, values: { outcome: "FATAL" } });
    const { c } = await loadCase(reporter, id);
    // Only what the answer itself brings up: a death beside "Not serious", for the reporter to correct.
    const open = await contradictionsBeforeApproval(db, c, toFormValues(c));
    expect(open.join(" ")).toMatch(/patient died.*Not serious/);
    expect(open.join(" ")).not.toMatch(/could not be added/);
  }, 60_000);

  it("holds back no report whose answers are all in it", async () => {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, form());
    await say(id, "She weighs 52 kg", [{ field: "weightKg", value: "52", sourceText: "She weighs 52 kg" }]);
    await submit(id);
    await claimCase(reviewer, id);
    await verify(id);
    await expect(approveCase(reviewer, id, 1)).resolves.toHaveProperty("versionNo", 2);
  }, 60_000);
});
