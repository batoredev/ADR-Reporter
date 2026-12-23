import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { CaseStatus } from "@/generated/prisma/enums";
import { canReview } from "@/lib/domain/access";
import { openHold } from "@/lib/domain/review-hold";
import { QUEUE_FILTERS, type QueueFilter } from "@/lib/domain/filters";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { WorkflowError } from "./errors";

export { QUEUE_FILTERS, type QueueFilter };

const PENDING: CaseStatus[] = ["SUBMITTED", "RESUBMITTED", "UNDER_REVIEW"];

export function parseQueueFilter(value: unknown): QueueFilter {
  return typeof value === "string" && Object.hasOwn(QUEUE_FILTERS, value) ? (value as QueueFilter) : "pending";
}

function filterWhere(user: CurrentUser, filter: QueueFilter): Prisma.AdrCaseWhereInput {
  switch (filter) {
    case "pending":
      return { status: { in: PENDING } };
    case "unassigned":
      return { status: { in: ["SUBMITTED", "RESUBMITTED"] }, assigneeId: null };
    case "mine":
      return { assigneeId: user.id, status: { in: ["UNDER_REVIEW", "RESUBMITTED", "RETURNED"] } };
    case "serious":
      return { status: { in: PENDING }, isPotentiallySerious: true };
    case "returned":
      return { status: "RETURNED" };
    case "approved":
      return { status: "APPROVED" };
    case "all":
      return { status: { not: "DRAFT" } };
  }
}

/** The shared institutional queue: potentially serious first, then the longest-waiting. */
const PAGE_SIZE = 50;
export async function getReviewQueue(
  user: CurrentUser,
  filter: QueueFilter,
  options: { after?: string | null; q?: string | null } = {},
) {
  if (!canReview(user)) throw new WorkflowError("Only reviewers can see the review queue.", "FORBIDDEN");
  const base: Prisma.AdrCaseWhereInput = { institutionId: user.institutionId };
  const q = options.q?.trim() || "";
  if (q && !/^[\w-]{1,64}$/.test(q)) throw new WorkflowError("Enter a report ID or part of it.");
  if (q) base.caseNumber = { contains: q.replaceAll("_", "\\_"), mode: "insensitive" };
  const where = { ...base, ...filterWhere(user, filter) };
  // A claim need not invalidate the page. A resubmission can move its last
  // report to another priority or date and silently skip pending reports.
  const after = options.after;
  if (after) {
    const match = /^([\w-]{1,128})\.(\d{1,10})$/.exec(after);
    if (!match) throw new WorkflowError("Invalid queue page.");
    const [, id, version] = match;
    const cursor = await db.adrCase.findFirst({
      where: { id, institutionId: user.institutionId, status: { not: "DRAFT" } },
      select: { lastSubmittedAt: true, isPotentiallySerious: true, currentVersion: true },
    });
    if (!cursor || cursor.currentVersion !== Number(version))
      throw new WorkflowError("The review queue has changed. Restart from the first page.", "CONFLICT");
    const { lastSubmittedAt, isPotentiallySerious } = cursor;
    const later: Prisma.AdrCaseWhereInput[] = [{ lastSubmittedAt, id: { gt: id } }];
    if (lastSubmittedAt) later.push({ lastSubmittedAt: { gt: lastSubmittedAt } }, { lastSubmittedAt: null });
    where.OR = [{ isPotentiallySerious, OR: later }];
    if (isPotentiallySerious) where.OR.push({ isPotentiallySerious: false });
  }
  const [cases, ...counts] = await Promise.all([
    db.adrCase.findMany({
      where,
      orderBy: [{ isPotentiallySerious: "desc" }, { lastSubmittedAt: { sort: "asc", nulls: "last" } }, { id: "asc" }],
      take: PAGE_SIZE + 1,
      select: {
        id: true,
        caseNumber: true,
        status: true,
        patientInitials: true,
        reactionTerms: true,
        isPotentiallySerious: true,
        lastSubmittedAt: true,
        currentVersion: true,
        auditLogs: {
          where: { action: { in: ["REVIEW_HELD", "REVIEW_HOLD_CLOSED"] } },
          select: { id: true, action: true, details: true },
        },
        reporterId: true,
        assigneeId: true,
        reporter: { select: { name: true } },
        assignee: { select: { name: true } },
        suspectedMedicines: { orderBy: { position: "asc" }, take: 1, select: { name: true } },
        escalations: { where: { closedAt: null }, select: { id: true } },
        _count: { select: { comments: { where: { kind: "ISSUE", issueStatus: "OPEN" } } } },
      },
    }),
    ...(Object.keys(QUEUE_FILTERS) as QueueFilter[]).map((f) =>
      db.adrCase.count({ where: { ...base, ...filterWhere(user, f) } }),
    ),
  ]);
  const keys = Object.keys(QUEUE_FILTERS) as QueueFilter[];
  const last = cases[PAGE_SIZE - 1];
  return {
    nextAfter: cases.length > PAGE_SIZE ? last.id + "." + last.currentVersion : null,
    cases: cases.slice(0, PAGE_SIZE).map(({ auditLogs, ...c }) => ({
      ...c,
      holdDue: openHold(auditLogs, c.currentVersion)?.due ?? null,
      canClaim:
        c.reporterId !== user.id && c.assigneeId === null && (c.status === "SUBMITTED" || c.status === "RESUBMITTED"),
      canResume: c.assigneeId === user.id && c.status === "RESUBMITTED",
    })),
    counts: Object.fromEntries(keys.map((k, i) => [k, counts[i]])) as Record<QueueFilter, number>,
  };
}
