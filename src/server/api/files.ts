import "server-only";
import { createHash } from "node:crypto";
import { writeAudit } from "@/server/audit";
import { buildCaseSnapshot, type CaseSnapshot } from "@/lib/domain/snapshot";
import { isDemoMode } from "@/lib/demo";
import { todayInAppZone } from "@/lib/format";
import type { CurrentUser } from "@/server/auth/current-user";
import { db } from "@/server/db";
import { ddmmyyyy, generatePvpiPdf } from "@/server/pdf/pvpi-form";
import { readStoredFile } from "@/server/storage";
import { documentsLeftOut, loadCase } from "@/server/workflow/cases";
import { WorkflowError } from "@/server/workflow/errors";
import { file } from "./http";

/**
 * The PvPI form for a case.
 * - version  that version: the frozen approved PDF if approved, otherwise generated from its snapshot (draft)
 * - none     the reporter's live draft while editing, otherwise the latest version
 */
export async function casePdf(user: CurrentUser, caseId: string, requested: string | null) {
  if (requested !== null && (!/^[1-9]\d{0,9}$/.test(requested) || Number(requested) > 2147483647))
    throw new WorkflowError("Version not found.", "NOT_FOUND");
  const { c, access } = await loadCase(user, caseId);
  const today = todayInAppZone();
  const common = { caseNumber: c.caseNumber, generatedOn: ddmmyyyy(today), fictional: isDemoMode() };
  const pdf = async (bytes: Uint8Array, name: string, versionNo: number | null = null) => {
    const response = file(bytes, "application/pdf", name);
    await writeAudit({
      institutionId: user.institutionId,
      actorId: user.id,
      caseId: c.id,
      action: "PDF_ACCESSED",
      details: { versionNo, sha256: createHash("sha256").update(bytes).digest("hex") },
    });
    return response;
  };

  if (!requested && access.edit) {
    const profile = await db.user.findUniqueOrThrow({ where: { id: c.reporterId } });
    const live = buildCaseSnapshot(c);
    const preview: CaseSnapshot = {
      ...live,
      reporter: {
        name: profile.name,
        address: profile.address,
        pin: profile.pin,
        email: profile.email,
        phone: profile.phone,
        occupation: profile.occupation,
        reportDate: today,
      },
    };
    const result = await generatePvpiPdf(preview, { ...common, mode: "draft", versionLabel: "draft preview" });
    return pdf(result.bytes, `${c.caseNumber}-draft-preview.pdf`);
  }

  const version = requested
    ? await db.caseVersion.findUnique({
        where: { caseId_versionNo: { caseId: c.id, versionNo: Number(requested) } },
      })
    : await db.caseVersion.findFirst({ where: { caseId: c.id }, orderBy: { versionNo: "desc" } });
  if (!version) {
    if (requested) throw new WorkflowError("Version not found.", "NOT_FOUND");
    const result = await generatePvpiPdf(buildCaseSnapshot(c), { ...common, mode: "draft", versionLabel: "draft" });
    return pdf(result.bytes, `${c.caseNumber}-draft.pdf`);
  }
  if (version.pdfStorageKey) {
    const bytes = await readStoredFile(version.pdfStorageKey);
    if (version.reason !== "APPROVED" || createHash("sha256").update(bytes).digest("hex") !== version.pdfSha256)
      throw new WorkflowError(
        "The saved PDF does not match the approved version. Contact the administrator.",
        "CONFLICT",
      );
    return pdf(bytes, `${c.caseNumber}-v${version.versionNo}-approved.pdf`, version.versionNo);
  }
  // Approved versions without a stored file (seeded demo data) are rebuilt from their frozen snapshot.
  const approved = version.reason === "APPROVED";
  if (approved && (!common.fictional || version.pdfSha256))
    throw new WorkflowError("The original approved PDF is unavailable. Contact the administrator.", "CONFLICT");
  const result = await generatePvpiPdf(version.snapshot as unknown as CaseSnapshot, {
    ...common,
    mode: approved ? "approved" : "draft",
    versionLabel: `v${version.versionNo}`,
  });
  return pdf(
    result.bytes,
    `${c.caseNumber}-v${version.versionNo}-${approved ? "approved" : "draft"}.pdf`,
    version.versionNo,
  );
}

/** An uploaded document, served only to people who may view the case. */
export async function caseDocument(user: CurrentUser, caseId: string, documentId: string) {
  const { c } = await loadCase(user, caseId);
  const doc = await db.uploadedDocument.findFirst({ where: { id: documentId, caseId } });
  // A photo left out as another patient's is served only to the reporter who left it out.
  if (!doc || (user.id !== c.reporterId && (await documentsLeftOut(db, caseId)).has(doc.id)))
    throw new WorkflowError("Document not found.", "NOT_FOUND");
  const bytes = await readStoredFile(doc.storageKey);
  if (bytes.byteLength !== doc.sizeBytes || createHash("sha256").update(bytes).digest("hex") !== doc.sha256)
    throw new WorkflowError("The original document failed its integrity check. Contact the administrator.", "CONFLICT");
  const response = file(bytes, doc.mimeType, doc.originalName, {
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'",
  });
  await writeAudit({
    institutionId: user.institutionId,
    actorId: user.id,
    caseId: c.id,
    action: "DOCUMENT_ACCESSED",
    details: { documentId: doc.id, versionNo: c.currentVersion, sha256: doc.sha256, sizeBytes: doc.sizeBytes },
  });
  return response;
}
