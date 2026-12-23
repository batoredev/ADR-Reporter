import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { caseDocument } from "@/server/api/files";
import { saveFile } from "@/server/storage";
import { createDraft, saveDraft, submitCase, loadCase } from "@/server/workflow/cases";
import { claimCase, recordEvidenceCheck } from "@/server/workflow/review";
import { confirmAutoFilledDetails } from "@/server/workflow/report-summary";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

async function setup() {
  const reporter = await userFor("pharmacist@demo.test");
  const { id } = await createDraft(reporter);
  await saveDraft(reporter, id, 0, form());
  const { c } = await loadCase(reporter, id);
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const file = await saveFile("uploads", "png", bytes);
  const doc = await db.uploadedDocument.create({
    data: {
      caseId: id,
      uploadedById: reporter.id,
      originalName: "fictional-" + randomUUID() + ".png",
      mimeType: "image/png",
      sizeBytes: bytes.length,
      sha256: file.sha256,
      storageKey: file.key,
    },
  });
  const p = await db.fieldProvenance.create({
    data: {
      caseId: id,
      fieldPath: "reactionTerms",
      source: "DOCUMENT_EXTRACTED",
      documentId: doc.id,
    },
  });
  return { id, reporter, c, doc, p };
}

describe.skipIf(!hasTestDb)("report declaration and individual source checks", () => {
  afterAll(() => db.$disconnect());
  it("keeps a single submission separate from a version-specific source check and withdrawal", async () => {
    const { id, reporter, c, doc, p } = await setup();
    const reviewer = await userFor("hod@demo.test");
    await expect(submitCase(reporter, id, { lockVersion: c.lockVersion, declaration: false })).rejects.toThrow(
      /declaration/,
    );
    await submitCase(reporter, id, { lockVersion: c.lockVersion, declaration: true });
    const audit = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action: "REPORT_DECLARATION_RECORDED" } });
    expect(audit).toMatchObject({
      actorId: reporter.id,
      details: { versionNo: 1, scope: "WHOLE_REPORT", provenanceIds: [p.id] },
    });
    expect(JSON.stringify(audit.details)).not.toContain(doc.originalName);
    await claimCase(reviewer, id);
    await expect(recordEvidenceCheck(reporter, id, 1, p.fieldPath, doc.id, true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(recordEvidenceCheck(reviewer, id, 2, p.fieldPath, doc.id, true)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await expect(recordEvidenceCheck(reviewer, id, 1, p.fieldPath, "other", true)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await db.auditLog.count({ where: { caseId: id, action: "EVIDENCE_CHECKED" } })).toBe(0);
    await caseDocument(reviewer, id, doc.id);
    const access = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action: "DOCUMENT_ACCESSED" } });
    expect(access.details).toMatchObject({ versionNo: 1, sha256: doc.sha256, sizeBytes: doc.sizeBytes });
    expect(JSON.stringify(access.details)).not.toContain(doc.originalName);
    for (const checked of [true, false]) await recordEvidenceCheck(reviewer, id, 1, p.fieldPath, doc.id, checked);
    for (const action of ["EVIDENCE_CHECKED", "EVIDENCE_CHECK_WITHDRAWN", "DOCUMENT_ACCESSED"]) {
      const log = await db.auditLog.findFirstOrThrow({ where: { caseId: id, action } });
      expect(log).toMatchObject({ actorId: reviewer.id, details: { documentId: doc.id } });
    }
  });
  it("omits a provisional suspect from the declaration and rejects a changed source file", async () => {
    const { id, reporter, c, doc } = await setup();
    const rowId = c.suspectedMedicines[0].id;
    const state = {
      inferredSuspect: "medicine:test",
      entities: { "medicine:test": { list: "suspectedMedicines", rowId } },
    };
    await db.reportChat.upsert({ where: { caseId: id }, create: { caseId: id, state }, update: { state } });
    const provisional = await db.fieldProvenance.create({
      data: {
        caseId: id,
        fieldPath: "suspectedMedicines." + rowId + ".name",
        source: "DOCUMENT_EXTRACTED",
        documentId: doc.id,
      },
    });
    await db.$transaction((tx) => confirmAutoFilledDetails(tx, reporter, id));
    expect((await db.fieldProvenance.findUniqueOrThrow({ where: { id: provisional.id } })).verifiedById).toBeNull();
    await db.uploadedDocument.update({ where: { id: doc.id }, data: { sha256: "0".repeat(64) } });
    await expect(caseDocument(reporter, id, doc.id)).rejects.toThrow(/integrity/);
    expect(await db.auditLog.count({ where: { caseId: id, action: "DOCUMENT_ACCESSED" } })).toBe(0);
  });
});
