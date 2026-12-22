import "server-only";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { PAGE_MESSAGES, unreadPagesMessage } from "@/lib/domain/page-messages";
import { MAX_READ_ATTEMPTS, UPLOAD_LIMITS } from "@/lib/domain/report-chat";
import { toolError } from "@/lib/api/tool-error";
import { db } from "@/server/db";
import type { ReadingFailure } from "@/server/ai/provider";
import { saveFile, sniffType, readStoredFile } from "@/server/storage";
import { activeUserById, type CurrentUser } from "@/server/auth/current-user";
import { writeAudit } from "@/server/audit";
import { lockCase, loadCase } from "./cases";
import { ReadingFailedError, runExtraction } from "./extraction";
import { autoApply, describeFill, fillAfterReading } from "./report-chat";
import { WorkflowError } from "./errors";

const keySchema = z.string().uuid();
const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** Bound streamed uploads before multipart parsing, including requests without Content-Length. */
export async function limitedFormData(request: Request, maxBytes: number) {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new WorkflowError("The upload is too large.");
  const reader = request.body?.getReader();
  if (!reader) throw new WorkflowError("Choose files to upload.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new WorkflowError("The upload is too large.");
    }
    chunks.push(part.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    return await new Response(body, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new WorkflowError("The upload could not be read. Select your files again.");
  }
}

/** One file of an upload, ready to store. The reason a file cannot be used names it, so the reporter knows which one. */
async function checkFile(file: File) {
  if (!file.size) throw new WorkflowError(`${file.name} is empty.`);
  if (file.size > UPLOAD_LIMITS.fileBytes) throw new WorkflowError(`${file.name} is larger than 10 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffType(bytes);
  if (!type) throw new WorkflowError(`${file.name} cannot be used. Add a JPG or PNG photo, or a PDF.`);
  let pageCount = 1;
  if (type.extension === "pdf") {
    try {
      pageCount = (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
    } catch {
      throw new WorkflowError(`${file.name}: this PDF cannot be read. Remove its password or use clear photos.`);
    }
    if (!pageCount) throw new WorkflowError(`${file.name} has no pages.`);
    if (pageCount > UPLOAD_LIMITS.pagesPerPdf)
      throw new WorkflowError(`${file.name} has more than 20 pages. Split it into smaller files.`);
  }
  const name = file.name.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || `document.${type.extension}`;
  return { bytes, type, pageCount, hash: digest(bytes), name };
}

/**
 * Originals are stored atomically. PDF page preparation can resume independently. A file that cannot be used does not
 * hold back the others: `refused` says which and why.
 */
export async function uploadChatBatch(user: CurrentUser, caseId: string, requestId: string, files: File[]) {
  if (!keySchema.safeParse(requestId).success) throw new WorkflowError("Start a new upload and try again.");
  if (!files.length || files.length > UPLOAD_LIMITS.files) throw new WorkflowError("Choose between 1 and 20 files.");
  const totalBytes = files.reduce((n, f) => n + f.size, 0);
  if (totalBytes > UPLOAD_LIMITS.batchBytes) throw new WorkflowError("The batch is larger than 50 MB.");
  const { access } = await loadCase(user, caseId);
  if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "FORBIDDEN");
  const prepared: Awaited<ReturnType<typeof checkFile>>[] = [];
  const refused: string[] = [];
  for (const file of files) {
    try {
      prepared.push(await checkFile(file));
    } catch (error) {
      if (!(error instanceof WorkflowError)) throw error;
      refused.push(error.message);
    }
  }
  if (!prepared.length) throw new WorkflowError(refused.join(" "));
  if (prepared.reduce((n, f) => n + f.pageCount, 0) > UPLOAD_LIMITS.pagesPerBatch)
    throw new WorkflowError("Split batches longer than 100 pages into smaller batches.");
  const manifest = prepared.map((f) => f.hash);
  return db.$transaction(
    async (tx) => {
      const { c, access } = await lockCase(user, caseId, tx);
      if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "CONFLICT");
      const chat = await tx.reportChat.upsert({ where: { caseId }, create: { caseId }, update: {} });
      const existing = await tx.reportUploadBatch.findUnique({
        where: { chatId_requestId: { chatId: chat.id, requestId } },
      });
      if (existing) {
        if (JSON.stringify(existing.manifest) !== JSON.stringify(manifest))
          throw new WorkflowError("This upload identifier was already used for other files.", "CONFLICT");
        return { batchId: existing.id, refused };
      }
      const batch = await tx.reportUploadBatch.create({ data: { chatId: chat.id, requestId, totalBytes, manifest } });
      for (const file of prepared) {
        let doc = await tx.uploadedDocument.findFirst({ where: { caseId, sha256: file.hash } });
        if (!doc) {
          const stored = await saveFile("uploads", file.type.extension, file.bytes, tx);
          doc = await tx.uploadedDocument.create({
            data: {
              caseId,
              uploadedById: user.id,
              originalName: file.name,
              mimeType: file.type.mimeType,
              sizeBytes: file.bytes.length,
              sha256: stored.sha256,
              storageKey: stored.key,
              pageCount: file.pageCount,
            },
          });
          await writeAudit(
            {
              institutionId: user.institutionId,
              actorId: user.id,
              caseId,
              action: "DOCUMENT_UPLOADED",
              details: { documentId: doc.id, name: doc.originalName, pages: file.pageCount, batchId: batch.id },
            },
            tx,
          );
        } else if (
          doc.pageCount !== file.pageCount &&
          !(await tx.documentExtractionJob.count({ where: { documentId: doc.id } }))
        ) {
          doc = await tx.uploadedDocument.update({ where: { id: doc.id }, data: { pageCount: file.pageCount } });
        }
        for (let pageNumber = 1; pageNumber <= doc.pageCount; pageNumber++) {
          const job = await tx.documentExtractionJob.upsert({
            where: { documentId_pageNumber: { documentId: doc.id, pageNumber } },
            create: {
              caseId: c.id,
              documentId: doc.id,
              pageNumber,
              requestedById: user.id,
              status: doc.mimeType === "application/pdf" ? "WAITING_PAGES" : "QUEUED",
            },
            update: {},
          });
          await tx.reportUploadBatchItem.upsert({
            where: { batchId_jobId: { batchId: batch.id, jobId: job.id } },
            create: { batchId: batch.id, jobId: job.id },
            update: {},
          });
        }
      }
      await tx.reportChat.update({ where: { id: chat.id }, data: { revision: { increment: 1 } } });
      return { batchId: batch.id, refused };
    },
    { timeout: 60_000 },
  );
}

/** Bring documents uploaded in the structured form into the same resumable workflow. */
export async function startReportChatDocuments(user: CurrentUser, caseId: string) {
  const { access } = await loadCase(user, caseId);
  if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "FORBIDDEN");
  const documents = await db.uploadedDocument.findMany({ where: { caseId, extractionJobs: { none: {} } } });
  for (const doc of documents) {
    try {
      const bytes = new Uint8Array(await readStoredFile(doc.storageKey));
      await uploadChatBatch(user, caseId, randomUUID(), [new File([bytes], doc.originalName, { type: doc.mimeType })]);
    } catch (error) {
      await db.documentExtractionJob.upsert({
        where: { documentId_pageNumber: { documentId: doc.id, pageNumber: 1 } },
        create: {
          caseId,
          documentId: doc.id,
          pageNumber: 1,
          requestedById: user.id,
          status: "FAILED",
          errorMessage: error instanceof WorkflowError ? toolError(error.message) : PAGE_MESSAGES.FAILED,
        },
        update: {},
      });
      await tellUnreadPages({ caseId, documentId: doc.id, requestedById: user.id });
    }
  }
  await autoApply(user, caseId).catch((error) => console.error("Filling the report failed", error));
  return { ready: true };
}

export async function uploadPdfPage(
  user: CurrentUser,
  caseId: string,
  documentId: string,
  pageNumber: number,
  file: File | null,
) {
  if (!file || !file.size || file.size > 2 * 1024 * 1024)
    throw new WorkflowError("Each prepared page must be smaller than 2 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (sniffType(bytes)?.mimeType !== "image/jpeg") throw new WorkflowError("A prepared page must be a JPEG image.");
  const hash = digest(bytes);
  return db.$transaction(
    async (tx) => {
      const { access } = await lockCase(user, caseId, tx);
      if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "FORBIDDEN");
      const doc = await tx.uploadedDocument.findFirst({
        where: { id: documentId, caseId, mimeType: "application/pdf" },
      });
      if (!doc || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.pageCount)
        throw new WorkflowError("This document page was not found.", "NOT_FOUND");
      const existing = await tx.documentPage.findUnique({
        where: { documentId_pageNumber: { documentId, pageNumber } },
      });
      if (existing) {
        if (existing.sha256 !== hash)
          throw new WorkflowError("This page has already been prepared. Reload to use the saved page.", "CONFLICT");
        return { saved: true };
      }
      const stored = await saveFile("uploads", "jpg", bytes, tx);
      await tx.documentPage.create({
        data: { documentId, pageNumber, storageKey: stored.key, sha256: stored.sha256, sizeBytes: bytes.length },
      });
      await tx.documentExtractionJob.updateMany({
        where: { documentId, pageNumber, status: "WAITING_PAGES" },
        data: { status: "QUEUED", nextAttemptAt: new Date() },
      });
      return { saved: true };
    },
    { timeout: 30_000 },
  );
}

export async function retryChatJob(user: CurrentUser, caseId: string, jobId: string) {
  return db.$transaction(async (tx) => {
    const { access } = await lockCase(user, caseId, tx);
    if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "FORBIDDEN");
    const job = await tx.documentExtractionJob.findFirst({
      where: { id: jobId, caseId, status: "FAILED" },
      select: {
        documentId: true,
        pageNumber: true,
        runId: true,
        errorMessage: true,
        document: { select: { mimeType: true } },
      },
    });
    if (!job) throw new WorkflowError("This page is already queued or complete.", "CONFLICT");
    // Read, then left out as another patient's: reading it again would bring it back into the report.
    if (job.runId && job.errorMessage === PAGE_MESSAGES.SKIPPED)
      throw new WorkflowError("This photo was left out as another patient's, so it is not read again.", "CONFLICT");
    const { documentId, pageNumber } = job;
    // A PDF page without its picture goes back to the browser, which prepares it; only then can it be read.
    const prepared =
      job.document.mimeType !== "application/pdf" ||
      (await tx.documentPage.count({ where: { documentId, pageNumber } })) > 0;
    await tx.documentExtractionJob.update({
      where: { id: jobId },
      data: {
        status: prepared ? "QUEUED" : "WAITING_PAGES",
        attempts: 0,
        nextAttemptAt: new Date(),
        errorMessage: null,
        leaseToken: null,
        leaseUntil: null,
      },
    });
    return { queued: true };
  });
}

/** The browser could not turn this PDF into pictures: the pages still waiting are given up, so the questions go on. */
export async function pdfNotPrepared(user: CurrentUser, caseId: string, documentId: string) {
  const { count } = await db.$transaction(async (tx) => {
    const { access } = await lockCase(user, caseId, tx);
    if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "FORBIDDEN");
    return tx.documentExtractionJob.updateMany({
      where: { caseId, documentId, status: "WAITING_PAGES" },
      data: { status: "FAILED", errorMessage: PAGE_MESSAGES.NOT_OPENED },
    });
  });
  if (count) await tellUnreadPages({ caseId, documentId, requestedById: user.id });
  return { pages: count };
}

/**
 * Says in the conversation which pages of a document could not be read: once, after its last page. What waited for
 * that page is completed at the same time (a report's only medicine is its suspected medicine).
 */
async function tellUnreadPages(page: { caseId: string; documentId: string; requestedById: string }) {
  try {
    const jobs = await db.documentExtractionJob.findMany({
      where: { documentId: page.documentId },
      include: { document: { select: { originalName: true, pageCount: true, mimeType: true } } },
    });
    if (jobs.some((j) => j.status !== "SUCCEEDED" && j.status !== "FAILED")) return;
    const chat = await db.reportChat.upsert({
      where: { caseId: page.caseId },
      create: { caseId: page.caseId },
      update: {},
    });
    const earlier = await db.reportChatMessage.findMany({
      where: { chatId: chat.id, role: "SYSTEM", requestId: { startsWith: "unread:" } },
      select: { metadata: true },
    });
    const told = new Set(earlier.flatMap((m) => (m.metadata as { pages?: string[] } | null)?.pages ?? []));
    // A page that fails again after a retry is told again: its time is part of what was told.
    const failure = (j: (typeof jobs)[number]) => `${j.id} ${j.updatedAt.toISOString()}`;
    const failed = jobs.filter(
      (j) => j.status === "FAILED" && j.errorMessage !== PAGE_MESSAGES.SKIPPED && !told.has(failure(j)),
    );
    if (!failed.length) return;
    const { originalName, pageCount, mimeType } = failed[0].document;
    const text = unreadPagesMessage({ name: originalName, pageCount, photo: mimeType !== "application/pdf" }, failed);
    const actor = await activeUserById(page.requestedById);
    const fill = actor ? await autoApply(actor, page.caseId) : null;
    const pages = failed.map(failure).sort();
    // Two pages that end at the same moment write the same message; it is kept once.
    await db.reportChatMessage.createMany({
      data: [
        {
          chatId: chat.id,
          requestId: `unread:${digest(pages.join("\n"))}`,
          role: "SYSTEM",
          content: fill ? describeFill(fill, text) : text,
          metadata: { pages },
        },
      ],
      skipDuplicates: true,
    });
  } catch (error) {
    console.error("Telling the reporter about an unread page failed", error);
  }
}

/** A claimed page is free again after this long without a sign of life from the server that reads it. */
const LEASE_MS = 90_000;
const SIGN_OF_LIFE_MS = 30_000;
const leaseEnd = () => new Date(Date.now() + LEASE_MS);

/** Tries before a page is given up: a photo that is not clear enough stays so, a busy service recovers. */
const TRIES: Record<ReadingFailure, number> = {
  UNREADABLE: 1,
  UNAVAILABLE: 1,
  STUCK: 2,
  TEMPORARY: MAX_READ_ATTEMPTS,
};

/**
 * Pages this server reads at the same time (AI_READS_AT_ONCE). The app's own reader (OLLAMA_TEXT_MODEL) has one
 * graphics card: pages sent together would wait for each other inside their time limits, so they take turns.
 */
function readsAtOnce() {
  const set = Math.floor(Number(process.env.AI_READS_AT_ONCE));
  return set > 0 ? set : process.env.OLLAMA_TEXT_MODEL?.trim() ? 1 : Infinity;
}
/** How long a request waits for its turn; after that the browser asks again. */
const TURN_WAIT_MS = 20_000;
const waiting: (() => void)[] = [];
let reading = 0;

async function takeTurn(): Promise<boolean> {
  if (reading < readsAtOnce()) {
    reading += 1;
    return true;
  }
  return new Promise((resolve) => {
    const start = () => {
      clearTimeout(timer);
      reading += 1;
      resolve(true);
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(start), 1);
      resolve(false);
    }, TURN_WAIT_MS);
    waiting.push(start);
  });
}
function endTurn() {
  reading -= 1;
  if (reading < readsAtOnce()) waiting.shift()?.();
}

/** Reads one page per call; SKIP LOCKED and a lease keep two workers off the same page. */
export async function processChatJob(caseId?: string, user?: CurrentUser) {
  if (user && caseId) {
    const { access } = await loadCase(user, caseId);
    if (!access.edit) throw new WorkflowError("This report can no longer be edited.", "FORBIDDEN");
  }
  if (!(await takeTurn())) return { processed: false };
  try {
    return await readNextPage(caseId);
  } finally {
    endTurn();
  }
}

async function readNextPage(caseId?: string) {
  const token = randomUUID();
  const now = new Date();
  const { job, givenUp } = await db.$transaction(async (tx) => {
    // A page whose reader stopped during its last try has to end; otherwise it would stay RUNNING for ever.
    const givenUp = await tx.documentExtractionJob.updateManyAndReturn({
      where: {
        ...(caseId ? { caseId } : {}),
        status: "RUNNING",
        leaseUntil: { lt: now },
        attempts: { gte: MAX_READ_ATTEMPTS },
      },
      data: { status: "FAILED", leaseUntil: null, leaseToken: null, errorMessage: PAGE_MESSAGES.FAILED },
      select: { caseId: true, documentId: true, requestedById: true },
    });
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT j.id FROM "DocumentExtractionJob" j JOIN "AdrCase" c ON c.id=j."caseId"
      WHERE (${caseId ?? null}::text IS NULL OR j."caseId"=${caseId ?? null}) AND c.status IN ('DRAFT','RETURNED') AND j.attempts<${MAX_READ_ATTEMPTS}
      AND ((j.status='QUEUED' AND j."nextAttemptAt"<=${now}) OR (j.status='RUNNING' AND j."leaseUntil"<${now}))
      ORDER BY j."createdAt",j."pageNumber" FOR UPDATE OF j SKIP LOCKED LIMIT 1`;
    const job = rows[0]
      ? await tx.documentExtractionJob.update({
          where: { id: rows[0].id },
          data: { status: "RUNNING", attempts: { increment: 1 }, leaseToken: token, leaseUntil: leaseEnd() },
          include: { document: { select: { mimeType: true, originalName: true, pageCount: true } } },
        })
      : null;
    return { job, givenUp };
  });
  for (const page of givenUp) await tellUnreadPages(page);
  if (!job) return { processed: false };

  const finish = (data: Prisma.DocumentExtractionJobUpdateManyMutationInput) =>
    db.documentExtractionJob.updateMany({
      where: { id: job.id, leaseToken: token, status: "RUNNING" },
      data: { ...data, leaseToken: null, leaseUntil: null },
    });
  // A reading can take minutes. The claim is renewed while it runs, so a slow reading keeps its page and a page whose
  // server stopped is free again soon.
  const signOfLife = setInterval(() => {
    db.documentExtractionJob
      .updateMany({ where: { id: job.id, leaseToken: token }, data: { leaseUntil: leaseEnd() } })
      .catch(() => undefined);
  }, SIGN_OF_LIFE_MS);
  try {
    const actor = await activeUserById(job.requestedById);
    if (!actor) throw new WorkflowError("The upload owner is no longer active.");
    const isPdf = job.document.mimeType === "application/pdf";
    const page = isPdf
      ? await db.documentPage.findUnique({
          where: { documentId_pageNumber: { documentId: job.documentId, pageNumber: job.pageNumber } },
        })
      : null;
    if (isPdf && !page) {
      // Queued without its picture (by an earlier version): the browser prepares it first.
      await finish({ status: "WAITING_PAGES", attempts: 0 });
      return { processed: true };
    }
    const run = await runExtraction(actor, job.caseId, job.documentId, {
      extended: true,
      ...(page
        ? { page: { bytes: new Uint8Array(await readStoredFile(page.storageKey)), pageNumber: job.pageNumber } }
        : {}),
    });
    const done = await finish({ status: "SUCCEEDED", runId: run.runId, errorMessage: null });
    // The details go straight into the report; the reporter confirms the whole report once before submitting.
    if (done.count)
      await fillAfterReading(
        actor,
        job.caseId,
        job.id,
        job.document.originalName,
        job.pageNumber,
        job.document.pageCount,
      ).catch((error) => console.error("Filling the report after reading failed", error));
  } catch (error) {
    if (!(error instanceof WorkflowError)) console.error("Reading a page failed", error);
    const reason = error instanceof ReadingFailedError ? error.reason : "TEMPORARY";
    await finish(
      job.attempts < TRIES[reason]
        ? {
            status: "QUEUED",
            // 20 s, 40 s, 60 s, 80 s: long enough for a busy service to recover.
            nextAttemptAt: new Date(Date.now() + job.attempts * 20_000),
            errorMessage: PAGE_MESSAGES.RETRYING,
          }
        : {
            status: "FAILED",
            errorMessage:
              reason === "UNREADABLE" || reason === "UNAVAILABLE" ? PAGE_MESSAGES[reason] : PAGE_MESSAGES.FAILED,
          },
    );
  } finally {
    clearInterval(signOfLife);
  }
  await tellUnreadPages(job);
  return { processed: true };
}

/** Pages read at the same time by one scheduled run (each claims its own page). */
const PARALLEL_READS = 3;

export async function processScheduledChatJob(request: Request) {
  const configured = process.env.CHAT_WORKER_SECRET ?? "";
  const supplied = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const a = Buffer.from(configured),
    b = Buffer.from(supplied);
  if (a.length < 32 || a.length !== b.length || !timingSafeEqual(a, b))
    throw new WorkflowError("Unauthorized.", "UNAUTHORIZED");
  const results = await Promise.all(Array.from({ length: PARALLEL_READS }, () => processChatJob()));
  return { processed: results.some((r) => r.processed), pages: results.filter((r) => r.processed).length };
}
