// The actions users take, as API calls. Each returns an ActionResult so forms can
// show a refusal (for example "Already taken up by ...") instead of failing.
import type { ActionResult } from "@/lib/action-result";
import type { CaseFormValues } from "@/lib/domain/case-form";
import type { PatientState } from "@/lib/domain/patient-state";
import type { SaveResult } from "@/server/workflow/cases";
import type { ExtractionView } from "@/server/workflow/extraction";
import type { ConsistencyResult, NarrativeDraft } from "@/server/workflow/ai-assist";
import type { AiHistory, FindingDecision } from "@/lib/domain/ai-history";
import type { GuidedSuggestions } from "@/server/workflow/guided";
import type { ReportChatView } from "@/server/workflow/report-chat";
import { ApiError, apiGet, apiSend } from "./client";

async function result<T>(call: Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await call };
  } catch (error) {
    if (!(error instanceof ApiError)) return { ok: false, error: "Something went wrong. Please try again." };
    // No reply at all, or one from a gateway that gave up waiting for the server.
    const unanswered = error.status === 0 || error.status >= 502;
    return { ok: false, error: error.message, ...(unanswered ? { unanswered: true as const } : {}) };
  }
}

type Values = Record<string, string>;
const id = (value: string) => encodeURIComponent(value);
const post = <T = null>(path: string, body?: unknown) => result(apiSend<T>("POST", path, body ?? {}));

export interface UploadedDocumentView {
  id: string;
  name: string;
  mimeType: string;
  uploadedAt: string;
}

export const actions = {
  login: (email: string, password: string) =>
    result(apiSend<{ token: string; expiresAt: Date }>("POST", "/auth/login", { email, password })),
  logout: () => post("/auth/logout"),
  updateProfile: (values: Values) => result(apiSend<null>("PUT", "/profile", values)),

  /** The same `requestId` again opens the report the first try started. */
  createDraft: (requestId: string) => post<{ id: string }>("/cases", { requestId }),
  /** `save` stays the same, with a higher `attempt`, until a save is confirmed. */
  saveDraft: (caseId: string, lockVersion: number, values: CaseFormValues, save: { id: string; attempt: number }) =>
    result(apiSend<SaveResult>("PUT", `/cases/${id(caseId)}/draft`, { lockVersion, values, save })),
  draftVersion: (caseId: string) => result(apiGet<{ lockVersion: number }>(`/cases/${id(caseId)}/edit`)),
  submit: (
    caseId: string,
    input: { lockVersion: number; declaration: boolean; patient: PatientState; responseNote: string },
  ) => post<{ versionNo: number }>(`/cases/${id(caseId)}/submit`, input),
  escalate: (caseId: string, note: string) => post<{ id: string }>(`/cases/${id(caseId)}/escalate`, { note }),
  startChat: (caseId: string) => post(`/cases/${id(caseId)}/chat/start`),
  chat: (caseId: string) => result(apiGet<ReportChatView>(`/cases/${id(caseId)}/chat`)),
  chatMessage: (caseId: string, input: unknown) => post<ReportChatView>(`/cases/${id(caseId)}/chat/messages`, input),
  chatUndoPair: (caseId: string, input: { id: string; revision: number; lockVersion: number }) =>
    post<ReportChatView>(`/cases/${id(caseId)}/chat/undo-pair`, input),
  chatSkipOptional: (caseId: string) => post<ReportChatView>(`/cases/${id(caseId)}/chat/skip-optional`),
  chatWriteDescription: (caseId: string) => post<ReportChatView>(`/cases/${id(caseId)}/chat/write-description`),
  chatDocumentBelongs: (caseId: string, documentId: string) =>
    post<ReportChatView>(`/cases/${id(caseId)}/chat/documents/${id(documentId)}/belongs`),
  chatSkipDocument: (caseId: string, documentId: string) =>
    post<ReportChatView>(`/cases/${id(caseId)}/chat/documents/${id(documentId)}/skip`),
  chatUpload: (caseId: string, form: FormData) =>
    result(apiSend<{ batchId: string; refused?: string[] }>("POST", `/cases/${id(caseId)}/chat/uploads`, form)),
  chatPage: (caseId: string, documentId: string, pageNumber: number, form: FormData) =>
    result(apiSend("POST", `/cases/${id(caseId)}/chat/documents/${id(documentId)}/pages/${pageNumber}`, form)),
  /** This browser could not turn the PDF into pictures. Its waiting pages are given up, so the questions go on. */
  chatPdfNotPrepared: (caseId: string, documentId: string) =>
    post<{ pages: number }>(`/cases/${id(caseId)}/chat/documents/${id(documentId)}/not-prepared`),
  chatProcess: (caseId: string) => post<{ processed: boolean; capped?: boolean }>(`/cases/${id(caseId)}/chat/process`),
  chatRetryJob: (caseId: string, jobId: string) => post(`/cases/${id(caseId)}/chat/jobs/${id(jobId)}/retry`),

  uploadDocument: (caseId: string, form: FormData) =>
    result(apiSend<UploadedDocumentView>("POST", `/cases/${id(caseId)}/documents`, form)),
  runExtraction: (caseId: string, documentId: string) =>
    post<ExtractionView>(`/cases/${id(caseId)}/documents/${id(documentId)}/extract`),
  pendingExtractions: (caseId: string) =>
    result(apiGet<{ id: string; document: { originalName: string } }[]>(`/cases/${id(caseId)}/extractions`)),
  extraction: (caseId: string, runId: string) =>
    result(apiGet<ExtractionView>(`/cases/${id(caseId)}/extractions/${id(runId)}`)),
  discardExtraction: (caseId: string, runId: string) => post(`/cases/${id(caseId)}/extractions/${id(runId)}/discard`),
  applyExtraction: (caseId: string, runId: string, input: unknown) =>
    post<{ added: number; filled: number; investigationsAdded: number }>(
      `/cases/${id(caseId)}/extractions/${id(runId)}/apply`,
      input,
    ),
  draftNarrative: (caseId: string, notes: string, useReport: boolean) =>
    post<NarrativeDraft>(`/cases/${id(caseId)}/narrative`, { notes, useReport }),
  aiHistory: (caseId: string) => result(apiGet<AiHistory>(`/cases/${id(caseId)}/ai-history`)),
  guidedFollowups: (caseId: string) => post<GuidedSuggestions>(`/cases/${id(caseId)}/guided/followups`),
  saveGuidedStep: (caseId: string, stepId: string) => post(`/cases/${id(caseId)}/guided/step`, { stepId }),
  discardNarrative: (caseId: string, draftId: string) => post(`/cases/${id(caseId)}/narrative/${id(draftId)}/discard`),
  useNarrative: (
    caseId: string,
    draftId: string,
    input: { text: string; mode: "replace" | "append"; lockVersion: number; verified: boolean },
  ) => post<{ lockVersion: number }>(`/cases/${id(caseId)}/narrative/${id(draftId)}/use`, input),
  checkWithAi: (caseId: string) => post<ConsistencyResult>(`/cases/${id(caseId)}/ai-check`),
  keepFinding: (caseId: string, checkId: string, index: number, reason: string, decision: FindingDecision = "KEPT") =>
    post<null>(`/cases/${id(caseId)}/ai-check/${id(checkId)}/keep`, { index, reason, decision }),

  claim: (caseId: string) => post(`/cases/${id(caseId)}/claim`),
  followup: (caseId: string, versionNo: number, values: Values) =>
    post(`/cases/${id(caseId)}/followup`, { ...values, versionNo }),
  markNoticeRead: (caseId: string, noticeId: string) => post(`/cases/${id(caseId)}/notices/${id(noticeId)}/read`),
  resume: (caseId: string) => post(`/cases/${id(caseId)}/resume`),
  release: (caseId: string, values: Values) => post(`/cases/${id(caseId)}/release`, values),
  reassign: (caseId: string, values: Values) => post(`/cases/${id(caseId)}/reassign`, values),
  evidenceCheck: (caseId: string, versionNo: number, fieldPath: string, documentId: string, checked: boolean) =>
    post(`/cases/${id(caseId)}/evidence-check`, { versionNo, fieldPath, documentId, checked }),
  checklist: (
    caseId: string,
    versionNo: number,
    input: { item: string; outcome: "VERIFIED" | "VERIFIED_WITH_EXCEPTION" | "CLEAR"; exceptionReason?: string },
  ) => post(`/cases/${id(caseId)}/checklist`, { ...input, versionNo }),
  comment: (caseId: string, input: { kind: "NOTE" | "ISSUE"; body: string; fieldPath?: string }) =>
    post(`/cases/${id(caseId)}/comments`, input),
  closeIssue: (caseId: string, commentId: string, values: Values) =>
    post(`/cases/${id(caseId)}/comments/${id(commentId)}/close`, values),
  approve: (caseId: string, versionNo: number) =>
    post<{ versionNo: number }>(`/cases/${id(caseId)}/approve`, { versionNo }),
  returnCase: (caseId: string, versionNo: number, values: Values) =>
    post(`/cases/${id(caseId)}/return`, { ...values, versionNo }),

  acknowledgeEscalation: (escalationId: string) => post(`/escalations/${id(escalationId)}/acknowledge`),
  closeEscalation: (escalationId: string, values: Values) => post(`/escalations/${id(escalationId)}/close`, values),
  urgentNotification: (escalationId: string, values: Values) => post(`/escalations/${id(escalationId)}/notify`, values),

  recordSubmission: (caseId: string, values: Values) => post(`/cases/${id(caseId)}/submissions`, values),
  recordAcknowledgement: (submissionId: string, values: Values) =>
    post(`/submissions/${id(submissionId)}/acknowledge`, values),
};
