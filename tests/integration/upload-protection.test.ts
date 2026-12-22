import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
import { afterAll, describe, expect, it, vi } from "vitest";
import { db } from "@/server/db";
import { createDraft } from "@/server/workflow/cases";
import { uploadChatBatch, uploadPdfPage } from "@/server/workflow/chat-documents";
import { uploadDocument } from "@/server/workflow/extraction";
import { hasTestDb, userFor } from "./helpers";

// The audit write can be made to fail, to show that an upload is saved whole or not at all.
const failAudit = vi.hoisted(() => ({ on: false }));
vi.mock("@/server/audit", async (original) => {
  const real = await original<typeof import("@/server/audit")>();
  return {
    ...real,
    writeAudit: (...args: Parameters<typeof real.writeAudit>) => {
      if (failAudit.on) throw new Error("audit store unavailable");
      return real.writeAudit(...args);
    },
  };
});

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
// Each file is new to the database, also when the tests run again on the same one: stored files are kept by content.
async function photo() {
  const bytes = await readFile("samples/prescriptions/fictional-prescription-scan.jpg");
  return new Uint8Array([...bytes, ...new TextEncoder().encode(randomUUID())]);
}
async function pdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage();
  doc.setTitle(`pages-${pages}-${randomUUID()}`);
  return new Uint8Array(await doc.save());
}
async function setup() {
  const user = await userFor("pharmacist@demo.test");
  return { user, id: (await createDraft(user)).id };
}
/** Everything an upload leaves behind for these bytes: stored file, document row, audit entry. */
async function traces(caseId: string, bytes: Uint8Array) {
  const [files, docs, audits] = await Promise.all([
    db.storedFile.count({ where: { sha256: sha(bytes) } }),
    db.uploadedDocument.count({ where: { caseId, sha256: sha(bytes) } }),
    db.auditLog.count({ where: { caseId, action: "DOCUMENT_UPLOADED" } }),
  ]);
  return { files, docs, audits };
}

describe.skipIf(!hasTestDb)("uploads are checked the same way and saved whole", () => {
  afterAll(() => db.$disconnect());

  it("the report form refuses what the chat refuses, and stores nothing for it", async () => {
    const { user, id } = await setup();
    const good = await photo();
    const cut = good.slice(0, good.length >> 1);
    const long = await pdf(21);
    const broken = new TextEncoder().encode("%PDF-1.7 nothing else");
    const cases: [Uint8Array, string, string][] = [
      [cut, "strip.jpg", "strip.jpg is incomplete or damaged. Choose the photo again or take a new one."],
      [long, "long.pdf", "long.pdf has more than 20 pages. Split it into smaller files."],
      [broken, "broken.pdf", "broken.pdf: this PDF cannot be read. Remove its password or use clear photos."],
    ];
    for (const [bytes, name, message] of cases) {
      await expect(uploadDocument(user, id, new File([new Uint8Array(bytes)], name))).rejects.toThrow(message);
      expect(await traces(id, bytes)).toEqual({ files: 0, docs: 0, audits: 0 });
    }
  }, 30_000);

  it("the report form records how many pages a PDF has", async () => {
    const { user, id } = await setup();
    const bytes = await pdf(3);
    const saved = await uploadDocument(user, id, new File([bytes], "three.pdf"));
    const doc = await db.uploadedDocument.findUniqueOrThrow({ where: { id: saved.id } });
    expect(doc.pageCount).toBe(3);
    expect(await traces(id, bytes)).toEqual({ files: 1, docs: 1, audits: 1 });
  }, 30_000);

  it("the report form leaves no stored file or document behind when the audit cannot be written", async () => {
    const { user, id } = await setup();
    const bytes = await photo();
    failAudit.on = true;
    try {
      await expect(uploadDocument(user, id, new File([bytes], "rx.jpg"))).rejects.toThrow("audit store unavailable");
    } finally {
      failAudit.on = false;
    }
    expect(await traces(id, bytes)).toEqual({ files: 0, docs: 0, audits: 0 });
    // Sent again once the audit works, it is saved once.
    await uploadDocument(user, id, new File([bytes], "rx.jpg"));
    expect(await traces(id, bytes)).toEqual({ files: 1, docs: 1, audits: 1 });
  }, 30_000);

  it("the chat keeps the good photos and names a photo cut off on the way", async () => {
    const { user, id } = await setup();
    const good = await photo();
    const other = await photo();
    const cut = other.slice(0, other.length - 400);
    const sent = await uploadChatBatch(user, id, randomUUID(), [
      new File([good], "box.jpg"),
      new File([cut], "strip.jpg"),
    ]);
    expect(sent.refused).toEqual(["strip.jpg is incomplete or damaged. Choose the photo again or take a new one."]);
    expect(await db.uploadedDocument.count({ where: { caseId: id } })).toBe(1);
    expect((await traces(id, cut)).files).toBe(0);
  }, 30_000);

  it("a PDF page prepared by the browser is refused when cut off, and the page keeps waiting", async () => {
    const { user, id } = await setup();
    await uploadChatBatch(user, id, randomUUID(), [new File([await pdf(1)], "rx.pdf")]);
    const doc = await db.uploadedDocument.findFirstOrThrow({ where: { caseId: id } });
    const page = await photo();
    await expect(
      uploadPdfPage(user, id, doc.id, 1, new File([page.slice(0, page.length - 400)], "p1.jpg")),
    ).rejects.toThrow("This prepared page is incomplete or damaged. Open the PDF again to prepare it.");
    expect(await db.documentPage.count({ where: { documentId: doc.id } })).toBe(0);
    const job = await db.documentExtractionJob.findFirstOrThrow({ where: { documentId: doc.id } });
    expect(job.status).toBe("WAITING_PAGES");
    // The whole page is taken.
    await uploadPdfPage(user, id, doc.id, 1, new File([page], "p1.jpg"));
    expect(await db.documentPage.count({ where: { documentId: doc.id } })).toBe(1);
  }, 30_000);
});
