// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { createDraft } from "@/server/workflow/cases";
import { pdfNotPrepared, processChatJob, uploadChatBatch, uploadPdfPage } from "@/server/workflow/chat-documents";
import { hasTestDb, userFor } from "./helpers";

/**
 * The browser turns a PDF into pictures. With the same report open on a phone and on a computer both do so, and each
 * draws a page a little differently.
 */
describe.skipIf(!hasTestDb)("a PDF prepared by two devices at once (PK-06)", () => {
  let user: CurrentUser;
  beforeEach(async () => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
    user = await userFor("pharmacist@demo.test");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  let shade = 0;
  async function drawn() {
    const background = { r: ++shade, g: 200, b: 90 };
    const bytes = await sharp({ create: { width: 600, height: 800, channels: 3, background } })
      .jpeg()
      .toBuffer();
    return new File([new Uint8Array(bytes)], "page.jpg", { type: "image/jpeg" });
  }
  async function report(pageCount: number) {
    const { id } = await createDraft(user);
    const pdf = await PDFDocument.create();
    for (let i = 1; i <= pageCount; i++) pdf.addPage().drawText(`Fictional page ${i} ${randomUUID()}`);
    const file = new File([new Uint8Array(await pdf.save())], "scan.pdf", { type: "application/pdf" });
    await uploadChatBatch(user, id, randomUUID(), [file]);
    const { id: documentId } = await db.uploadedDocument.findFirstOrThrow({ where: { caseId: id } });
    return { id, documentId };
  }
  const pages = async (documentId: string) =>
    (await db.documentExtractionJob.findMany({ where: { documentId }, orderBy: { pageNumber: "asc" } })).map(
      (j) => j.status,
    );

  it("keeps the page that came first and does not refuse the other device", async () => {
    const { id, documentId } = await report(2);
    await uploadPdfPage(user, id, documentId, 1, await drawn());
    const [kept] = await db.documentPage.findMany({ where: { documentId } });
    expect(await uploadPdfPage(user, id, documentId, 1, await drawn())).toEqual({ saved: true });
    expect(await db.documentPage.findMany({ where: { documentId } })).toEqual([kept]);
    expect(await pages(documentId)).toEqual(["QUEUED", "WAITING_PAGES"]);
  });

  it("reads the pages one device prepares although the other device could not open the PDF", async () => {
    const { id, documentId } = await report(2);
    await uploadPdfPage(user, id, documentId, 1, await drawn());
    await pdfNotPrepared(user, id, documentId);
    expect(await pages(documentId)).toEqual(["QUEUED", "FAILED"]);
    await uploadPdfPage(user, id, documentId, 2, await drawn());
    for (let i = 0; i < 2; i++) await processChatJob(id, user);
    expect(await pages(documentId)).toEqual(["SUCCEEDED", "SUCCEEDED"]);
  });

  it("does not take a page for another document, or one the PDF does not have", async () => {
    const [a, b] = [await report(1), await report(1)];
    await expect(uploadPdfPage(user, a.id, b.documentId, 1, await drawn())).rejects.toThrow(/not found/);
    await expect(uploadPdfPage(user, a.id, a.documentId, 2, await drawn())).rejects.toThrow(/not found/);
  });

  it("does not read a page of a file the reporter skipped", async () => {
    const { id, documentId } = await report(1);
    const { skipChatDocument } = await import("@/server/workflow/report-chat");
    await skipChatDocument(user, id, documentId);
    await uploadPdfPage(user, id, documentId, 1, await drawn()).catch(() => undefined);
    await processChatJob(id, user);
    expect(await pages(documentId)).toEqual(["FAILED"]);
  });
});
