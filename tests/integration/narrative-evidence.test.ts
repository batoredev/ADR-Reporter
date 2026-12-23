import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toFormValues } from "@/lib/domain/case-form";
import { db } from "@/server/db";
import { draftNarrative, discardNarrative, recordNarrativeUse } from "@/server/workflow/ai-assist";
import { createDraft, loadCase, saveDraft } from "@/server/workflow/cases";
import { getReportChat, sendReportChatMessage, writeDescription } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

async function start(reactionDescription = "") {
  const user = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(user);
  await saveDraft(user, id, 0, form({ reactionDescription }));
  return { user, id };
}

describe.skipIf(!hasTestDb)("description evidence and concurrent saves", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());
  it.each(["legacy", "long"])("warns when an automatic update cannot safely replace a %s description", async (kind) => {
    const sample = await start();
    const draft = await writeDescription(sample.user, sample.id);
    const size = draft.values.reactionDescription.length;
    const { user, id } = kind === "legacy" ? sample : await start("X".repeat(3998 - size));
    const view = await writeDescription(user, id);
    if (kind === "legacy") {
      // Simulate a saved note whose latest audit lacks the original text.
      await db.auditLog.create({
        data: {
          caseId: id,
          institutionId: user.institutionId,
          actorId: user.id,
          action: "DESCRIPTION_WRITTEN",
          details: { reason: "legacy" },
        },
      });
    }
    await sendReportChatMessage(user, id, {
      requestId: crypto.randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      questionKey: view.question!.key,
      content: "DOSE_REDUCED",
    });
    const updated = await getReportChat(user, id);
    expect(updated.values.reactionDescription).toBe(view.values.reactionDescription);
    expect(updated.messages.filter((m) => m.content.includes("Item 7 was left unchanged"))).toHaveLength(1);
  });
  it("preserves the reporter introduction through concurrent writes, refresh and reload", async () => {
    const intro = "No fever before the rash.";
    const { user, id } = await start(intro);
    await Promise.all(Array.from({ length: 4 }, () => writeDescription(user, id)));
    const view = await writeDescription(user, id);
    expect(view.question?.field).toBe("actionTaken");
    expect(await db.auditLog.count({ where: { caseId: id, action: "DESCRIPTION_WRITTEN" } })).toBe(1);
    await sendReportChatMessage(user, id, {
      requestId: crypto.randomUUID(),
      revision: view.revision,
      lockVersion: view.lockVersion,
      questionKey: view.question!.key,
      content: "DOSE_REDUCED",
    });
    const { c } = await loadCase(user, id);
    expect(c.reactionDescription?.split(intro)).toHaveLength(2);
    expect(c.reactionDescription?.startsWith(intro)).toBe(true);
    expect(c.reactionDescription).toMatch(/dose of Amoxicillin was reduced/i);
    const event = await db.auditLog.findFirstOrThrow({
      where: { caseId: id, action: "DESCRIPTION_WRITTEN" },
      orderBy: { createdAt: "desc" },
    });
    expect(event.details).toMatchObject({
      text: c.reactionDescription,
      prefixLength: intro.length,
      report: expect.stringContaining("Amoxicillin"),
    });
  }, 30000);
  it("refuses a combined description beyond 4000 characters without losing the original", async () => {
    const original = "X".repeat(3999);
    const { user, id } = await start(original);
    await expect(writeDescription(user, id)).rejects.toThrow(/4000/);
    expect((await loadCase(user, id)).c.reactionDescription).toBe(original);
    expect(await db.auditLog.count({ where: { caseId: id, action: "DESCRIPTION_WRITTEN" } })).toBe(0);
  });
  it("will not apply an older suggestion even if a tab supplies the latest lock version", async () => {
    const { user, id } = await start();
    const draft = await draftNarrative(user, id, { notes: "No fever", useReport: true });
    const { c } = await loadCase(user, id);
    const saved = await saveDraft(user, id, c.lockVersion, { ...toFormValues(c), reactionTerms: "Other symptom" });
    await expect(
      recordNarrativeUse(user, id, {
        draftId: draft.draftId,
        lockVersion: saved.lockVersion,
        text: "Fever.",
        mode: "replace",
        verified: true,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await loadCase(user, id)).c.reactionDescription).toBeFalsy();
  });
  it("records exactly one final decision when discard and use race", async () => {
    const { user, id } = await start();
    const draft = await draftNarrative(user, id, { notes: "No fever", useReport: false });
    const result = await Promise.allSettled([
      recordNarrativeUse(user, id, {
        draftId: draft.draftId,
        lockVersion: draft.lockVersion,
        text: "No fever.",
        mode: "replace",
        verified: true,
      }),
      discardNarrative(user, id, draft.draftId),
    ]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(result.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
    expect(
      await db.auditLog.count({
        where: { caseId: id, action: { in: ["AI_NARRATIVE_USED", "AI_NARRATIVE_DISCARDED"] } },
      }),
    ).toBe(1);
  });
});
