import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import {
  caseFieldsFromForm,
  caseFormSchema,
  concomitantFieldsFromForm,
  investigationFieldsFromForm,
  suspectedFieldsFromForm,
  toFormValues,
  type CaseFormValues,
} from "@/lib/domain/case-form";
import { detailsOfOtherPacks, otherPackBlocks } from "@/lib/domain/pack-details";
import { changedPaths, fieldLabel } from "@/lib/domain/case-fields";
import { assessCompleteness, type Finding } from "@/lib/domain/completeness";
import { claimsAbout, openContradictions, type Contradiction } from "@/lib/domain/contradictions";
import { PAGE_MESSAGES } from "@/lib/domain/page-messages";
import { notAsReported, PATIENT_STATE_LABELS, type PatientState } from "@/lib/domain/patient-state";
import { patientInitialsMatch } from "@/lib/domain/extraction-quality";
import { chatState, FILL_TRIES } from "@/lib/domain/report-chat";
import { canReport } from "@/lib/domain/access";
import { formatCaseNumber } from "@/lib/domain/labels";
import { buildCaseSnapshot, caseSnapshotInclude } from "@/lib/domain/snapshot";
import { todayInAppZone } from "@/lib/format";
import { writeAudit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { readGroup } from "./database-reads";
import { caseAccess } from "./access";
import { WorkflowError } from "./errors";
import { captureLearningExamples } from "./learning";
import { confirmAutoFilledDetails } from "./report-summary";

type Tx = Prisma.TransactionClient;
const json = (v: unknown) => v as Prisma.InputJsonValue;

const withFacts = {
  ...caseSnapshotInclude,
  escalations: { select: { closedAt: true } },
} satisfies Prisma.AdrCaseInclude;

export function accessFacts(c: {
  reporterId: string;
  assigneeId: string | null;
  status: Prisma.AdrCaseGetPayload<object>["status"];
  isPotentiallySerious: boolean;
  escalations: { closedAt: Date | null }[];
}) {
  return {
    reporterId: c.reporterId,
    assigneeId: c.assigneeId,
    status: c.status,
    isPotentiallySerious: c.isPotentiallySerious,
    hasEscalation: c.escalations.length > 0,
    hasOpenEscalation: c.escalations.some((e) => e.closedAt === null),
  };
}

/** Loads a case the user may see, with its rows; otherwise "not found" (existence is not revealed). */
export async function loadCase(user: CurrentUser, caseId: string, client: Tx | typeof db = db) {
  const c = await client.adrCase.findFirst({
    where: { id: caseId, institutionId: user.institutionId },
    include: withFacts,
  });
  if (!c) throw new WorkflowError("This report was not found.", "NOT_FOUND");
  const access = caseAccess(user, accessFacts(c));
  if (!access.view) throw new WorkflowError("This report was not found.", "NOT_FOUND");
  return { c, access };
}

/** Serialize edits on the parent before reading its version and child rows. */
export async function lockCase(user: CurrentUser, caseId: string, tx: Tx) {
  await tx.$queryRaw`SELECT id FROM "AdrCase" WHERE id = ${caseId} AND "institutionId" = ${user.institutionId} FOR UPDATE`;
  return loadCase(user, caseId, tx);
}

/** `requestId` is the report's own identifier: a start that is sent again, because its reply was lost, opens that report. */
export async function createDraft(user: CurrentUser, requestId?: string): Promise<{ id: string }> {
  if (!canReport(user)) throw new WorkflowError("Only reporters can create reports.", "FORBIDDEN");
  if (requestId !== undefined && !z.uuid().safeParse(requestId).success)
    throw new WorkflowError("Start the report again.");
  return db.$transaction(async (tx) => {
    if (requestId) {
      // Two tries at the same moment: the second one waits here, then finds the report of the first.
      await tx.$queryRaw`SELECT id FROM "Institution" WHERE id = ${user.institutionId} FOR UPDATE`;
      const started = await tx.adrCase.findUnique({ where: { id: requestId }, select: { id: true, reporterId: true } });
      if (started?.reporterId === user.id) return { id: started.id };
      if (started) throw new WorkflowError("Start the report again.", "CONFLICT");
    }
    const inst = await tx.institution.update({
      where: { id: user.institutionId },
      data: { nextCaseNumber: { increment: 1 } },
      select: { nextCaseNumber: true },
    });
    const created = await tx.adrCase.create({
      data: {
        ...(requestId ? { id: requestId } : {}),
        institutionId: user.institutionId,
        caseNumber: formatCaseNumber(inst.nextCaseNumber - 1),
        reporterId: user.id,
      },
      select: { id: true, caseNumber: true },
    });
    await writeAudit(
      { institutionId: user.institutionId, actorId: user.id, caseId: created.id, action: "CASE_CREATED" },
      tx,
    );
    return { id: created.id };
  });
}

export async function syncRows(tx: Tx, caseId: string, values: CaseFormValues) {
  const sync = async <Row extends { id?: string }>(
    list: "suspectedMedicines" | "concomitantProducts" | "investigations",
    rows: Row[],
    toData: (row: Row, position: number) => Record<string, unknown>,
  ) => {
    const delegate = {
      suspectedMedicines: tx.suspectedMedicine,
      concomitantProducts: tx.concomitantProduct,
      investigations: tx.investigation,
    }[list] as unknown as {
      findMany(args: object): Promise<{ id: string }[]>;
      update(args: object): Promise<{ id: string }>;
      create(args: object): Promise<{ id: string }>;
      deleteMany(args: object): Promise<unknown>;
    };
    const existing = new Set((await delegate.findMany({ where: { caseId }, select: { id: true } })).map((r) => r.id));
    const ids: string[] = [];
    for (const [position, row] of rows.entries()) {
      const data = toData(row, position);
      if (row.id && existing.has(row.id)) {
        await delegate.update({ where: { id: row.id }, data });
        ids.push(row.id);
      } else {
        ids.push((await delegate.create({ data: { ...data, caseId }, select: { id: true } })).id);
      }
    }
    const removed = [...existing].filter((id) => !ids.includes(id));
    if (removed.length) {
      await delegate.deleteMany({ where: { id: { in: removed } } });
      await tx.fieldProvenance.deleteMany({
        where: { caseId, OR: removed.map((id) => ({ fieldPath: { startsWith: `${list}.${id}.` } })) },
      });
    }
    return ids;
  };
  return {
    suspected: await sync("suspectedMedicines", values.suspectedMedicines, suspectedFieldsFromForm),
    concomitant: await sync("concomitantProducts", values.concomitantProducts, concomitantFieldsFromForm),
    investigations: await sync("investigations", values.investigations, investigationFieldsFromForm),
  };
}

export interface SaveResult {
  lockVersion: number;
  savedAt: string;
  rowIds: { suspected: string[]; concomitant: string[]; investigations: string[] };
}

/** The form keeps one `id` for its tries until a save is confirmed, and counts them. */
const saveTrySchema = z.object({ id: z.uuid(), attempt: z.number().int().min(1).max(1_000_000) });

/**
 * The report's latest change is an earlier try of this same save: it was done, but its reply never reached the form.
 * What the form holds now goes on top of it. An earlier try that arrives after a later one does not count.
 */
async function savedByEarlierTry(
  tx: Tx,
  user: CurrentUser,
  c: { id: string; lockVersion: number },
  current: z.infer<typeof saveTrySchema>,
) {
  const last = await tx.auditLog.findFirst({
    where: {
      caseId: c.id,
      actorId: user.id,
      action: "CASE_EDITED",
      details: { path: ["save", "id"], equals: current.id },
    },
    orderBy: { createdAt: "desc" },
    select: { details: true },
  });
  const save = (last?.details as { save?: { attempt?: number; lockVersion?: number } } | null)?.save;
  return save?.lockVersion === c.lockVersion && Number(save.attempt) < current.attempt;
}

export async function saveDraft(
  user: CurrentUser,
  caseId: string,
  lockVersion: number,
  input: unknown,
  saveTry?: unknown,
): Promise<SaveResult> {
  const parsed = caseFormSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new WorkflowError(`Please check "${first.path.join(".")}": ${first.message}`);
  }
  const values = parsed.data;
  const save = saveTrySchema.safeParse(saveTry).data;
  return db.$transaction(async (tx) => {
    const { c, access } = await lockCase(user, caseId, tx);
    if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "CONFLICT");
    if (c.lockVersion !== lockVersion && !(save && (await savedByEarlierTry(tx, user, c, save))))
      throw new WorkflowError(
        "This report was changed in another window. Reload the page to continue with the latest version.",
        "CONFLICT",
      );
    const before = buildCaseSnapshot(c);
    const fields = caseFieldsFromForm(values);
    // A paper that speaks of a death or a serious reaction counts until the reporter has settled it.
    const isPotentiallySerious = fields.isPotentiallySerious || (await caseContradictions(tx, c.id, values)).length > 0;
    const updated = await tx.adrCase.update({
      where: { id: c.id },
      data: { ...fields, isPotentiallySerious, lockVersion: { increment: 1 } },
      select: { lockVersion: true, updatedAt: true },
    });
    const rowIds = await syncRows(tx, c.id, values);
    const after = await tx.adrCase.findUniqueOrThrow({ where: { id: c.id }, include: caseSnapshotInclude });
    const changed = [...changedPaths(before, buildCaseSnapshot(after))];
    // Values that came from a document stop counting as extracted once the reporter changes them.
    if (changed.length) await tx.fieldProvenance.deleteMany({ where: { caseId: c.id, fieldPath: { in: changed } } });
    if (changed.length || save)
      await writeAudit(
        {
          institutionId: user.institutionId,
          actorId: user.id,
          caseId: c.id,
          action: "CASE_EDITED",
          details: { changed, ...(save ? { save: { ...save, lockVersion: updated.lockVersion } } : {}) },
        },
        tx,
      );
    return { lockVersion: updated.lockVersion, savedAt: updated.updatedAt.toISOString(), rowIds };
  });
}

/**
 * What does not fit together about seriousness and death, in the report itself or between it and its documents, and is
 * not settled yet. Such a report is sent in without delay, with a warning, but not approved.
 */
export async function caseContradictions(client: Tx, caseId: string, values: CaseFormValues) {
  return openContradictions(values, await caseStatements(client, caseId));
}
/** What the documents and answers say about seriousness and death, and what the reporter has settled of it. */
export async function caseStatements(client: Tx, caseId: string) {
  const chat = await client.reportChat.findUnique({ where: { caseId }, select: { state: true } });
  const { claims, settledClaims } = chatState(chat?.state);
  return { claims, settledClaims };
}

/**
 * An answer or a photo that is recorded and could not be added to the report, though the report may be sent in after
 * several failed tries. Nobody has compared it with the report, and it may say that the patient died.
 */
const NOT_ADDED =
  "Something the reporter said in the chat or photographed could not be added to this report, so an important detail may be missing.";

/** Whoever sent the report said so. A reviewer cannot settle it, and no report is approved while it is open. */
const DEATH_UNKNOWN =
  "The reporter does not know whether the patient is alive. Return the report, so that the reporter can find out and say so. It cannot be approved before that.";

const mayStayUnknown = (m: Contradiction) => m.from === "document" && m.topic !== "died";

/**
 * What still stops approval, each with the way out. Whether the patient died is settled by the reporter's answer alone:
 * the approved form prints nothing of what a document says, so a reviewer's reason for not knowing never approves it.
 * The report stays under review until then, and can be escalated. When nobody can find out whether the reaction was
 * serious, the reviewer may acknowledge an issue on that field as unavailable, with a reason: the paper's statement then
 * stays unconfirmed, on record. That counts for the version it was given for, and never for two answers in the report
 * itself: those can always be corrected. Without something the reporter said, the report cannot be judged at all: it is
 * added when the reporter opens the returned report.
 */
export async function contradictionsBeforeApproval(
  client: Tx,
  c: { id: string; lastSubmittedAt: Date | null },
  values: CaseFormValues,
): Promise<string[]> {
  const chat = await client.reportChat.findUnique({ where: { caseId: c.id }, select: { state: true } });
  const state = chat && chatState(chat.state);
  let open = openContradictions(values, state);
  if (state && open.length) {
    const issues = await client.reviewComment.findMany({
      where: {
        caseId: c.id,
        kind: "ISSUE",
        issueStatus: "ACKNOWLEDGED_UNAVAILABLE",
        ...(c.lastSubmittedAt ? { resolvedAt: { gt: c.lastSubmittedAt } } : {}),
      },
      select: { fieldPath: true },
    });
    const acknowledged = new Set(issues.map((issue) => issue.fieldPath));
    for (;;) {
      const known = open.find((m) => mayStayUnknown(m) && acknowledged.delete(m.path));
      if (!known) break;
      const claims = claimsAbout(known.topic, state.claims ?? []).map((claim) => claim.id);
      state.settledClaims = [...(state.settledClaims ?? []), ...claims];
      open = openContradictions(values, state);
    }
  }
  const contradictions = open.map((m) => {
    if (m.from === "report") return `${m.message} Return the report to have it corrected.`;
    const settle = `${m.message} Return the report, so that the reporter can say which is right.`;
    return mayStayUnknown(m)
      ? `${settle} If nobody can find out, raise an issue on “${fieldLabel(m.path)}” and close it as “Information genuinely unavailable”, with the reason.`
      : `${settle} It cannot be approved before that.`;
  });
  const sent = await client.auditLog.findFirst({
    where: { caseId: c.id, action: { in: ["CASE_SUBMITTED", "CASE_RESUBMITTED"] } },
    orderBy: { createdAt: "desc" },
    select: { details: true },
  });
  if ((sent?.details as { patient?: PatientState } | null | undefined)?.patient === "UNKNOWN")
    contradictions.unshift(DEATH_UNKNOWN);
  return state?.unfilled === undefined
    ? contradictions
    : [
        `${NOT_ADDED} Return the report: when the reporter opens it, the app tries again. It cannot be approved before that.`,
        ...contradictions,
      ];
}

/**
 * Documents the reporter left out as another patient's: read, then skipped (only a page read successfully has a
 * reading, so a skipped page with one was left out, not abandoned unread). Only their reporter may still see them.
 */
export async function documentsLeftOut(client: Tx, caseId: string) {
  const jobs = await client.documentExtractionJob.findMany({
    where: { caseId, status: "FAILED", errorMessage: PAGE_MESSAGES.SKIPPED, runId: { not: null } },
    select: { documentId: true },
  });
  return new Set(jobs.map((j) => j.documentId));
}

/**
 * Photos the report cannot be submitted with: one still being read (its details would be missing), or one showing
 * another patient's initials that the reporter has neither confirmed nor left out (two patients would be mixed).
 */
/**
 * Read documents whose patient initials differ from the report's, and that the reporter has neither confirmed nor
 * left out. Worked out from the readings themselves, as the chat does, and joined with the chat's own notes: those
 * are brought up to date only when the chat fills the report, so initials typed in the form since then still count.
 */
export async function documentsHeld(client: Tx, caseId: string) {
  const [c, jobs, chat] = await readGroup(client, [
    () => client.adrCase.findUniqueOrThrow({ where: { id: caseId }, select: { patientInitials: true } }),
    () =>
      client.documentExtractionJob.findMany({
        where: { caseId, status: "SUCCEEDED", runId: { not: null } },
        select: { documentId: true, runId: true },
      }),
    () => client.reportChat.findUnique({ where: { caseId }, select: { state: true } }),
  ]);
  const state = chatState(chat?.state);
  const runs = await client.extractionRun.findMany({
    where: { id: { in: jobs.flatMap((j) => (j.runId ? [j.runId] : [])) } },
    select: { documentId: true, rawResponse: true },
  });
  const shown: Record<string, string> = {};
  for (const run of runs) {
    const output = (run.rawResponse as { output?: { patient?: { initials?: { value?: unknown } } } } | null)?.output;
    const initials = output?.patient?.initials?.value;
    if (typeof initials !== "string" || !initials.trim()) continue;
    const before = shown[run.documentId];
    shown[run.documentId] = before && patientInitialsMatch(before, initials) === "DIFFERENT" ? "CONFLICTING" : initials;
  }
  const norm = (v: string) => v.toUpperCase().replace(/[^A-Z]/g, "");
  const all = new Set(
    Object.values(shown)
      .filter((v) => v !== "CONFLICTING")
      .map(norm),
  );
  const read = new Set(jobs.map((j) => j.documentId));
  const held = new Set<string>();
  for (const [documentId, initials] of Object.entries(shown))
    if (
      initials === "CONFLICTING" ||
      (c.patientInitials ? patientInitialsMatch(c.patientInitials, initials) === "DIFFERENT" : all.size > 1)
    )
      held.add(documentId);
  for (const n of state.notes) if (n.kind === "HELD" && n.documentId) held.add(n.documentId);
  return new Set([...held].filter((id) => read.has(id) && !state.identityConfirmed.includes(id)));
}

/**
 * What the report cannot be submitted with: a photo still being read (its details would be missing), one showing
 * another patient's initials that the reporter has neither confirmed nor left out (two patients would be mixed),
 * details still taken from a photo that was left out, and an answer or a photo that is saved but not in the report yet.
 */
export async function photosBlockingSubmit(client: Tx, caseId: string): Promise<Finding[]> {
  const [jobs, held, leftOut, chat] = await readGroup(client, [
    () =>
      client.documentExtractionJob.findMany({
        where: { caseId },
        orderBy: [{ createdAt: "asc" }, { pageNumber: "asc" }],
        select: { documentId: true, status: true, leaseToken: true, document: { select: { originalName: true } } },
      }),
    () => documentsHeld(client, caseId),
    () => documentsLeftOut(client, caseId),
    () => client.reportChat.findUnique({ where: { caseId }, select: { state: true } }),
  ]);
  const names = new Map(jobs.map((j) => [j.documentId, j.document.originalName]));
  const reading = new Set(
    jobs.filter((j) => ["WAITING_PAGES", "QUEUED", "RUNNING"].includes(j.status)).map((j) => j.documentId),
  );
  // A read page keeps its claim until the report is filled from it.
  const notFilled = new Set(jobs.filter((j) => j.status === "SUCCEEDED" && j.leaseToken).map((j) => j.documentId));
  // After several failed tries the report can be submitted: what may be missing is then named for the reporter to check.
  const state = chatState(chat?.state);
  const { unfilled } = state;
  const taken = leftOut.size
    ? await client.fieldProvenance.groupBy({
        by: ["documentId"],
        where: { caseId, documentId: { in: [...leftOut] } },
        _count: { _all: true },
      })
    : [];
  return [
    ...(await otherPacksBlocking(client, caseId, state)),
    ...[...reading].map((id) => ({
      path: "documents",
      message: `${names.get(id)} is still being read. Wait for it, or skip it in the Files tab of the chat`,
    })),
    ...[...notFilled]
      .filter((id) => !reading.has(id))
      .map((id) => ({
        path: "documents",
        message: `The details of ${names.get(id)} are not in the report yet. Open the chat and wait a moment`,
      })),
    ...(unfilled !== undefined && unfilled < FILL_TRIES
      ? [
          {
            path: "chat",
            message: "Your last answer in the chat is not in the report yet. Open the chat, so that it is added",
          },
        ]
      : []),
    ...[...held]
      .filter((id) => !reading.has(id))
      .map((id) => ({
        path: "documents",
        message: `${names.get(id)} shows other patient initials. In the chat, confirm it is the same patient or leave it out`,
      })),
    ...taken.map((t) => ({
      path: "documents",
      message: `${t._count._all} detail${t._count._all === 1 ? "" : "s"} in the report still come from ${names.get(t.documentId!) ?? "a photo"}, which was left out as another patient's. Change or clear them in the form`,
    })),
  ];
}

/**
 * A medicine renamed in the form to another photographed product keeps the batch number, expiry date and maker of the
 * pack before until the chat is opened. What the reporter typed is theirs, and is only pointed out.
 */
async function otherPacksBlocking(client: Tx, caseId: string, state: ReturnType<typeof chatState>): Promise<Finding[]> {
  if (Object.values(state.medicines).flatMap((m) => m.packs).length < 2) return [];
  const c = await client.adrCase.findUniqueOrThrow({ where: { id: caseId }, include: caseSnapshotInclude });
  const mixed = detailsOfOtherPacks(toFormValues(c).suspectedMedicines, state);
  if (!mixed.length) return [];
  const filled = await client.fieldProvenance.findMany({ where: { caseId }, select: { fieldPath: true } });
  const byApp = new Set(filled.map((p) => p.fieldPath));
  return mixed.flatMap((m) => {
    const fields = m.fields.filter((f) => byApp.has(`suspectedMedicines.${m.row.id}.${f}`));
    if (!fields.length) return [];
    return [{ path: `suspectedMedicines.${m.index}.${fields[0]}`, message: otherPackBlocks({ ...m, fields }) }];
  });
}

export async function submitCase(
  user: CurrentUser,
  caseId: string,
  input: { lockVersion: number; declaration: boolean; patient?: PatientState; responseNote?: string },
) {
  if (!input.declaration) throw new WorkflowError("Please confirm the declaration before submitting.");
  const note = (input.responseNote ?? "").trim();
  // Never cut: the reviewer would miss the end without anybody knowing.
  if (note.length > 4000)
    throw new WorkflowError(
      "Your note to the reviewer is too long. Shorten it to 4,000 characters, then submit again.",
    );
  return db.$transaction(async (tx) => {
    const { c, access } = await lockCase(user, caseId, tx);
    if (!access.edit) {
      // Sent again because the reply was lost: this person submitted this very version from the same page.
      const sent = await tx.auditLog.findFirst({
        where: { caseId, actorId: user.id, action: { in: ["CASE_SUBMITTED", "CASE_RESUBMITTED"] } },
        orderBy: { createdAt: "desc" },
        select: { details: true },
      });
      const done = sent?.details as
        { versionNo?: number; lockVersion?: number; patient?: PatientState; noteId?: string } | null | undefined;
      if (done?.versionNo && done.lockVersion === input.lockVersion) {
        // The note itself, not a comment that the reporter wrote on the sent report later.
        const saved = done.noteId
          ? await tx.reviewComment.findUnique({ where: { id: done.noteId }, select: { body: true } })
          : null;
        const sameNote = (saved?.body ?? "") === note;
        if (done.patient === input.patient && sameNote) return { versionNo: done.versionNo, caseNumber: c.caseNumber };
        // Another answer or note was not stored: saying "sent" would hide that.
        const stored =
          done.patient === input.patient
            ? "with another note to the reviewer"
            : done.patient
              ? `with the answer “${PATIENT_STATE_LABELS[done.patient]}”`
              : "with another answer";
        throw new WorkflowError(
          `This report was already submitted, ${stored}. What you sent now was not added. To change it, ask the reviewer to return the report to you.`,
          "CONFLICT",
        );
      }
      throw new WorkflowError("This report cannot be submitted in its current state.", "CONFLICT");
    }
    if (c.lockVersion !== input.lockVersion)
      throw new WorkflowError("This report changed after you opened this page. Reload and check it again.", "CONFLICT");
    const profile = await tx.user.findUniqueOrThrow({ where: { id: user.id } });
    const values = toFormValues(c);
    const check = assessCompleteness(values, profile);
    if (!check.ready)
      throw new WorkflowError(`Mandatory information is missing: ${check.missing.map((m) => m.message).join("; ")}.`);
    const photos = await photosBlockingSubmit(tx, c.id);
    if (photos.length)
      throw new WorkflowError(`Before submitting: ${photos.map((m) => m.message).join("; ")}.`, "CONFLICT");
    const other = input.patient && notAsReported(values, input.patient);
    if (other) throw new WorkflowError(other);

    const open = await caseContradictions(tx, c.id, values);
    // The report's own contradictions are among the warnings already.
    const inDocuments = open.filter((m) => m.from === "document");
    const chat = await tx.reportChat.findUnique({ where: { caseId: c.id }, select: { state: true } });
    const notAdded = chatState(chat?.state).unfilled !== undefined;

    const resubmission = c.status === "RETURNED";
    const versionNo = c.currentVersion + 1;
    const now = new Date();
    await tx.adrCase.update({
      where: { id: c.id },
      data: {
        status: resubmission ? "RESUBMITTED" : "SUBMITTED",
        // Worked out again each time: what made an earlier version urgent may be settled by now.
        isPotentiallySerious:
          caseFieldsFromForm(values).isPotentiallySerious || open.length > 0 || input.patient === "UNKNOWN",
        firstSubmittedAt: c.firstSubmittedAt ?? now,
        lastSubmittedAt: now,
        currentVersion: versionNo,
        lockVersion: { increment: 1 },
        reporterName: profile.name,
        reporterAddress: profile.address,
        reporterPin: profile.pin,
        reporterEmail: profile.email,
        reporterPhone: profile.phone,
        reporterOccupation: profile.occupation,
        reportDate: todayInAppZone(),
        declarationAcceptedAt: now,
      },
    });
    // The single confirmation: everything filled from documents and answers is confirmed by this submission.
    const confirmed = await confirmAutoFilledDetails(tx, user, c.id);
    // Each document reading, as the reporter confirmed it, de-identified, for teaching the reader.
    const learned = await captureLearningExamples(tx, c.id);
    const frozen = await tx.adrCase.findUniqueOrThrow({ where: { id: c.id }, include: caseSnapshotInclude });
    await tx.caseVersion.create({
      data: {
        caseId: c.id,
        versionNo,
        reason: resubmission ? "RESUBMITTED" : "SUBMITTED",
        snapshot: json(buildCaseSnapshot(frozen)),
        createdById: user.id,
      },
    });
    const noted = note
      ? await tx.reviewComment.create({
          data: { caseId: c.id, versionNo, authorId: user.id, kind: "NOTE", body: note },
          select: { id: true },
        })
      : null;
    await writeAudit(
      {
        institutionId: user.institutionId,
        actorId: user.id,
        caseId: c.id,
        action: resubmission ? "CASE_RESUBMITTED" : "CASE_SUBMITTED",
        details: {
          versionNo,
          lockVersion: input.lockVersion,
          declaration: true,
          patient: input.patient,
          ...(noted ? { noteId: noted.id } : {}),
          warnings: [...[...check.warnings, ...inDocuments].map((w) => w.message), ...(notAdded ? [NOT_ADDED] : [])],
          autoFilledConfirmed: confirmed,
          learningExamples: learned,
        },
      },
      tx,
    );
    return { versionNo, caseNumber: c.caseNumber };
  });
}

export async function escalateCase(user: CurrentUser, caseId: string, note: string) {
  const text = note.trim();
  if (text.length < 5) throw new WorkflowError("Add a short urgency note so the urgent contacts know what happened.");
  return db.$transaction(async (tx) => {
    const { c, access } = await lockCase(user, caseId, tx);
    if (!c.isPotentiallySerious)
      throw new WorkflowError("Only potentially serious reports can be escalated. Tick a seriousness criterion first.");
    if (!access.escalate) {
      const raised = await tx.urgentEscalation.findFirst({
        where: { caseId: c.id, closedAt: null, raisedById: user.id, note: text.slice(0, 2000) },
        select: { id: true },
      });
      if (raised) return raised; // sent again because the reply was lost
      throw new WorkflowError("This report already has an open escalation or cannot be escalated.");
    }
    const escalation = await tx.urgentEscalation.create({
      data: { caseId: c.id, raisedById: user.id, note: text.slice(0, 2000), snapshot: json(buildCaseSnapshot(c)) },
      select: { id: true },
    });
    await writeAudit(
      { institutionId: user.institutionId, actorId: user.id, caseId: c.id, action: "ESCALATION_RAISED" },
      tx,
    );
    return escalation;
  });
}

export async function updateProfile(
  user: CurrentUser,
  input: { name: string; occupation: string; address: string; pin: string; phone: string },
) {
  const clean = (v: string, max: number) => v.trim().slice(0, max) || null;
  const name = input.name.trim();
  if (name.length < 2) throw new WorkflowError("Enter your name.");
  if (input.pin.trim() && !/^\d{6}$/.test(input.pin.trim())) throw new WorkflowError("PIN code must be 6 digits.");
  await db.user.update({
    where: { id: user.id },
    data: {
      name: name.slice(0, 120),
      occupation: clean(input.occupation, 120),
      address: clean(input.address, 300),
      pin: clean(input.pin, 6),
      phone: clean(input.phone, 30),
    },
  });
  await writeAudit({ institutionId: user.institutionId, actorId: user.id, action: "PROFILE_UPDATED" });
}
