import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { ExternalSubmissionMethod } from "@/generated/prisma/enums";
import { canHandleEscalations } from "@/lib/domain/access";
import { writeAudit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { WorkflowError } from "./errors";
import { parseSubmissionInput, type SubmissionInput } from "./submissions";

type Client = Prisma.TransactionClient | typeof db;

async function loadEscalation(user: CurrentUser, escalationId: string, client: Client = db) {
  if (!canHandleEscalations(user))
    throw new WorkflowError("Only designated urgent contacts can handle escalations.", "FORBIDDEN");
  const escalation = await client.urgentEscalation.findFirst({
    where: { id: escalationId, adrCase: { institutionId: user.institutionId } },
    include: { adrCase: { select: { id: true } } },
  });
  if (!escalation) throw new WorkflowError("Escalation not found.", "NOT_FOUND");
  return escalation;
}

/** Urgent contacts often act at the same moment: the second one waits here, then sees what the first one did. */
async function lockEscalation(user: CurrentUser, escalationId: string, tx: Prisma.TransactionClient) {
  await tx.$queryRaw`SELECT id FROM "UrgentEscalation" WHERE id = ${escalationId} FOR UPDATE`;
  return loadEscalation(user, escalationId, tx);
}

export async function listEscalations(user: CurrentUser) {
  if (!canHandleEscalations(user))
    throw new WorkflowError("Only designated urgent contacts can see escalations.", "FORBIDDEN");
  const [escalations, institution] = await Promise.all([
    db.urgentEscalation.findMany({
      where: { adrCase: { institutionId: user.institutionId } },
      orderBy: [{ closedAt: { sort: "desc", nulls: "first" } }, { raisedAt: "desc" }],
      include: {
        adrCase: {
          select: {
            id: true,
            caseNumber: true,
            status: true,
            reactionTerms: true,
            seriousnessCriteria: true,
            reporter: { select: { name: true, phone: true, email: true } },
            externalSubmissions: { where: { kind: "URGENT_NOTIFICATION" }, orderBy: { submittedAt: "asc" } },
          },
        },
        raisedBy: { select: { name: true } },
        acknowledgedBy: { select: { name: true } },
        closedBy: { select: { name: true } },
      },
    }),
    db.institution.findUniqueOrThrow({ where: { id: user.institutionId }, select: { urgentAckTargetMinutes: true } }),
  ]);
  return { escalations, ackTargetMinutes: institution.urgentAckTargetMinutes };
}

export async function acknowledgeEscalation(user: CurrentUser, escalationId: string) {
  await db.$transaction(async (tx) => {
    const e = await lockEscalation(user, escalationId, tx);
    // Sent again because the reply was lost: it is done.
    if (e.acknowledgedAt && e.acknowledgedById === user.id) return;
    if (e.acknowledgedAt) throw new WorkflowError("Already acknowledged.", "CONFLICT");
    await tx.urgentEscalation.update({
      where: { id: e.id },
      data: { acknowledgedById: user.id, acknowledgedAt: new Date() },
    });
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId: e.adrCase.id,
        action: "ESCALATION_ACKNOWLEDGED",
      },
      tx,
    );
  });
}

export async function closeEscalation(user: CurrentUser, escalationId: string, note: string) {
  const text = note.trim();
  if (text.length < 5) throw new WorkflowError("Add a closing note describing what was done.");
  await db.$transaction(async (tx) => {
    const e = await lockEscalation(user, escalationId, tx);
    if (e.closedAt && e.closedById === user.id && e.closingNote === text.slice(0, 2000)) return;
    if (e.closedAt) throw new WorkflowError("Already closed.", "CONFLICT");
    await tx.urgentEscalation.update({
      where: { id: e.id },
      data: {
        closedById: user.id,
        closedAt: new Date(),
        closingNote: text.slice(0, 2000),
        ...(e.acknowledgedAt ? {} : { acknowledgedById: user.id, acknowledgedAt: new Date() }),
      },
    });
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId: e.adrCase.id,
        action: "ESCALATION_CLOSED",
      },
      tx,
    );
  });
}

/** Records an urgent notification made outside the app. It does not need, or wait for, approval. */
export async function recordUrgentNotification(user: CurrentUser, escalationId: string, input: SubmissionInput) {
  await loadEscalation(user, escalationId);
  const parsed = parseSubmissionInput(input);
  await db.$transaction(async (tx) => {
    const e = await lockEscalation(user, escalationId, tx);
    const data = {
      caseId: e.adrCase.id,
      kind: "URGENT_NOTIFICATION" as const,
      ...parsed,
      method: parsed.method as ExternalSubmissionMethod,
      recordedById: user.id,
    };
    // The same notification, to the minute, sent again because the reply was lost: it is recorded.
    if (await tx.externalSubmission.findFirst({ where: data, select: { id: true } })) return;
    await tx.externalSubmission.create({ data });
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId: e.adrCase.id,
        action: "EXTERNAL_SUBMISSION_RECORDED",
        details: { kind: "URGENT_NOTIFICATION", method: data.method },
      },
      tx,
    );
  });
}
