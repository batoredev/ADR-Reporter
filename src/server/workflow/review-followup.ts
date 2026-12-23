import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { canReport, canReview } from "@/lib/domain/access";
import { openHold, type NoticeKind } from "@/lib/domain/review-hold";
import { writeAudit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { lockCase } from "./cases";
import { WorkflowError } from "./errors";
import { parseLocalDateTime } from "./submissions";

type Tx = Prisma.TransactionClient;

export async function currentHold(tx: Tx, caseId: string, versionNo: number) {
  const events = await tx.auditLog.findMany({
    where: { caseId, action: { in: ["REVIEW_HELD", "REVIEW_HOLD_CLOSED", "SECOND_OPINION_RECORDED"] } },
    select: { id: true, action: true, details: true },
  });
  return openHold(events, versionNo);
}

export async function requireNoHold(tx: Tx, caseId: string, versionNo: number) {
  if (await currentHold(tx, caseId, versionNo))
    throw new WorkflowError("Resolve the review hold before making a decision.", "CONFLICT");
}

export async function reviewFollowup(
  user: CurrentUser,
  caseId: string,
  versionNo: number,
  input: {
    action: string;
    reason: string;
    holdId?: string;
    due?: string;
    requestedId?: string;
  },
) {
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 1000)
    throw new WorkflowError("Enter a reason or opinion of 5 to 1000 characters.");
  return db.$transaction(async (tx) => {
    const { c, access } = await lockCase(user, caseId, tx);
    if (!canReview(user) || c.reporterId === user.id)
      throw new WorkflowError("Only a reviewer can do this.", "FORBIDDEN");
    if (c.currentVersion !== versionNo || c.status !== "UNDER_REVIEW" || !c.assigneeId)
      throw new WorkflowError("Reload the report before continuing.", "CONFLICT");
    const hold = await currentHold(tx, caseId, versionNo);
    const audit = { institutionId: user.institutionId, actorId: user.id, caseId };
    if (input.action === "OPINION") {
      if (!hold || hold.id !== input.holdId || hold.opinion)
        throw new WorkflowError("This request is no longer open.", "CONFLICT");
      if (hold.requestedId !== user.id || c.assigneeId === user.id)
        throw new WorkflowError("Only the requested independent reviewer can reply.", "FORBIDDEN");
      await writeAudit(
        { ...audit, action: "SECOND_OPINION_RECORDED", details: { versionNo, holdId: hold.id, reason } },
        tx,
      );
      await notice(tx, user, caseId, c.assigneeId, "RESPONDED");
      return;
    }
    if (!access.decide) throw new WorkflowError("Only the assigned reviewer can manage a hold.", "FORBIDDEN");
    if (input.action === "CLOSE") {
      if (!hold || hold.id !== input.holdId) throw new WorkflowError("This hold is no longer open.", "CONFLICT");
      await writeAudit(
        {
          ...audit,
          action: "REVIEW_HOLD_CLOSED",
          details: {
            versionNo,
            holdId: hold.id,
            reason,
            opinionOutstanding: Boolean(hold.requestedId && !hold.opinion),
          },
        },
        tx,
      );
      return;
    }
    if (input.action !== "HOLD") throw new WorkflowError("Choose a review action.");
    if (hold) throw new WorkflowError("This report is already on hold.", "CONFLICT");
    const due = parseLocalDateTime(input.due ?? "");
    if (!due || due.getTime() <= Date.now()) throw new WorkflowError("Choose a valid future follow-up time in India.");
    const requested = input.requestedId
      ? await tx.user.findFirst({
          where: {
            id: input.requestedId,
            institutionId: user.institutionId,
            isActive: true,
            roles: { has: "REVIEWER" },
          },
          select: { id: true, name: true },
        })
      : null;
    if (input.requestedId && (!requested || requested.id === user.id || requested.id === c.reporterId))
      throw new WorkflowError("Choose a different active reviewer from this institution.");
    await writeAudit(
      {
        ...audit,
        action: "REVIEW_HELD",
        details: {
          versionNo,
          reason,
          due: due.toISOString(),
          requestedId: requested?.id ?? null,
          requestedName: requested?.name ?? null,
        },
      },
      tx,
    );
    if (requested) await notice(tx, user, caseId, requested.id, "OPINION");
  });
}

// An in-app inbox. Persist notices in the same transaction as the change so a failed
// decision cannot generate an alert. Previews never contain clinical or free text.
export async function notice(tx: Tx, user: CurrentUser, caseId: string, to: string | null, kind: NoticeKind) {
  if (!to || to === user.id) return;
  await writeAudit(
    { institutionId: user.institutionId, caseId, actorId: user.id, action: "REVIEW_NOTICE", details: { to, kind } },
    tx,
  );
}

export async function unreadNotices(user: CurrentUser) {
  const items = await db.$queryRaw<
    { id: string; caseId: string; kind: NoticeKind; createdAt: Date; reviewer: boolean }[]
  >`
    SELECT a.id,a."caseId",a.details->>'kind' AS kind,a."createdAt",(c."reporterId" <> ${user.id}) AS reviewer
      FROM "AuditLog" a JOIN "AdrCase" c ON c.id=a."caseId"
     WHERE a."institutionId"=${user.institutionId} AND c."institutionId"=${user.institutionId}
       AND a.action='REVIEW_NOTICE' AND a.details->>'to'=${user.id}
       AND ((c."reporterId"=${user.id} AND ${canReport(user)}) OR (${canReview(user)} AND c.status <> 'DRAFT'))
       AND NOT EXISTS (SELECT 1 FROM "AuditLog" r WHERE r."caseId"=a."caseId"
         AND r."actorId"=${user.id} AND r.action='REVIEW_NOTICE_READ' AND r.details->>'noticeId'=a.id)
     ORDER BY a."createdAt" DESC,a.id DESC LIMIT 21`;
  return { items: items.slice(0, 20), more: items.length > 20 };
}

export async function markNoticeRead(user: CurrentUser, caseId: string, noticeId: string) {
  return db.$transaction(async (tx) => {
    await lockCase(user, caseId, tx);
    const entry = await tx.auditLog.findFirst({
      where: {
        id: noticeId,
        caseId,
        institutionId: user.institutionId,
        action: "REVIEW_NOTICE",
        details: { path: ["to"], equals: user.id },
      },
    });
    if (!entry) throw new WorkflowError("Notification not found.", "NOT_FOUND");
    const event = { institutionId: user.institutionId, caseId, actorId: user.id, action: "REVIEW_NOTICE_READ" };
    if (!(await tx.auditLog.findFirst({ where: { ...event, details: { path: ["noticeId"], equals: noticeId } } })))
      await writeAudit({ ...event, details: { noticeId } }, tx);
  });
}
