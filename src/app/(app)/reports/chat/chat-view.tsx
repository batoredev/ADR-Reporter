"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Camera, CheckCircle2, FileText, Loader2, Paperclip, Send } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { WorkspaceTabs, WorkspaceTabPanel } from "@/components/ui/workspace-tabs";
import { PageError, PageLoading } from "@/components/data/page-state";
import { FileLink } from "@/components/data/protected-file";
import { useRequireAccess } from "@/components/data/session";
import { ReportSoFar, ReviewNotes } from "@/components/report-chat/report-summary";
import { EscalateButton } from "@/components/case/escalate-button";
import { inputClass } from "@/components/report-form/fields";
import { actions } from "@/lib/api/actions";
import { ApiError, apiFile } from "@/lib/api/client";
import { toolError } from "@/lib/api/tool-error";
import { PdfNotReadable, PdfReaderNotLoaded, preparePdfPages } from "@/lib/api/prepare-pdf";
import { prepareFile, uploadBatches } from "@/lib/api/prepare-photo";
import { canReport } from "@/lib/domain/access";
import { PAGE_MESSAGES } from "@/lib/domain/page-messages";
import { UPLOAD_LIMITS } from "@/lib/domain/report-chat";
import { files, pages } from "@/lib/routes";
import type { ReportChatView } from "@/server/workflow/report-chat";

const signature = (files: File[]) => files.map((f) => `${f.name}:${f.size}:${f.lastModified}`).join("|");
/** How long the page waits before asking again when the reader is busy with other pages. */
const BUSY_PAUSE_MS = 10_000;

export function ChatReportView() {
  const allowed = useRequireAccess(canReport);
  const id = useSearchParams().get("id") ?? "";
  if (!allowed) return null;
  if (!id) return <PageError error={new ApiError("No report was chosen.", 404)} />;
  return <ChatSession key={id} id={id} />;
}

function ChatSession({ id }: { id: string }) {
  const [data, setData] = useState<ReportChatView | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The latest update failed. Shown only until one succeeds; it needs nothing from the reporter. */
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [text, setText] = useState("");
  /** The question on screen when typing began: a photo read meanwhile may bring up another one. */
  const [answering, setAnswering] = useState<{ key: string; text: string; fields?: string[] } | null>(null);
  const [screen, setScreen] = useState("conversation");
  const [sideTab, setSideTab] = useState("details");
  const [preparing, setPreparing] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  /** One sentence for each chosen file that cannot be used. */
  const [refused, setRefused] = useState<string[]>([]);
  const [blurred, setBlurred] = useState<File[]>([]);
  const [unsent, setUnsent] = useState<File[]>([]);
  const [preparationErrors, setPreparationErrors] = useState<Record<string, string>>({});
  const [initAttempt, setInitAttempt] = useState(0);
  const initialized = useRef(false);
  const mounted = useRef(false),
    reading = useRef(false),
    preparation = useRef(false);
  /** What is shown: how new it is, and which request it came with. */
  const newest = useRef({ revision: -1, lockVersion: -1, asked: 0 });
  const requests = useRef(0);
  /** When the news still on its way was asked for; 0 when none is. */
  const newsAskedAt = useRef(0);
  /** PDFs whose pages did not get through: they are tried again later, a few times. */
  const postponed = useRef(new Map<string, { rounds: number; until: number }>());
  const messageAttempt = useRef<{
    content: string;
    requestId: string;
    questionKey: string | null;
    questionFields?: string[];
  } | null>(null);
  /** An upload that is sent again keeps its identifier, so files that did arrive are not added twice. */
  const uploadIds = useRef(new Map<string, string>());
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const historyPanel = useRef<HTMLDivElement>(null);
  const lastMessageId = data?.messages.at(-1)?.id;
  useEffect(() => {
    const panel = historyPanel.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [lastMessageId]);
  /** On a slow line replies overtake each other: one that is older than what is shown is left out. */
  const show = useCallback((view: ReportChatView, order: number) => {
    const { revision, lockVersion, asked } = newest.current;
    if (view.revision < revision || view.lockVersion < lockVersion) return;
    if (view.revision === revision && view.lockVersion === lockVersion && order < asked) return;
    newest.current = { revision: view.revision, lockVersion: view.lockVersion, asked: order };
    setData(view);
  }, []);
  const refresh = useCallback(async () => {
    const order = ++requests.current;
    const since = (newsAskedAt.current = Date.now());
    const result = await actions.chat(id);
    if (newsAskedAt.current === since) newsAskedAt.current = 0;
    if (!mounted.current) return;
    setUpdateError(result.ok ? null : toolError(result.error));
    if (result.ok) show(result.data, order);
  }, [id, show]);
  useEffect(() => {
    mounted.current = true;
    initialized.current = false;
    void (async () => {
      setError(null);
      const result = await actions.startChat(id);
      if (!mounted.current) return;
      if (!result.ok) {
        setError(toolError(result.error));
        return;
      }
      initialized.current = true;
      await refresh();
    })();
    const timer = setInterval(() => {
      // On a slow line the news asked for last comes first, unless it takes more than 20 seconds.
      if (initialized.current && Date.now() - newsAskedAt.current > 20_000) void refresh();
    }, 4000);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [id, refresh, initAttempt]);

  useEffect(() => {
    if (!data || reading.current) return;
    const due = data.jobs.filter(
      (j) =>
        (j.status === "QUEUED" && new Date(j.nextAttemptAt) <= new Date()) ||
        // Read, but the server stopped before the report was filled from it: that is finished, too.
        (["RUNNING", "SUCCEEDED"].includes(j.status) && j.leaseUntil && new Date(j.leaseUntil) < new Date()),
    ).length;
    if (!due) return;
    reading.current = true;
    let busy = false;
    let read = false;
    // Up to three pages are read at the same time; each request claims its own page.
    void Promise.all(
      Array.from({ length: Math.min(3, due) }, () =>
        actions.chatProcess(id).then((result) => {
          // The page stays in the queue and is tried again, so this is no lasting error either.
          if (mounted.current && !result.ok) setUpdateError(toolError(result.error));
          if (result.ok && result.data.capped) busy = true;
          if (result.ok && result.data.processed) read = true;
        }),
      ),
    ).finally(() => {
      // The reader had no time for any of them: ask again after a pause. If one was read, go on with the next at once.
      setTimeout(
        () => {
          reading.current = false;
          if (mounted.current) void refresh();
        },
        busy && !read ? BUSY_PAUSE_MS : 0,
      );
    });
  }, [data, id, refresh]);

  useEffect(() => {
    if (!data || preparation.current) return;
    const doc = data.documents.find(
      (d) =>
        d.mimeType === "application/pdf" &&
        !preparationErrors[d.id] &&
        (postponed.current.get(d.id)?.until ?? 0) <= Date.now() &&
        data.jobs.some((j) => j.documentId === d.id && j.status === "WAITING_PAGES"),
    );
    if (!doc) return;
    const pagesToPrepare = data.jobs
      .filter((j) => j.documentId === doc.id && j.status === "WAITING_PAGES")
      .map((j) => j.pageNumber);
    preparation.current = true;
    void (async () => {
      try {
        const source = await apiFile(files.document(id, doc.id));
        await preparePdfPages(
          source.blob,
          pagesToPrepare,
          async (pageNumber, file) => {
            const form = new FormData();
            form.set("file", file);
            for (const wait of [1000, 3000, 0]) {
              if (!mounted.current) throw new Error("Preparation paused. Reopen this report to continue.");
              const result = await actions.chatPage(id, doc.id, pageNumber, form);
              if (result.ok) return void postponed.current.delete(doc.id);
              if (!wait) throw result.unanswered ? new Error(result.error) : new PdfNotReadable(result.error);
              if (mounted.current) setPreparing(`${doc.name}: Page ${pageNumber} was not sent. Trying again…`);
              await new Promise((done) => setTimeout(done, wait));
            }
          },
          (message) => {
            if (mounted.current) setPreparing(`${doc.name}: ${message}`);
          },
        );
      } catch (error) {
        if (!mounted.current) return;
        // The connection failed, not the PDF: what is missing is sent later. The questions do not wait for ever.
        const refused = error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429;
        const rounds = (postponed.current.get(doc.id)?.rounds ?? 0) + 1;
        const noReader = error instanceof PdfReaderNotLoaded;
        if (!(error instanceof PdfNotReadable) && !refused && rounds < (noReader ? 2 : 4)) {
          postponed.current.set(doc.id, { rounds, until: Date.now() + (noReader ? 3000 : 5000 * 2 ** rounds) });
          return;
        }
        postponed.current.delete(doc.id);
        // The report goes on without this PDF: its pages are given up and the conversation says what to do instead.
        if ((await actions.chatPdfNotPrepared(id, doc.id)).ok) return;
        const reason = error instanceof Error && error.message ? ` (${error.message})` : "";
        if (mounted.current)
          setPreparationErrors((errors) => ({
            ...errors,
            [doc.id]: `This PDF could not be prepared${reason}. Retry, skip it, or upload clear photos of its pages instead.`,
          }));
      } finally {
        preparation.current = false;
        if (mounted.current) {
          setPreparing(null);
          void refresh();
        }
      }
    })();
  }, [data, id, refresh, preparationErrors]);

  async function upload(selected: File[]) {
    if (!selected.length) return;
    setRefused([]);
    setError(null);
    const ready: File[] = [];
    // One at a time: a phone has little memory for opened photos.
    for (const [i, chosen] of selected.entries()) {
      setUploading(selected.length > 1 ? `Preparing file ${i + 1} of ${selected.length}…` : "Preparing…");
      try {
        const { file, blurred } = await prepareFile(chosen);
        if (blurred) setBlurred((files) => [...files, file]);
        else ready.push(file);
      } catch (error) {
        const reason = error instanceof Error ? error.message : `“${chosen.name}” cannot be used.`;
        setRefused((reasons) => [...reasons, reason]);
      }
    }
    await sendFiles(ready);
    for (const input of [fileInput, cameraInput]) if (input.current) input.current.value = "";
  }
  async function sendFiles(list: File[]) {
    setUnsent((files) => files.filter((f) => !list.includes(f)));
    let left = list;
    for (const batch of uploadBatches(list)) {
      setUploading(list.length > 1 ? `Uploading ${list.length - left.length + 1} of ${list.length}…` : "Uploading…");
      const key = signature(batch);
      const requestId = uploadIds.current.get(key) ?? crypto.randomUUID();
      uploadIds.current.set(key, requestId);
      const form = new FormData();
      form.set("requestId", requestId);
      batch.forEach((f) => form.append("files", f));
      const result = await actions.chatUpload(id, form);
      if (!result.ok) {
        setError(toolError(result.error));
        setUnsent((files) => [...files, ...left]);
        break;
      }
      uploadIds.current.delete(key);
      setRefused((reasons) => [...reasons, ...(result.data.refused ?? [])]);
      left = left.slice(batch.length);
    }
    if (left.length < list.length) {
      await refresh();
      setSideTab("documents");
      if (screen !== "conversation") setScreen("documents");
    }
    setUploading(null);
  }
  async function retryUnsent() {
    setError(null);
    await sendFiles(unsent);
  }
  function type(next: string) {
    const shown = data?.question;
    if (!text.trim()) setAnswering(shown ? { key: shown.key, text: shown.text, fields: shown.fields } : null);
    setText(next);
  }
  /** `typed`: the words come from the answer box, so they answer the question shown when typing began. */
  async function send(
    content: string,
    { typed = false, retry }: { typed?: boolean; retry?: { requestId: string; questionKey: string | null } } = {},
  ) {
    if (!data || !content.trim()) return;
    if (
      data.pairDetails &&
      /^(?:same(?: medicine)?|yes|y|one|they are(?: the)? same)[.!]*$/i.test(content.trim()) &&
      !window.confirm(
        "Confirm these refer to the same medicine and pack. Keep different strengths, compositions or lots separate.\n\n" +
          data.pairDetails.join("\n\n") +
          "\n\nJoin these two entries?",
      )
    )
      return;
    const shown = typed ? answering : (data.question ?? null);
    const asked = { questionKey: shown?.key ?? null, questionFields: shown?.fields };
    const failed = messageAttempt.current;
    // The same words for another question are a new answer, not another try of the one that failed.
    const attempt = retry
      ? { ...retry, content }
      : failed?.content === content && failed.questionKey === asked.questionKey
        ? failed
        : { content, requestId: crypto.randomUUID(), ...asked };
    messageAttempt.current = attempt;
    setBusy("message");
    setError(null);
    const order = ++requests.current;
    const result = await actions.chatMessage(id, {
      ...attempt,
      revision: data.revision,
      lockVersion: data.lockVersion,
    });
    if (result.ok) {
      show(result.data, order);
      setText("");
      messageAttempt.current = null;
      if (result.data.summary.attention.length) setSideTab("details");
    } else {
      setError(toolError(result.error));
      await refresh();
    }
    setBusy(null);
  }
  async function act(
    name: string,
    call: () => Promise<{ ok: true; data: ReportChatView } | { ok: false; error: string }>,
  ) {
    setBusy(name);
    setError(null);
    const order = ++requests.current;
    const result = await call();
    if (result.ok) show(result.data, order);
    else {
      setError(toolError(result.error));
      await refresh();
    }
    setBusy(null);
  }
  const problem = error ?? updateError;
  if (!data)
    return problem ? (
      <div className="space-y-4">
        <PageError error={new ApiError(problem, 400)} />
        <Button onClick={() => setInitAttempt((n) => n + 1)}>Try again</Button>
      </div>
    ) : (
      <PageLoading />
    );
  if (!data.summary)
    // The website updates before the API is redeployed; until then the older API has no report summary.
    return (
      <div className="mx-auto max-w-xl space-y-4 rounded-xl border bg-card p-6">
        <h1 className="text-xl font-semibold">The report assistant is being updated</h1>
        <p className="text-sm text-muted-foreground">
          Try again in a few minutes. Your saved details are safe, and you can continue in the form meanwhile.
        </p>
        <Button asChild>
          <Link href={pages.caseEdit(id)}>Open form</Link>
        </Button>
      </div>
    );
  const disabled = Boolean(busy) || data.activeMessage;
  // Questions can be answered while files are on their way.
  const uploadOff = disabled || Boolean(uploading);
  const waiting = data.jobs.filter((j) => ["WAITING_PAGES", "QUEUED", "RUNNING"].includes(j.status)).length;
  const done = data.jobs.filter((j) => j.status === "SUCCEEDED").length;
  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">{data.caseNumber} · Draft</p>
          <h1 className="mt-1 text-3xl font-semibold">Report assistant</h1>
          <p className="mt-2 text-sm text-muted-foreground">You confirm the completed report once before submitting.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href={pages.caseEdit(id)}>Open form</Link>
          </Button>
          <Button asChild>
            <Link href={pages.caseSubmit(id)}>Review and confirm report</Link>
          </Button>
        </div>
      </div>
      {data.potentiallySerious ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-serious/30 bg-serious-soft p-4 text-sm text-serious">
          <p>
            This report is potentially serious.{" "}
            {data.hasOpenEscalation
              ? "An urgent escalation is open."
              : "Escalate urgently when needed; you can finish the report afterwards."}
          </p>
          {!data.hasOpenEscalation ? <EscalateButton caseId={id} /> : null}
        </div>
      ) : null}
      {problem || refused.length ? (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-destructive/25 bg-card p-4 text-sm text-destructive"
        >
          {problem ? <p>{problem}</p> : null}
          {refused.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </div>
      ) : null}
      <nav aria-label="Report assistant panels" className="flex gap-1 overflow-x-auto border-b lg:hidden">
        {[
          ["conversation", "Conversation"],
          ["details", `Report${data.summary.attention.length ? ` (${data.summary.attention.length} to check)` : ""}`],
          ["documents", `Files (${data.documents.length})`],
        ].map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={screen === key}
            className={cn(
              "min-h-12 shrink-0 border-b-2 border-transparent px-3 text-sm font-medium",
              screen === key && "border-primary text-primary",
            )}
            onClick={() => {
              setScreen(key);
              if (key !== "conversation") setSideTab(key);
            }}
          >
            {label}
          </button>
        ))}
      </nav>
      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <section
          className={cn("min-w-0 space-y-4", screen !== "conversation" && "hidden lg:block")}
          aria-label="Report conversation"
        >
          <div
            className="space-y-3 rounded-xl border border-dashed bg-card p-5"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!uploadOff) void upload(Array.from(e.dataTransfer.files));
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold">Add related documents</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Prescriptions, photos, clinical notes and lab reports.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  className="hidden pointer-coarse:inline-flex"
                  disabled={uploadOff}
                  onClick={() => cameraInput.current?.click()}
                >
                  <Camera aria-hidden />
                  Take photo
                </Button>
                <Button type="button" variant="outline" disabled={uploadOff} onClick={() => fileInput.current?.click()}>
                  <Paperclip aria-hidden />
                  Add documents
                </Button>
              </div>
            </div>
            <input
              ref={cameraInput}
              aria-label="Photo from the camera"
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => void upload(Array.from(e.target.files ?? []))}
            />
            <input
              ref={fileInput}
              aria-label="Report documents"
              type="file"
              multiple
              accept="image/*,application/pdf"
              className="sr-only"
              disabled={uploadOff}
              onChange={(e) => void upload(Array.from(e.target.files ?? []))}
            />
            <p className="text-xs text-muted-foreground">
              Photos and PDFs. A PDF can have up to {UPLOAD_LIMITS.pagesPerPdf} pages and 10 MB.
            </p>
            {uploading ? (
              <p role="status" className="flex items-start gap-2 text-sm text-primary">
                <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
                {uploading}
              </p>
            ) : null}
            {unsent.length ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={uploadOff} onClick={() => void retryUnsent()}>
                  {unsent.length === 1 ? "Send the file again" : `Send the ${unsent.length} files again`}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={uploadOff} onClick={() => setUnsent([])}>
                  Leave out
                </Button>
              </div>
            ) : null}
            {blurred.map((file, i) => (
              <div key={`${signature([file])}:${i}`} className="flex flex-wrap items-center gap-2 text-sm">
                <p className="text-warning">“{file.name}” looks blurred.</p>
                <Button
                  type="button"
                  size="sm"
                  disabled={uploadOff}
                  onClick={() => {
                    setBlurred((files) => files.filter((f) => f !== file));
                    const touch = window.matchMedia("(pointer: coarse)").matches;
                    (touch ? cameraInput : fileInput).current?.click();
                  }}
                >
                  Take again
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={uploadOff}
                  onClick={() => {
                    setBlurred((files) => files.filter((f) => f !== file));
                    void sendFiles([file]);
                  }}
                >
                  Use it anyway
                </Button>
              </div>
            ))}
            {preparing || data.processing ? (
              <p role="status" className="flex items-start gap-2 text-sm text-primary">
                <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin" aria-hidden />
                {preparing ??
                  `Reading your documents: ${done} of ${data.jobs.length} pages complete. You can return later to continue.`}
              </p>
            ) : null}
          </div>
          <div className="overflow-hidden rounded-xl border bg-card">
            <div className="border-b px-5 py-4">
              <h2 className="font-semibold">Conversation</h2>
            </div>
            <div
              className="max-h-[28rem] space-y-4 overflow-y-auto p-5"
              aria-label="Conversation history"
              ref={historyPanel}
            >
              <p className="max-w-lg rounded-xl bg-secondary p-4 text-sm leading-relaxed">
                Add the documents, or describe the case in your own words.
              </p>
              {data.messages.map((message) => (
                <div
                  key={message.id}
                  className={cn(
                    "max-w-xl rounded-xl p-4 text-sm leading-relaxed whitespace-pre-wrap",
                    message.role === "USER" ? "ml-auto bg-brand-soft" : "bg-secondary",
                  )}
                >
                  <p className="mb-1 text-xs font-semibold text-muted-foreground">
                    {message.role === "USER" ? "You" : message.role === "SYSTEM" ? "Saved" : "Report assistant"}
                  </p>
                  <p>{message.text}</p>
                  {message.status === "FAILED" || (message.status === "PENDING" && !data.activeMessage) ? (
                    <Button
                      className="mt-2"
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      onClick={() =>
                        message.requestId &&
                        void send(message.content, {
                          retry: { requestId: message.requestId, questionKey: message.questionKey },
                        })
                      }
                    >
                      Retry message
                    </Button>
                  ) : message.status === "PENDING" ? (
                    <span className="mt-2 block text-xs text-muted-foreground">Reading your answer…</span>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="space-y-4 border-t p-5">
              {data.undoPair && (
                <div className="space-y-2 rounded-md border p-3 text-sm">
                  <p className="break-words">
                    {data.undoPair.taken
                      ? `You said that the patient took “${data.undoPair.taken}”.`
                      : `You marked “${data.undoPair.a}” and “${data.undoPair.b}” as one medicine.`}{" "}
                    You can undo this before your next change.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      void act("undo-pair", () =>
                        actions.chatUndoPair(id, {
                          id: data.undoPair!.id,
                          revision: data.revision,
                          lockVersion: data.lockVersion,
                        }),
                      )
                    }
                  >
                    {data.undoPair.taken ? "Undo this choice" : "Undo medicine merge"}
                  </Button>
                </div>
              )}
              {data.processing && !data.question ? (
                <p className="text-sm text-muted-foreground">
                  Missing details are requested once the documents have been read. Case details can be entered
                  meanwhile.
                </p>
              ) : data.question ? (
                <div className="space-y-3">
                  {data.processing ? (
                    <p className="text-sm text-muted-foreground">
                      The documents are still being read. This can be answered meanwhile.
                    </p>
                  ) : null}
                  <h3 className="font-medium">
                    {data.question.text}
                    {data.question.required ? <span className="sr-only"> (required)</span> : null}
                  </h3>
                  {data.pairDetails && (
                    <div className="space-y-1 text-sm">
                      {data.pairDetails.map((text, i) => (
                        <p key={i} className="break-words">
                          {i + 1}. {text}
                        </p>
                      ))}
                      <p>
                        Keep different strengths, ingredients, doses or batches separate. Check both originals before
                        joining.
                      </p>
                    </div>
                  )}
                  {data.question.options ? (
                    <div className="flex flex-wrap gap-2">
                      {/* "Not known", below, says the same as "Unknown". */}
                      {Object.entries(data.question.options)
                        .filter(([value]) => value !== "UNKNOWN")
                        .map(([value, label]) => (
                          <Button
                            key={value}
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled}
                            onClick={() => void send(value)}
                          >
                            {label}
                          </Button>
                        ))}
                    </div>
                  ) : null}
                  {data.question.quick?.length ? (
                    <div className="flex flex-wrap gap-2">
                      {data.question.quick.map((answer) => (
                        <Button
                          key={answer.text}
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-auto min-h-9 whitespace-normal text-left"
                          disabled={disabled || Boolean(answer.add && text.includes(answer.text))}
                          onClick={() =>
                            answer.add
                              ? type(text.trim() ? `${text.trim().replace(/,$/, "")}, ${answer.text}` : answer.text)
                              : void send(answer.text)
                          }
                        >
                          {answer.label}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {data.question.kind !== "role" ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => void send("I don't know")}
                      >
                        Not known
                      </Button>
                    ) : null}
                    {data.question.field === "reactionDescription" ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={disabled}
                        onClick={() => void act("write", () => actions.chatWriteDescription(id))}
                      >
                        {busy === "write" ? <Loader2 className="animate-spin" aria-hidden /> : null}
                        Write it for me from the details
                      </Button>
                    ) : null}
                    {data.question.optional ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => void act("skip", () => actions.chatSkipOptional(id))}
                      >
                        Skip optional questions
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="flex items-start gap-2 text-sm text-success">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {data.completeness.ready
                      ? "All required details are complete. Review and confirm the report to submit."
                      : "No further questions. The required details listed below are still missing."}
                  </p>
                  {data.completeness.ready ? (
                    <Button asChild>
                      <Link href={pages.caseSubmit(id)}>Review and confirm report</Link>
                    </Button>
                  ) : null}
                </div>
              )}
              <form
                className="space-y-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(text, { typed: true });
                }}
              >
                <label htmlFor="chat-answer" className="block text-sm font-medium">
                  Your answer or additional details
                </label>
                <textarea
                  id="chat-answer"
                  className={inputClass + " h-auto py-3"}
                  rows={3}
                  maxLength={4000}
                  value={text}
                  onChange={(e) => type(e.target.value)}
                  placeholder="Type anything about the case…"
                  disabled={disabled}
                />
                {text.trim() && answering && data.question && answering.key !== data.question.key ? (
                  <p className="text-sm text-muted-foreground">
                    This answer is for the earlier question: “{answering.text}”{" "}
                    <button
                      type="button"
                      className="font-medium text-foreground underline underline-offset-2"
                      onClick={() => {
                        const { key, text: asks, fields } = data.question!;
                        setAnswering({ key, text: asks, fields });
                      }}
                    >
                      Answer the question above instead
                    </button>
                  </p>
                ) : null}
                <Button type="submit" disabled={disabled || !text.trim()}>
                  {busy === "message" ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}Send
                  answer
                </Button>
              </form>
            </div>
          </div>
          {data.completeness.missing.length ? (
            <div className="rounded-xl border bg-card p-5">
              <h2 className="text-sm font-semibold">Required before submission</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {data.completeness.missing.map((f) => (
                  <li key={f.path}>{f.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
        <aside className={cn("min-w-0 space-y-4", screen === "conversation" && "hidden lg:block")}>
          <WorkspaceTabs
            label="Report detail panels"
            value={sideTab}
            onValueChange={(value) => {
              setSideTab(value);
              if (screen !== "conversation") setScreen(value);
            }}
            tabs={[
              { value: "details", label: "Report so far" },
              { value: "documents", label: `Files (${data.documents.length})` },
            ]}
          >
            <WorkspaceTabPanel value="details" className="space-y-4">
              <ReviewNotes
                review={data.summary}
                busy={disabled}
                onBelongs={(documentId) => void act("belongs", () => actions.chatDocumentBelongs(id, documentId))}
                onLeaveOut={(documentId) => void act("skip-document", () => actions.chatSkipDocument(id, documentId))}
              />
              <ReportSoFar review={data.summary} />
            </WorkspaceTabPanel>
            <WorkspaceTabPanel value="documents" className="space-y-4">
              {!data.documents.length ? (
                <div className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
                  No documents added yet.
                </div>
              ) : (
                data.documents.map((doc) => {
                  const jobs = data.jobs.filter((j) => j.documentId === doc.id);
                  return (
                    <section key={doc.id} className="space-y-3 rounded-xl border bg-card p-4">
                      <FileLink path={files.document(id, doc.id)} className="break-all text-sm font-medium">
                        <FileText className="size-4 shrink-0" aria-hidden />
                        {doc.name}
                      </FileLink>
                      <p className="text-xs text-muted-foreground">
                        {doc.pageCount} page{doc.pageCount === 1 ? "" : "s"} ·{" "}
                        {jobs.filter((j) => j.status === "SUCCEEDED").length} read
                      </p>
                      {doc.held ? (
                        <p className="text-xs text-warning">
                          Different patient initials
                          {doc.initials && doc.initials !== "CONFLICTING" ? ` (${doc.initials})` : ""}: its details were
                          not added. See the report panel.
                        </p>
                      ) : null}
                      {jobs.map((job) => (
                        <div key={job.id} className="space-y-1 border-t pt-2 text-xs">
                          <p>
                            Page {job.pageNumber}:{" "}
                            {job.status === "SUCCEEDED"
                              ? "Read"
                              : job.status === "FAILED"
                                ? "Could not read"
                                : job.status === "WAITING_PAGES"
                                  ? "Waiting for preparation"
                                  : job.status === "RUNNING"
                                    ? "Reading…"
                                    : "Queued"}
                          </p>
                          {job.error ? <p className="text-warning">{job.error}</p> : null}
                          {job.status === "FAILED" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={disabled}
                              onClick={() =>
                                void actions.chatRetryJob(id, job.id).then(async (result) => {
                                  if (!result.ok) setError(toolError(result.error));
                                  await refresh();
                                })
                              }
                            >
                              Retry page {job.pageNumber}
                            </Button>
                          ) : null}
                        </div>
                      ))}
                      {preparationErrors[doc.id] ? (
                        <div className="space-y-2">
                          <p className="text-xs text-warning">{preparationErrors[doc.id]}</p>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setPreparationErrors((errors) => {
                                const next = { ...errors };
                                delete next[doc.id];
                                return next;
                              })
                            }
                          >
                            Retry preparation
                          </Button>
                        </div>
                      ) : null}
                      {jobs.some(
                        (j) =>
                          ["WAITING_PAGES", "QUEUED", "RUNNING", "FAILED"].includes(j.status) &&
                          j.error !== PAGE_MESSAGES.SKIPPED,
                      ) ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={disabled}
                          onClick={() => void act("skip-document", () => actions.chatSkipDocument(id, doc.id))}
                        >
                          Skip this file
                        </Button>
                      ) : null}
                    </section>
                  );
                })
              )}
              {waiting ? (
                <p className="text-xs text-muted-foreground">
                  {waiting} page{waiting === 1 ? "" : "s"} remaining. Progress is saved.
                </p>
              ) : null}
            </WorkspaceTabPanel>
          </WorkspaceTabs>
        </aside>
      </div>
    </div>
  );
}
