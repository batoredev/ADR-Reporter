import "server-only";
import { ExternalSubmissionMethod } from "@/generated/prisma/enums";
import { canCoordinate, canViewSubmissions } from "@/lib/domain/access";
import { formatDateTime } from "@/lib/format";
import { writeAudit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { lockCase } from "./cases";
import { WorkflowError } from "./errors";

export interface SubmissionInput {
  method: string;
  methodOther?: string;
  destination: string;
  submittedAt: string; // datetime-local value, interpreted in IST
  externalReference?: string;
  notes?: string;
}

/** "2026-10-06T11:00" entered in India -> Date. A day the month does not have ("2026-02-31") is no date. */
export function parseLocalDateTime(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const date = new Date(`${value}:00+05:30`);
  if (Number.isNaN(date.getTime())) return null;
  // The date rolls over ("31 February" becomes 3 March): it is real only if it reads back the same in India.
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 16) === value ? date : null;
}

export function parseSubmissionInput(input: SubmissionInput) {
  if (!Object.values(ExternalSubmissionMethod).includes(input.method as ExternalSubmissionMethod))
    throw new WorkflowError("Choose how the report was sent.");
  const destination = input.destination.trim();
  if (destination.length < 2) throw new WorkflowError("Say where the report was sent, e.g. the AMC's name.");
  if (input.method === "OTHER" && !input.methodOther?.trim()) throw new WorkflowError("Describe the method.");
  const submittedAt = parseLocalDateTime(input.submittedAt);
  if (!submittedAt) throw new WorkflowError("Enter the date and time it was sent.");
  if (submittedAt.getTime() > Date.now() + 5 * 60 * 1000)
    throw new WorkflowError("The date and time cannot be in the future.");
  return {
    method: input.method as ExternalSubmissionMethod,
    methodOther: input.method === "OTHER" ? input.methodOther!.trim().slice(0, 200) : null,
    destination: destination.slice(0, 300),
    submittedAt,
    externalReference: input.externalReference?.trim().slice(0, 200) || null,
    notes: input.notes?.trim().slice(0, 2000) || null,
  };
}

export async function recordSubmission(user: CurrentUser, caseId: string, input: SubmissionInput) {
  const data = parseSubmissionInput(input);
  return db.$transaction(async (tx) => {
    const { c, access } = await lockCase(user, caseId, tx);
    if (!access.recordSubmission) {
      const recorded = await tx.externalSubmission.findFirst({
        where: { caseId: c.id, kind: "ROUTINE", ...data, recordedById: user.id },
        select: { id: true },
      });
      if (recorded) return; // sent again because the reply was lost
      throw new WorkflowError("Only coordinators can record the submission of approved reports.", "FORBIDDEN");
    }
    // A routine report goes out only after it is approved. The time is entered to the minute, so the approval's
    // own minute still counts (India is a whole number of minutes ahead of UTC, so the minutes line up).
    if (c.approvedAt && data.submittedAt.getTime() < Math.floor(c.approvedAt.getTime() / 60_000) * 60_000)
      throw new WorkflowError(
        `The time it was sent cannot be earlier than its approval (${formatDateTime(c.approvedAt)}).`,
      );
    await tx.externalSubmission.create({ data: { caseId: c.id, kind: "ROUTINE", ...data, recordedById: user.id } });
    await tx.adrCase.update({
      where: { id: c.id },
      data: { status: "EXTERNALLY_SUBMITTED", lockVersion: { increment: 1 } },
    });
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId: c.id,
        action: "EXTERNAL_SUBMISSION_RECORDED",
        details: { kind: "ROUTINE", method: data.method },
      },
      tx,
    );
  });
}

export async function recordAcknowledgement(
  user: CurrentUser,
  submissionId: string,
  input: { acknowledgedAt: string; reference?: string; notes?: string },
) {
  if (!canCoordinate(user)) throw new WorkflowError("Only coordinators can record acknowledgements.", "FORBIDDEN");
  const acknowledgedAt = parseLocalDateTime(input.acknowledgedAt);
  if (!acknowledgedAt) throw new WorkflowError("Enter the date and time of the acknowledgement.");
  if (acknowledgedAt.getTime() > Date.now() + 5 * 60 * 1000)
    throw new WorkflowError("The date and time cannot be in the future.");
  return db.$transaction(async (tx) => {
    // Two coordinators may record it at the same moment: the second one waits here, then sees the first.
    await tx.$queryRaw`SELECT id FROM "ExternalSubmission" WHERE id = ${submissionId} FOR UPDATE`;
    const submission = await tx.externalSubmission.findFirst({
      where: { id: submissionId, adrCase: { institutionId: user.institutionId } },
      include: { adrCase: { select: { id: true, status: true } } },
    });
    if (!submission) throw new WorkflowError("Submission not found.", "NOT_FOUND");
    const receipt = {
      acknowledgedAt,
      acknowledgementReference: input.reference?.trim().slice(0, 200) || null,
      acknowledgementNotes: input.notes?.trim().slice(0, 2000) || null,
      acknowledgementRecordedById: user.id,
    };
    if (submission.acknowledgedAt) {
      // The same receipt sent again because the reply was lost: it is recorded.
      const same =
        submission.acknowledgedAt.getTime() === acknowledgedAt.getTime() &&
        submission.acknowledgementReference === receipt.acknowledgementReference &&
        submission.acknowledgementNotes === receipt.acknowledgementNotes &&
        submission.acknowledgementRecordedById === user.id;
      if (same) return;
      throw new WorkflowError("An acknowledgement is already recorded.", "CONFLICT");
    }
    if (acknowledgedAt < submission.submittedAt)
      throw new WorkflowError("The acknowledgement cannot be earlier than the submission.");
    await tx.externalSubmission.update({
      where: { id: submission.id },
      data: receipt,
    });
    if (submission.kind === "ROUTINE" && submission.adrCase.status === "EXTERNALLY_SUBMITTED") {
      await tx.adrCase.update({
        where: { id: submission.adrCase.id },
        data: { status: "ACKNOWLEDGED", lockVersion: { increment: 1 } },
      });
    }
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId: submission.adrCase.id,
        action: "EXTERNAL_ACKNOWLEDGEMENT_RECORDED",
      },
      tx,
    );
  });
}

export async function listSubmissionWork(user: CurrentUser, after?: string | null) {
  if (!canViewSubmissions(user)) throw new WorkflowError("You cannot view external submissions.", "FORBIDDEN");
  const history = { institutionId: user.institutionId, status: "ACKNOWLEDGED" as const };
  if (after && !/^[\w-]{1,128}$/.test(after)) throw new WorkflowError("Invalid submission history page.");
  const cursor = after
    ? await db.adrCase.findFirst({ where: { ...history, id: after }, select: { updatedAt: true, id: true } })
    : null;
  if (after && !cursor) throw new WorkflowError("Submission history has changed. Reload the list.", "CONFLICT");
  const select = {
    id: true,
    caseNumber: true,
    status: true,
    reactionTerms: true,
    isPotentiallySerious: true,
    approvedAt: true,
    reporter: { select: { name: true } },
    suspectedMedicines: { orderBy: { position: "asc" as const }, take: 1, select: { name: true } },
    versions: {
      where: { reason: "APPROVED" as const },
      orderBy: { versionNo: "desc" as const },
      take: 1,
      select: { versionNo: true },
    },
    externalSubmissions: {
      orderBy: { submittedAt: "desc" as const },
      include: { recordedBy: { select: { name: true } } },
    },
  };
  const [awaiting, submitted, acknowledged] = await Promise.all([
    db.adrCase.findMany({
      where: { institutionId: user.institutionId, status: "APPROVED" },
      orderBy: { approvedAt: "asc" },
      select,
    }),
    db.adrCase.findMany({
      where: { institutionId: user.institutionId, status: "EXTERNALLY_SUBMITTED" },
      orderBy: { updatedAt: "desc" },
      select,
    }),
    db.adrCase.findMany({
      where: {
        ...history,
        OR: cursor
          ? [{ updatedAt: { lt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, id: { lt: cursor.id } }]
          : undefined,
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      take: 31,
      select,
    }),
  ]);
  return {
    awaiting,
    submitted,
    acknowledged: acknowledged.slice(0, 30),
    nextAfter: acknowledged.length > 30 ? acknowledged[29].id : null,
  };
}
