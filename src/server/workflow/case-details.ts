import "server-only";
import { canReview } from "@/lib/domain/access";
import { toFormValues } from "@/lib/domain/case-form";
import { buildCaseSnapshot, type CaseSnapshot } from "@/lib/domain/snapshot";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { contradictionsBeforeApproval, documentsLeftOut, loadCase } from "./cases";
import { notesForReviewer } from "./report-summary";

/** Everything the case page and the reviewer workspace show about one case. */
export async function getCaseDetails(user: CurrentUser, caseId: string) {
  const { c, access } = await loadCase(user, caseId);
  const [
    reporter,
    assignee,
    versions,
    comments,
    decisions,
    checklist,
    escalations,
    submissions,
    documents,
    provenance,
    audit,
    assignments,
  ] = await Promise.all([
    db.user.findUniqueOrThrow({
      where: { id: c.reporterId },
      select: { id: true, name: true, email: true, phone: true, occupation: true, address: true, pin: true },
    }),
    c.assigneeId ? db.user.findUnique({ where: { id: c.assigneeId }, select: { id: true, name: true } }) : null,
    db.caseVersion.findMany({
      where: { caseId },
      orderBy: { versionNo: "asc" },
      select: {
        id: true,
        versionNo: true,
        reason: true,
        snapshot: true,
        createdAt: true,
        pdfStorageKey: true,
        createdBy: { select: { name: true } },
      },
    }),
    db.reviewComment.findMany({
      where: { caseId },
      orderBy: { createdAt: "asc" },
      include: { author: { select: { name: true } }, resolvedBy: { select: { name: true } } },
    }),
    db.reviewDecision.findMany({
      where: { caseId },
      orderBy: { createdAt: "asc" },
      include: { reviewer: { select: { name: true } } },
    }),
    db.reviewChecklistItem.findMany({
      where: { caseId, versionNo: c.currentVersion },
      include: { reviewer: { select: { name: true } } },
    }),
    db.urgentEscalation.findMany({
      where: { caseId },
      orderBy: { raisedAt: "desc" },
      include: {
        raisedBy: { select: { name: true } },
        acknowledgedBy: { select: { name: true } },
        closedBy: { select: { name: true } },
      },
    }),
    db.externalSubmission.findMany({
      where: { caseId },
      orderBy: { submittedAt: "asc" },
      include: { recordedBy: { select: { name: true } }, acknowledgementRecordedBy: { select: { name: true } } },
    }),
    db.uploadedDocument.findMany({
      where: { caseId },
      orderBy: { createdAt: "desc" },
      include: {
        uploadedBy: { select: { name: true } },
        runs: {
          orderBy: { startedAt: "desc" },
          select: { id: true, provider: true, model: true, status: true, errorMessage: true, startedAt: true },
        },
      },
    }),
    db.fieldProvenance.findMany({
      where: { caseId },
      include: {
        document: { select: { id: true, originalName: true } },
        verifiedBy: { select: { name: true } },
        extractedItem: { select: { uncertain: true, run: { select: { model: true, provider: true } } } },
      },
    }),
    db.auditLog.findMany({
      where: {
        caseId,
        action: {
          notIn: [
            "REVIEW_NOTICE",
            "REVIEW_NOTICE_READ",
            ...(canReview(user) && user.id !== c.reporterId
              ? []
              : ["REVIEW_HELD", "REVIEW_HOLD_CLOSED", "SECOND_OPINION_RECORDED"]),
          ],
        },
      },
      orderBy: { createdAt: "desc" },
      include: { actor: { select: { name: true } } },
    }),
    db.caseAssignment.findMany({
      where: { caseId },
      orderBy: { createdAt: "desc" },
      include: {
        actor: { select: { name: true } },
        fromUser: { select: { name: true } },
        toUser: { select: { name: true } },
      },
    }),
  ]);
  const leftOut = await documentsLeftOut(db, caseId);
  const contradictions = access.decide ? await contradictionsBeforeApproval(db, c, toFormValues(c)) : [];
  const reviewNotes =
    canReview(user) && user.id !== c.reporterId ? await notesForReviewer(db, caseId, toFormValues(c)) : [];

  const live = buildCaseSnapshot(c);
  const latest = versions.at(-1);
  const previous = versions.length > 1 ? versions.at(-2) : undefined;

  return {
    c,
    access,
    reporter,
    assignee,
    live,
    versions: versions.map((v) => ({ ...v, snapshot: v.snapshot as unknown as CaseSnapshot })),
    latestSnapshot: (latest?.snapshot as unknown as CaseSnapshot | undefined) ?? null,
    previousSnapshot: (previous?.snapshot as unknown as CaseSnapshot | undefined) ?? null,
    comments,
    decisions,
    checklist,
    /** What the assigned reviewer has to settle before approving, besides the checklist and open issues. */
    contradictions,
    /** What the app noted while reading the documents and answers, for a reviewer to check. The reporter saw it before. */
    reviewNotes,
    escalations,
    submissions,
    // A photo left out as another patient's is shown only to the reporter who left it out.
    documents: user.id === c.reporterId ? documents : documents.filter((d) => !leftOut.has(d.id)),
    provenance: Object.fromEntries(
      provenance
        .filter((p) => p.document && (user.id === c.reporterId || !leftOut.has(p.document.id)))
        .map((p) => [
          p.fieldPath,
          {
            documentId: p.document!.id,
            documentName: p.document!.originalName,
            caseId,
            verifiedBy: p.verifiedBy?.name ?? null,
            model: p.extractedItem?.run.model ?? null,
            uncertainReading: p.extractedItem?.uncertain ?? false,
          },
        ]),
    ),
    timeline: audit.map((a) => ({
      id: a.id,
      action: a.action,
      createdAt: a.createdAt,
      actorName: a.actor?.name ?? null,
      details: a.details,
    })),
    assignments,
  };
}

export type CaseDetails = Awaited<ReturnType<typeof getCaseDetails>>;
