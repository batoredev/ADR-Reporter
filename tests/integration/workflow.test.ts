// Review, escalation and submission rules against the test database (TEST_DATABASE_URL).
// Each test creates its own fictional cases and leaves the seeded ones alone.
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { ChecklistItemKey } from "@/generated/prisma/enums";
import type { CaseFormValues } from "@/lib/domain/case-form";
import { nowAsLocalInput } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { readStoredFile } from "@/server/storage";
import { createDraft, escalateCase, saveDraft, submitCase } from "@/server/workflow/cases";
import { WorkflowError } from "@/server/workflow/errors";
import { getReviewQueue, parseQueueFilter } from "@/server/workflow/queue";
import { casePdf } from "@/server/api/files";
import { routes } from "@/server/api/routes";
import {
  acknowledgeEscalation,
  closeEscalation,
  listEscalations,
  recordUrgentNotification,
} from "@/server/workflow/escalations";
import {
  addComment,
  approvalBlockers,
  approveCase,
  claimCase,
  closeIssue,
  reassignCase,
  recordChecklistItem,
  releaseCase,
  resumeReview,
  returnCase,
} from "@/server/workflow/review";
import { recordAcknowledgement, recordSubmission } from "@/server/workflow/submissions";
import { date, form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

const users = async () => ({
  pharmacist: await userFor("pharmacist@demo.test"),
  physician: await userFor("physician@demo.test"),
  hod: await userFor("hod@demo.test"),
  chief: await userFor("chief.pharmacist@demo.test"),
  amc: await userFor("amc.coordinator@demo.test"),
  pharmacologist: await userFor("pharmacologist@demo.test"),
  senior: await userFor("senior.pharmacist@demo.test"),
  consultant: await userFor("consultant@demo.test"),
});

const lockOf = async (id: string) =>
  (await db.adrCase.findUniqueOrThrow({ where: { id }, select: { lockVersion: true } })).lockVersion;

async function save(user: CurrentUser, id: string, values: CaseFormValues) {
  return saveDraft(user, id, await lockOf(id), values);
}

async function submittedCase(reporter: CurrentUser, values = form()) {
  const { id } = await createDraft(reporter);
  await save(reporter, id, values);
  await submitCase(reporter, id, { lockVersion: await lockOf(id), declaration: true });
  return id;
}

async function verifyChecklist(reviewer: CurrentUser, id: string) {
  for (const item of Object.values(ChecklistItemKey))
    await recordChecklistItem(reviewer, id, { item, outcome: "VERIFIED" });
}

async function approvedCase(reporter: CurrentUser, reviewer: CurrentUser) {
  const id = await submittedCase(reporter);
  await claimCase(reviewer, id);
  await verifyChecklist(reviewer, id);
  await approveCase(reviewer, id);
  return id;
}

const statusOf = async (id: string) =>
  db.adrCase.findUniqueOrThrow({ where: { id }, select: { status: true, assigneeId: true, currentVersion: true } });

const hoursAgo = (h: number) => nowAsLocalInput(new Date(Date.now() - h * 3600_000));

describe.skipIf(!hasTestDb)("review workflow (test database)", () => {
  afterAll(() => db.$disconnect());

  it("paginates tied timestamps and missing timestamps across more than 200 cases", async () => {
    const { hod, pharmacist } = await users();
    const prefix = "QA-" + crypto.randomUUID();
    const data = Array.from({ length: 206 }, (_, i) => ({
      id: crypto.randomUUID(),
      caseNumber: prefix + "-" + i,
      reporterId: pharmacist.id,
      institutionId: pharmacist.institutionId,
      isPotentiallySerious: i % 2 === 0,
      lastSubmittedAt: i % 3 === 0 ? null : new Date("2026-01-01"),
      status: "RETURNED" as const,
    }));
    await db.adrCase.createMany({ data });
    try {
      const seen: string[] = [];
      let after: string | null = null;
      for (let i = 0; i < 6; i++) {
        const page = await getReviewQueue(hod, "returned", { after, q: prefix });
        expect(page.counts.returned).toBe(206);
        seen.push(...page.cases.map((c) => c.id));
        after = page.nextAfter;
        if (!after) break;
      }
      expect(after).toBeNull();
      expect(seen).toHaveLength(206);
      expect(new Set(seen)).toEqual(new Set(data.map((c) => c.id)));
      expect(new Set(seen.slice(0, 103))).toEqual(new Set(data.filter((c) => c.isPotentiallySerious).map((c) => c.id)));
      const first = await getReviewQueue(hod, "returned", { q: prefix });
      await db.adrCase.update({
        where: { id: first.cases.at(-1)!.id },
        data: { currentVersion: { increment: 1 }, lastSubmittedAt: new Date("2026-10-01") },
      });
      await expect(getReviewQueue(hod, "returned", { after: first.nextAfter, q: prefix })).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await expect(getReviewQueue(hod, "returned", { after: "bad.cursor" })).rejects.toThrow("Invalid queue");
      expect(parseQueueFilter("constructor")).toBe("pending");
    } finally {
      await db.adrCase.deleteMany({ where: { id: { in: data.map((c) => c.id) }, caseNumber: { startsWith: prefix } } });
    }
  }, 30000);

  it("refuses invalid PDF version identifiers before the database query", async () => {
    const { pharmacist } = await users();
    for (const version of ["2147483648", "9".repeat(120), "2e3", "-1", "1.5"])
      await expect(casePdf(pharmacist, "invalid-test-case", version)).rejects.toThrow("Version not found");
  });

  it("requires a positive integer version on every review decision API call", async () => {
    const user = await userFor("hod@demo.test");
    for (const action of ["approve", "return", "checklist"]) {
      const route = routes.find((r) => r.path === `/cases/:id/${action}`)!;
      for (const versionNo of [undefined, null, 0, -1, "1", 1.2, 2147483648, true, {}, []]) {
        const request = new Request("http://localhost/", {
          method: "POST",
          body: JSON.stringify({ versionNo, reason: "Please correct", outcome: "VERIFIED", item: "PATIENT_DATA" }),
        });
        await expect(
          route.handler({ user, request, params: { id: "missing" }, query: new URLSearchParams(), token: "" }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
      }
    }
  });

  it("approves once under concurrent requests, tells each of them so, and records each successful PDF access", async () => {
    const { pharmacist, hod } = await users();
    const id = await submittedCase(pharmacist);
    await claimCase(hod, id);
    await verifyChecklist(hod, id);
    const attempts = await Promise.all(Array.from({ length: 8 }, () => approveCase(hod, id, 1)));
    expect(new Set(attempts.map((a) => a.versionNo))).toEqual(new Set([2]));
    expect(await db.auditLog.count({ where: { caseId: id, action: "CASE_APPROVED" } })).toBe(1);
    expect(await db.caseVersion.count({ where: { caseId: id, reason: "APPROVED" } })).toBe(1);
    const version = await db.caseVersion.findFirstOrThrow({ where: { caseId: id, reason: "APPROVED" } });
    const response = await casePdf(hod, id, String(version.versionNo));
    expect(
      createHash("sha256")
        .update(new Uint8Array(await response.arrayBuffer()))
        .digest("hex"),
    ).toBe(version.pdfSha256);
    const access = await db.auditLog.findMany({ where: { caseId: id, action: "PDF_ACCESSED" } });
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({
      actorId: hod.id,
      details: { versionNo: version.versionNo, sha256: version.pdfSha256 },
    });
  }, 30000);

  it.each([
    ["contradictory fatal outcome", form({ outcome: "FATAL", seriousAnswer: "NO" }), /reconcile seriousness/],
    ["birth after onset", form({ dateOfBirth: date("2026-11-01") }), /date of birth/],
    ["unprintable text", form({ additionalInformation: "未対応" }), /cannot display/],
  ] as const)("keeps a report under review after a failed approval for %s", async (_, values, reason) => {
    const u = await users();
    const id = await submittedCase(u.pharmacist, values);
    await claimCase(u.hod, id);
    await verifyChecklist(u.hod, id);
    await expect(approveCase(u.hod, id)).rejects.toThrow(reason);
    expect(await statusOf(id)).toMatchObject({ status: "UNDER_REVIEW", currentVersion: 1 });
    expect(await db.caseVersion.count({ where: { caseId: id, reason: "APPROVED" } })).toBe(0);
  });

  it("keeps the approved Kannada continuation and its original digest after a later download", async () => {
    const { pharmacist, hod } = await users();
    const text = "ಕನ್ನಡ ಪರೀಕ್ಷೆ 125 mg/5 mL";
    const mixed = await submittedCase(pharmacist, form({ additionalInformation: text }));
    await claimCase(hod, mixed);
    await verifyChecklist(hod, mixed);
    await approveCase(hod, mixed, 1);
    const approved = await db.caseVersion.findFirstOrThrow({ where: { caseId: mixed, reason: "APPROVED" } });
    const get = async () => new Uint8Array(await (await casePdf(hod, mixed, String(approved.versionNo))).arrayBuffer());
    const bytes = await get();
    const first = createHash("sha256").update(bytes).digest("hex");
    expect(first).toBe(approved.pdfSha256);
    expect(
      createHash("sha256")
        .update(await get())
        .digest("hex"),
    ).toBe(first);
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
    try {
      const pdf = await task.promise;
      const { items } = await (await pdf.getPage(3)).getTextContent({ disableNormalization: true });
      expect(
        items
          .flatMap((i) => ("str" in i ? [i.str] : []))
          .join("")
          .replace(/\s/g, ""),
      ).toContain(text.replace(/\s/g, ""));
    } finally {
      await task.destroy();
    }
  }, 30000);

  it("gives a case to exactly one of two reviewers who take it up at the same moment", async () => {
    const u = await users();
    const id = await submittedCase(u.pharmacist);
    const results = await Promise.allSettled([claimCase(u.hod, id), claimCase(u.pharmacologist, id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(loser.reason).toBeInstanceOf(WorkflowError);
    expect(loser.reason.message).toMatch(/Already taken up by/);
    const c = await statusOf(id);
    expect(c.status).toBe("UNDER_REVIEW");
    expect([u.hod.id, u.pharmacologist.id]).toContain(c.assigneeId);
    expect(await db.caseAssignment.count({ where: { caseId: id, action: "CLAIMED" } })).toBe(1);
  });

  it("keeps drafts out of the review queue", async () => {
    const u = await users();
    const { id } = await createDraft(u.pharmacist);
    await expect(claimCase(u.hod, id)).rejects.toThrow(/not found/i);
  });

  it("blocks approval until the checklist is complete and every issue is closed, and returns to the same reviewer", async () => {
    const u = await users();
    const id = await submittedCase(u.pharmacist);
    await claimCase(u.hod, id);
    const medId = (await db.suspectedMedicine.findFirstOrThrow({ where: { caseId: id } })).id;

    await expect(approveCase(u.hod, id)).rejects.toThrow(/checklist/);
    await addComment(u.hod, id, {
      kind: "ISSUE",
      body: "Add the batch number.",
      fieldPath: `suspectedMedicines.${medId}.batchLot`,
    });
    await expect(
      recordChecklistItem(u.pharmacologist, id, { item: "PATIENT_DATA", outcome: "VERIFIED" }),
    ).rejects.toThrow(/assigned reviewer/);
    await expect(
      recordChecklistItem(u.hod, id, { item: "PATIENT_DATA", outcome: "VERIFIED_WITH_EXCEPTION", exceptionReason: "" }),
    ).rejects.toThrow(/Explain the exception/);
    await verifyChecklist(u.hod, id);
    await expect(approveCase(u.hod, id)).rejects.toThrow(/open issue/);

    await returnCase(u.hod, id, "Please add the batch number, or tell us it is unavailable.");
    expect(await statusOf(id)).toMatchObject({ status: "RETURNED", assigneeId: u.hod.id });

    const values = form();
    values.suspectedMedicines[0] = { ...values.suspectedMedicines[0], id: medId, batchLot: "AMX2610B" };
    await save(u.pharmacist, id, values);
    await submitCase(u.pharmacist, id, {
      lockVersion: await lockOf(id),
      declaration: true,
      responseNote: "Batch added.",
    });
    expect(await statusOf(id)).toMatchObject({ status: "RESUBMITTED", assigneeId: u.hod.id, currentVersion: 2 });
    await expect(claimCase(u.pharmacologist, id)).rejects.toThrow(/Already taken up by/);

    await resumeReview(u.hod, id);
    // The corrected version is verified afresh.
    await expect(
      recordChecklistItem(u.hod, id, { item: "PATIENT_DATA", outcome: "VERIFIED" }, 1),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(returnCase(u.hod, id, "Reason from an old tab", 1)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await approvalBlockers(id, 2)).toEqual({ missingChecklist: Object.values(ChecklistItemKey), openIssues: 1 });
    const issue = await db.reviewComment.findFirstOrThrow({ where: { caseId: id, kind: "ISSUE" } });
    await expect(closeIssue(u.hod, id, issue.id, { status: "ACKNOWLEDGED_UNAVAILABLE", note: "" })).rejects.toThrow(
      /reason/,
    );
    await closeIssue(u.hod, id, issue.id, { status: "RESOLVED", note: "Batch number now provided." });
    await verifyChecklist(u.hod, id);
    await expect(approveCase(u.hod, id, 1)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await approveCase(u.hod, id, 2)).toEqual({ versionNo: 3 });

    const final = await db.caseVersion.findUniqueOrThrow({ where: { caseId_versionNo: { caseId: id, versionNo: 3 } } });
    expect(final.reason).toBe("APPROVED");
    const pdf = await readStoredFile(final.pdfStorageKey!);
    expect(Buffer.from(pdf.subarray(0, 4)).toString()).toBe("%PDF");
    expect(createHash("sha256").update(pdf).digest("hex")).toBe(final.pdfSha256);
    await expect(db.caseVersion.update({ where: { id: final.id }, data: { reason: "SUBMITTED" } })).rejects.toThrow();
  });

  it("accepts an issue acknowledged as genuinely unavailable, with a reason", async () => {
    const u = await users();
    const id = await submittedCase(u.pharmacist);
    await claimCase(u.senior, id);
    await addComment(u.senior, id, { kind: "ISSUE", body: "Expiry date missing." });
    const issue = await db.reviewComment.findFirstOrThrow({ where: { caseId: id, kind: "ISSUE" } });
    await closeIssue(u.senior, id, issue.id, {
      status: "ACKNOWLEDGED_UNAVAILABLE",
      note: "Strip discarded; expiry genuinely unavailable.",
    });
    await verifyChecklist(u.senior, id);
    await approveCase(u.senior, id);
    expect((await statusOf(id)).status).toBe("APPROVED");
  });

  it("releases a case to the pool and requires a reason to reassign it", async () => {
    const u = await users();
    const id = await submittedCase(u.pharmacist);
    await claimCase(u.hod, id);
    await releaseCase(u.hod, id, "");
    expect(await statusOf(id)).toMatchObject({ status: "SUBMITTED", assigneeId: null });

    await claimCase(u.pharmacologist, id);
    await expect(reassignCase(u.pharmacologist, id, u.senior.id, "")).rejects.toThrow(/reason/);
    await expect(reassignCase(u.pharmacologist, id, u.pharmacist.id, "Needs a pharmacist")).rejects.toThrow(
      /Choose a reviewer/,
    );
    await reassignCase(u.pharmacologist, id, u.senior.id, "Specialist input needed");
    expect((await statusOf(id)).assigneeId).toBe(u.senior.id);
    await expect(releaseCase(u.consultant, id, "")).rejects.toThrow(/cannot release/);
  });
});

describe.skipIf(!hasTestDb)("external submission tracking (test database)", () => {
  it("lets only coordinators record submissions and acknowledgements", async () => {
    const u = await users();
    const id = await approvedCase(u.pharmacist, u.hod);
    // Approved six hours ago, so the submission and acknowledgement times below come after it.
    await db.adrCase.update({ where: { id }, data: { approvedAt: new Date(Date.now() - 6 * 3600_000) } });
    const input = {
      method: "AMC_EMAIL",
      destination: "AMC, Demo Medical College (fictional)",
      submittedAt: hoursAgo(2),
    };

    await expect(recordSubmission(u.hod, id, input)).rejects.toThrow(/coordinators/);
    await expect(recordSubmission(u.amc, id, { ...input, submittedAt: hoursAgo(-3) })).rejects.toThrow(/future/);
    await expect(recordSubmission(u.amc, id, { ...input, method: "OTHER" })).rejects.toThrow(/Describe the method/);
    await recordSubmission(u.amc, id, input);
    expect((await statusOf(id)).status).toBe("EXTERNALLY_SUBMITTED");

    const submission = await db.externalSubmission.findFirstOrThrow({ where: { caseId: id, kind: "ROUTINE" } });
    await expect(recordAcknowledgement(u.amc, submission.id, { acknowledgedAt: hoursAgo(5) })).rejects.toThrow(
      /earlier than the submission/,
    );
    await expect(
      recordAcknowledgement(u.pharmacologist, submission.id, { acknowledgedAt: hoursAgo(1) }),
    ).rejects.toThrow(/coordinators/);
    await recordAcknowledgement(u.amc, submission.id, { acknowledgedAt: hoursAgo(1), reference: "AMC-ACK-FICT-1" });
    expect((await statusOf(id)).status).toBe("ACKNOWLEDGED");
    await expect(recordAcknowledgement(u.amc, submission.id, { acknowledgedAt: hoursAgo(1) })).rejects.toThrow(
      /already recorded/,
    );
  });
});

describe.skipIf(!hasTestDb)("urgent escalation (test database)", () => {
  it("lets an incomplete, potentially serious draft reach the urgent contacts without approval", async () => {
    const u = await users();
    const { id } = await createDraft(u.physician);
    await save(
      u.physician,
      id,
      form({
        patientInitials: "A.M.",
        suspectedMedicines: [],
        reactionTerms: "Stevens-Johnson syndrome suspected",
        reactionStartDate: date("2026-10", true),
        seriousAnswer: "YES",
        seriousnessCriteria: ["HOSPITALISATION", "OTHER_MEDICALLY_IMPORTANT"],
      }),
    );
    await expect(escalateCase(u.physician, id, "")).rejects.toThrow(/urgency note/);
    const { id: escalationId } = await escalateCase(u.physician, id, "Admitted with blistering; details to follow.");
    await expect(escalateCase(u.physician, id, "Second escalation attempt")).rejects.toThrow(/open escalation/);
    expect((await statusOf(id)).status).toBe("DRAFT");

    await expect(listEscalations(u.consultant)).rejects.toThrow(/urgent contacts/);
    expect((await listEscalations(u.chief)).escalations.some((e) => e.id === escalationId)).toBe(true);

    await acknowledgeEscalation(u.chief, escalationId);
    await expect(acknowledgeEscalation(u.hod, escalationId)).rejects.toThrow(/Already acknowledged/);
    await recordUrgentNotification(u.chief, escalationId, {
      method: "PVPI_HELPLINE",
      destination: "PvPI helpline",
      submittedAt: hoursAgo(0),
    });
    expect(await db.externalSubmission.count({ where: { caseId: id, kind: "URGENT_NOTIFICATION" } })).toBe(1);
    expect((await statusOf(id)).status).toBe("DRAFT");

    await expect(closeEscalation(u.chief, escalationId, "")).rejects.toThrow(/closing note/);
    await closeEscalation(u.chief, escalationId, "AMC informed by phone; report to follow.");
    expect((await db.urgentEscalation.findUniqueOrThrow({ where: { id: escalationId } })).closedAt).not.toBeNull();
  });

  it("refuses to escalate a report that is not potentially serious", async () => {
    const u = await users();
    const { id } = await createDraft(u.pharmacist);
    await save(u.pharmacist, id, form());
    await expect(escalateCase(u.pharmacist, id, "Please look at this soon")).rejects.toThrow(/potentially serious/);
  });
});
