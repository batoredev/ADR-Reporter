// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import { toFormValues, type CaseFormValues } from "@/lib/domain/case-form";
import { nowAsLocalInput } from "@/lib/format";
import * as audit from "@/server/audit";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { createDraft, escalateCase, loadCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { uploadChatBatch } from "@/server/workflow/chat-documents";
import { acknowledgeEscalation, closeEscalation, recordUrgentNotification } from "@/server/workflow/escalations";
import { uploadDocument } from "@/server/workflow/extraction";
import { getReportChat, sendReportChatMessage } from "@/server/workflow/report-chat";
import {
  addComment,
  approveCase,
  claimCase,
  closeIssue,
  recordChecklistItem,
  releaseCase,
  resumeReview,
  returnCase,
} from "@/server/workflow/review";
import { recordAcknowledgement, recordSubmission } from "@/server/workflow/submissions";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

const hoursAgo = (h: number) => nowAsLocalInput(new Date(Date.now() - h * 3600_000));
const lockOf = async (id: string) =>
  (await db.adrCase.findUniqueOrThrow({ where: { id }, select: { lockVersion: true } })).lockVersion;
const valuesOf = async (user: CurrentUser, id: string) => toFormValues((await loadCase(user, id)).c);

/**
 * On a poor connection an action can be done while its reply never arrives. The person sees an error and presses the
 * button again: the action is there once, and the second press says that it is done instead of refusing it.
 */
describe.skipIf(!hasTestDb)("an action whose reply was lost (PK-06)", () => {
  let reporter: CurrentUser, reviewer: CurrentUser, coordinator: CurrentUser, other: CurrentUser;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    [reporter, reviewer, coordinator, other] = await Promise.all(
      ["pharmacist", "hod", "amc.coordinator", "chief.pharmacist"].map((name) => userFor(`${name}@demo.test`)),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
  afterAll(() => db.$disconnect());

  async function draft(values: CaseFormValues = form()) {
    const { id } = await createDraft(reporter);
    await saveDraft(reporter, id, 0, values);
    return id;
  }
  async function submitted(values?: CaseFormValues) {
    const id = await draft(values);
    await submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
    return id;
  }
  async function underReview(values?: CaseFormValues) {
    const id = await submitted(values);
    await claimCase(reviewer, id);
    return id;
  }
  const check = async (id: string) => {
    for (const item of Object.values(ChecklistItemKey))
      await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
  };
  const audits = (caseId: string, action: string) => db.auditLog.count({ where: { caseId, action } });

  describe("saving the form", () => {
    /** The form as it stands after a save that was done and never confirmed. */
    async function lostSave(save = { id: randomUUID(), attempt: 1 }) {
      const { id } = await createDraft(reporter);
      const typed = { ...form(), patientInitials: "L.R." };
      await saveDraft(reporter, id, 0, typed, save);
      return { id, typed, save, next: { ...save, attempt: save.attempt + 1 } };
    }

    it("takes the next save, with everything typed since", async () => {
      const { id, typed, next } = await lostSave();
      const more = {
        ...typed,
        weightKg: "61",
        suspectedMedicines: [{ ...typed.suspectedMedicines[0], batchLot: "LR-1" }],
      };
      const result = await saveDraft(reporter, id, 0, more, next);
      const now = await valuesOf(reporter, id);
      expect(now).toMatchObject({ patientInitials: "L.R.", weightKg: "61" });
      expect(now.suspectedMedicines.map((m) => [m.name, m.batchLot, m.id])).toEqual([
        [typed.suspectedMedicines[0].name, "LR-1", result.rowIds.suspected[0]],
      ]);
      expect(result.lockVersion).toBe(await lockOf(id));
      // And the one after that goes on as usual.
      await saveDraft(reporter, id, result.lockVersion, { ...now, weightKg: "62" }, { id: randomUUID(), attempt: 1 });
      expect((await valuesOf(reporter, id)).weightKg).toBe("62");
    });

    it("takes the next save after several lost ones, also when one of them changed nothing", async () => {
      const { id, typed, save } = await lostSave();
      await saveDraft(reporter, id, 0, typed, { ...save, attempt: 2 });
      await saveDraft(reporter, id, 0, { ...typed, weightKg: "61" }, { ...save, attempt: 4 });
      expect((await valuesOf(reporter, id)).weightKg).toBe("61");
    });

    it("takes the next save after a lost one that changed nothing", async () => {
      const id = await draft();
      const [lockVersion, typed] = [await lockOf(id), await valuesOf(reporter, id)];
      const save = { id: randomUUID(), attempt: 1 };
      await saveDraft(reporter, id, lockVersion, typed, save);
      await saveDraft(reporter, id, lockVersion, { ...typed, weightKg: "61" }, { ...save, attempt: 2 });
      expect((await valuesOf(reporter, id)).weightKg).toBe("61");
    });

    it("does not let an earlier try that arrives late undo a later one", async () => {
      const { id, typed, save } = await lostSave({ id: randomUUID(), attempt: 2 });
      await expect(
        saveDraft(reporter, id, 0, { ...typed, patientInitials: "OLD" }, { ...save, attempt: 1 }),
      ).rejects.toThrow(/another window/);
      expect((await valuesOf(reporter, id)).patientInitials).toBe("L.R.");
    });

    it("still refuses to overwrite what another window saved since", async () => {
      const { id, typed, next } = await lostSave();
      await saveDraft(reporter, id, 1, { ...typed, weightKg: "70" }, { id: randomUUID(), attempt: 1 });
      await expect(saveDraft(reporter, id, 0, { ...typed, weightKg: "61" }, next)).rejects.toThrow(/another window/);
      expect((await valuesOf(reporter, id)).weightKg).toBe("70");
    });

    it("still refuses to overwrite what a chat answer changed since", async () => {
      const { id, typed, next } = await lostSave();
      await uploadNothing(id);
      const view = await getReportChat(reporter, id);
      await sendReportChatMessage(reporter, id, {
        requestId: randomUUID(),
        revision: view.revision,
        lockVersion: view.lockVersion,
        content: "The patient weighs 58 kg",
        questionKey: null,
      });
      const now = await valuesOf(reporter, id);
      expect(await lockOf(id)).toBeGreaterThan(1);
      await expect(saveDraft(reporter, id, 0, typed, next)).rejects.toThrow(/another window/);
      expect(await valuesOf(reporter, id)).toEqual(now);
    });

    it("refuses a save that names another person's lost save, or none at all", async () => {
      const { id, typed } = await lostSave();
      const theirs = { id: randomUUID(), attempt: 1 };
      await audit.writeAudit({
        institutionId: other.institutionId,
        actorId: other.id,
        caseId: id,
        action: "CASE_EDITED",
        details: { changed: [], save: { ...theirs, lockVersion: 1 } },
      });
      await expect(saveDraft(reporter, id, 0, typed, { ...theirs, attempt: 2 })).rejects.toThrow(/another window/);
      const own = await lostSave();
      await expect(saveDraft(reporter, own.id, 0, own.typed)).rejects.toThrow(/another window/);
      await expect(saveDraft(reporter, own.id, 0, own.typed, { id: randomUUID(), attempt: 9 })).rejects.toThrow(
        /another window/,
      );
    });
    /** The chat has to exist before it can be answered. */
    const uploadNothing = (id: string) =>
      db.reportChat.upsert({ where: { caseId: id }, create: { caseId: id }, update: {} });
  });

  it("starts one report", async () => {
    const requestId = randomUUID();
    const first = await createDraft(reporter, requestId);
    const number = async () =>
      (await db.institution.findUniqueOrThrow({ where: { id: reporter.institutionId } })).nextCaseNumber;
    const before = await number();
    expect(await createDraft(reporter, requestId)).toEqual(first);
    expect(await number()).toBe(before);
    expect(await audits(first.id, "CASE_CREATED")).toBe(1);
    // The identifier opens nobody else's report.
    const colleague = await userFor("physician@demo.test");
    await expect(createDraft(colleague, requestId)).rejects.toThrow(/Start the report again/);
    expect((await createDraft(reporter, randomUUID())).id).not.toBe(first.id);
    await expect(createDraft(reporter, "not an identifier")).rejects.toThrow();
  });

  it("starts one report when several tries arrive together", async () => {
    const requestId = randomUUID();
    const started = await Promise.all([1, 2, 3, 4].map(() => createDraft(reporter, requestId)));
    expect(new Set(started.map((s) => s.id))).toEqual(new Set([requestId]));
    expect(await audits(requestId, "CASE_CREATED")).toBe(1);
  });

  describe("a photo added in the form", () => {
    let shade = 0;
    const photo = async (name = "rx.png", red = ++shade) =>
      new File(
        [
          new Uint8Array(
            await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: red, g: 90, b: 40 } } })
              .png()
              .toBuffer(),
          ),
        ],
        name,
        { type: "image/png" },
      );
    const documents = (caseId: string) => db.uploadedDocument.count({ where: { caseId } });

    it("is stored once", async () => {
      const [id, file] = [await draft(), await photo()];
      const first = await uploadDocument(reporter, id, file);
      expect(await uploadDocument(reporter, id, file)).toEqual(first);
      expect([await documents(id), await audits(id, "DOCUMENT_UPLOADED")]).toEqual([1, 1]);
    });
    it("is stored once when both tries arrive together", async () => {
      const [id, file] = [await draft(), await photo()];
      const both = await Promise.all([1, 2].map(() => uploadDocument(reporter, id, file)));
      expect(both[0]).toEqual(both[1]);
      expect(await documents(id)).toBe(1);
    });
    it("is stored for each report it is added to, and beside a different photo", async () => {
      const [a, b, file] = [await draft(), await draft(), await photo()];
      const one = await uploadDocument(reporter, a, file);
      expect((await uploadDocument(reporter, b, file)).id).not.toBe(one.id);
      await uploadDocument(reporter, a, await photo());
      expect([await documents(a), await documents(b)]).toEqual([2, 1]);
    });
    it("is the photo the conversation already has", async () => {
      const [id, file] = [await draft(), await photo()];
      await uploadChatBatch(reporter, id, randomUUID(), [file]);
      await uploadDocument(reporter, id, file);
      expect(await documents(id)).toBe(1);
    });
  });

  it("submits a report once, and says so again also after a reviewer took it up", async () => {
    const id = await draft();
    const input = { lockVersion: await lockOf(id), declaration: true };
    const first = await submitCase(reporter, id, input);
    expect(await submitCase(reporter, id, input)).toEqual(first);
    await claimCase(reviewer, id);
    expect(await submitCase(reporter, id, input)).toEqual(first);
    await expect(submitCase(reviewer, id, input)).rejects.toThrow();
    expect(await db.caseVersion.count({ where: { caseId: id } })).toBe(1);
    expect(await audits(id, "CASE_SUBMITTED")).toBe(1);
    // A page opened on other contents did not submit what the report holds now.
    await expect(submitCase(reporter, id, { ...input, lockVersion: input.lockVersion - 1 })).rejects.toThrow();
    // Returned for correction: the old press does not send it again.
    await returnCase(reviewer, id, "Add the batch number");
    await expect(submitCase(reporter, id, input)).rejects.toThrow(/changed/);
  });

  it("names the version that was submitted, also after the report was approved", async () => {
    const id = await draft();
    const input = { lockVersion: await lockOf(id), declaration: true };
    const first = await submitCase(reporter, id, input);
    await claimCase(reviewer, id);
    await check(id);
    expect((await approveCase(reviewer, id, 1)).versionNo).toBe(2);
    expect(await submitCase(reporter, id, input)).toEqual(first);
  });

  it("takes a report up, gives it back and resumes it once", async () => {
    const id = await submitted();
    await claimCase(reviewer, id);
    await claimCase(reviewer, id);
    await expect(claimCase(other, id)).rejects.toThrow(/Already taken up/);
    await releaseCase(reviewer, id, "On leave");
    await releaseCase(reviewer, id, "On leave");
    await expect(releaseCase(other, id, "On leave")).rejects.toThrow();
    const steps = await db.caseAssignment.findMany({ where: { caseId: id }, orderBy: { createdAt: "asc" } });
    expect(steps.map((s) => s.action)).toEqual(["CLAIMED", "RELEASED"]);
    await claimCase(reviewer, id);
    await returnCase(reviewer, id, "Add the batch number");
    await submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
    await resumeReview(reviewer, id);
    await resumeReview(reviewer, id);
    expect(await audits(id, "CASE_REVIEW_RESUMED")).toBe(1);
    await expect(resumeReview(other, id)).rejects.toThrow();
  });

  it("returns a report once", async () => {
    const id = await underReview();
    await returnCase(reviewer, id, "Add the batch number", 1);
    await returnCase(reviewer, id, "Add the batch number", 1);
    expect(await db.reviewDecision.count({ where: { caseId: id } })).toBe(1);
    // Another reason was never sent to the reporter, so it is not called done.
    await expect(returnCase(reviewer, id, "Add the age", 1)).rejects.toThrow();
    await expect(returnCase(other, id, "Add the batch number", 1)).rejects.toThrow();
  });

  it("approves a report once", async () => {
    const id = await underReview();
    await check(id);
    const first = await approveCase(reviewer, id, 1);
    expect(await approveCase(reviewer, id, 1)).toEqual(first);
    expect(await db.caseVersion.count({ where: { caseId: id, reason: "APPROVED" } })).toBe(1);
    expect(await db.reviewDecision.count({ where: { caseId: id } })).toBe(1);
    await expect(approveCase(reviewer, id, 2)).rejects.toThrow();
    await expect(approveCase(other, id, 1)).rejects.toThrow();
  });

  it("keeps a comment and an issue once, and closes the issue once", async () => {
    const id = await underReview();
    const comments = () =>
      db.reviewComment.findMany({
        where: { caseId: id },
        orderBy: { createdAt: "asc" },
        select: { id: true, body: true },
      });
    const issue = { kind: "ISSUE" as const, body: "The batch number is missing" };
    await addComment(reviewer, id, issue);
    await addComment(reviewer, id, issue);
    expect(await comments()).toHaveLength(1);
    const [{ id: issueId }] = await comments();
    const done = { status: "RESOLVED" as const, note: "Seen on the strip" };
    await closeIssue(reviewer, id, issueId, done);
    await closeIssue(reviewer, id, issueId, done);
    await expect(closeIssue(reviewer, id, issueId, { ...done, note: "Something else" })).rejects.toThrow(/not open/);
    await expect(closeIssue(reviewer, id, issueId, { ...done, status: "ACKNOWLEDGED_UNAVAILABLE" })).rejects.toThrow(
      /not open/,
    );
    // Raised again after it was closed: that is a new issue.
    await addComment(reviewer, id, issue);
    expect(await comments()).toHaveLength(2);
    // The same words after somebody answered are a new comment.
    const note = { kind: "NOTE" as const, body: "Please check again" };
    await addComment(reviewer, id, note);
    await addComment(reviewer, id, note);
    await addComment(reporter, id, { kind: "NOTE", body: "Done" });
    await addComment(reviewer, id, note);
    expect((await comments()).slice(2).map((c) => c.body)).toEqual([note.body, "Done", note.body]);
    // So are the same words an hour later: a reminder.
    await db.$executeRaw`UPDATE "ReviewComment" SET "createdAt" = "createdAt" - interval '1 hour' WHERE "caseId" = ${id}`;
    await addComment(reviewer, id, note);
    expect(await comments()).toHaveLength(6);
  });

  it("raises, acknowledges, reports and closes an urgent alert once", async () => {
    const id = await draft(form({ seriousAnswer: "YES", seriousnessCriteria: ["LIFE_THREATENING"] }));
    const alert = await escalateCase(reporter, id, "Fictional urgent note");
    expect(await escalateCase(reporter, id, "Fictional urgent note")).toEqual(alert);
    await expect(escalateCase(reporter, id, "Something new happened")).rejects.toThrow(/already has an open/);
    await expect(escalateCase(reviewer, id, "Fictional urgent note")).rejects.toThrow();
    await acknowledgeEscalation(reviewer, alert.id);
    await acknowledgeEscalation(reviewer, alert.id);
    await expect(acknowledgeEscalation(other, alert.id)).rejects.toThrow(/Already acknowledged/);
    const sent = { method: "AMC_EMAIL", destination: "Fictional AMC", submittedAt: hoursAgo(1) };
    await recordUrgentNotification(coordinator, alert.id, sent);
    await recordUrgentNotification(coordinator, alert.id, sent);
    const told = () => db.externalSubmission.count({ where: { caseId: id, kind: "URGENT_NOTIFICATION" } });
    expect([await told(), await audits(id, "EXTERNAL_SUBMISSION_RECORDED")]).toEqual([1, 1]);
    await recordUrgentNotification(coordinator, alert.id, { ...sent, destination: "Fictional PvPI helpline" });
    expect(await told()).toBe(2);
    await closeEscalation(reviewer, alert.id, "Told the AMC");
    await closeEscalation(reviewer, alert.id, "Told the AMC");
    await expect(closeEscalation(other, alert.id, "Told the AMC")).rejects.toThrow(/Already closed/);
    await expect(closeEscalation(reviewer, alert.id, "Told nobody")).rejects.toThrow(/Already closed/);
    expect(await audits(id, "ESCALATION_CLOSED")).toBe(1);
  });

  it("keeps an urgent notification only together with its audit entry", async () => {
    const id = await draft(form({ seriousAnswer: "YES", seriousnessCriteria: ["LIFE_THREATENING"] }));
    const alert = await escalateCase(reporter, id, "Fictional urgent note");
    vi.spyOn(audit, "writeAudit").mockRejectedValueOnce(new Error("connection lost"));
    const sent = { method: "AMC_EMAIL", destination: "Fictional AMC", submittedAt: hoursAgo(1) };
    await expect(recordUrgentNotification(coordinator, alert.id, sent)).rejects.toThrow("connection lost");
    expect(await db.externalSubmission.count({ where: { caseId: id } })).toBe(0);
  });

  it("records once that a report was sent and that its receipt was confirmed", async () => {
    const id = await underReview();
    await check(id);
    await approveCase(reviewer, id);
    await db.adrCase.update({ where: { id }, data: { approvedAt: new Date(Date.now() - 6 * 3600_000) } });
    const sent = { method: "AMC_EMAIL", destination: "Fictional AMC", submittedAt: hoursAgo(3) };
    await recordSubmission(coordinator, id, sent);
    await recordSubmission(coordinator, id, sent);
    const kept = await db.externalSubmission.findMany({ where: { caseId: id } });
    expect(kept).toHaveLength(1);
    await expect(recordSubmission(coordinator, id, { ...sent, destination: "Another AMC" })).rejects.toThrow();
    const receipt = { acknowledgedAt: hoursAgo(1), reference: "ACK-1" };
    await recordAcknowledgement(coordinator, kept[0].id, receipt);
    await recordAcknowledgement(coordinator, kept[0].id, receipt);
    // Still answered as done when the receipt came in between.
    await recordSubmission(coordinator, id, sent);
    expect(await audits(id, "EXTERNAL_ACKNOWLEDGEMENT_RECORDED")).toBe(1);
    const secondCoordinator = await userFor("pv.officer@demo.test");
    for (const [who, what] of [
      [coordinator, { ...receipt, reference: "ACK-2" }],
      [coordinator, { ...receipt, notes: "By telephone" }],
      [coordinator, { ...receipt, acknowledgedAt: hoursAgo(2) }],
      [secondCoordinator, receipt],
    ] as const)
      await expect(recordAcknowledgement(who, kept[0].id, what)).rejects.toThrow(/already recorded/);
    await expect(recordSubmission(secondCoordinator, id, sent)).rejects.toThrow();
  });
});
