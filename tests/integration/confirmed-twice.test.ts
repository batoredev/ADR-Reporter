// Use a disposable local PostgreSQL test database seeded with fictional demo data.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FILL_TRIES } from "@/lib/domain/report-chat";
import { db } from "@/server/db";
import { createDraft, saveDraft } from "@/server/workflow/cases";
import { processChatJob, uploadChatBatch } from "@/server/workflow/chat-documents";
import { confirmDocumentBelongs, getReportChat } from "@/server/workflow/report-chat";
import { form } from "../fixtures/form";
import { hasTestDb, userFor } from "./helpers";

/** A second tap, or the same request sent again on a weak line, is no new decision. */
describe.skipIf(!hasTestDb)("a document confirmed twice", () => {
  beforeEach(() => {
    vi.stubEnv("AI_PROVIDER", "fixture");
    vi.stubEnv("LEARN_FROM_REPORTS", "off");
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(() => db.$disconnect());

  async function held() {
    const user = await userFor("pharmacist@demo.test");
    const { id } = await createDraft(user);
    await saveDraft(user, id, 0, form({ patientInitials: "Z.Z.", ageValue: "", suspectedMedicines: [] }));
    const name = "fictional-prescription-clean.png";
    const photo = new File([await readFile(`samples/prescriptions/${name}`)], name, { type: "image/png" });
    await uploadChatBatch(user, id, randomUUID(), [photo]);
    await processChatJob(id, user);
    const note = (await getReportChat(user, id)).summary.attention.find((n) => n.kind === "HELD");
    return { user, id, documentId: note!.documentId! };
  }
  const told = async (caseId: string) =>
    (await db.reportChatMessage.findMany({ where: { chat: { caseId } } })).filter((m) =>
      m.content.startsWith("You confirmed that"),
    ).length;
  const audited = (caseId: string) => db.auditLog.count({ where: { caseId, action: "CHAT_DOCUMENT_CONFIRMED" } });

  it.each(["one after the other", "at the same moment"])("is told and recorded once: %s", async (when) => {
    const { user, id, documentId } = await held();
    const confirm = () => confirmDocumentBelongs(user, id, documentId);
    if (when === "at the same moment") await Promise.all([confirm(), confirm()]);
    else for (let i = 0; i < 2; i++) await confirm();
    expect([await told(id), await audited(id)]).toEqual([1, 1]);
    expect((await getReportChat(user, id)).summary.attention.some((n) => n.kind === "HELD")).toBe(false);
  });

  it("does not start the failed tries over", async () => {
    const { user, id, documentId } = await held();
    await confirmDocumentBelongs(user, id, documentId);
    await db.$executeRaw`UPDATE "ReportChat" SET state=jsonb_set(state,'{unfilled}',${String(FILL_TRIES)}::jsonb) WHERE "caseId"=${id}`;
    await confirmDocumentBelongs(user, id, documentId);
    const { state } = await db.reportChat.findUniqueOrThrow({ where: { caseId: id } });
    expect((state as { unfilled?: number }).unfilled).toBe(FILL_TRIES);
  });
});
