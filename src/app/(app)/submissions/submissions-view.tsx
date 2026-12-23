"use client";

import Link from "next/link";
import { useState } from "react";
import { WorkspaceTabs, WorkspaceTabPanel } from "@/components/ui/workspace-tabs";
import { FileText, Inbox, Send } from "lucide-react";
import { ActionDialog } from "@/components/actions/action-dialog";
import { submissionFields } from "@/components/actions/submission-fields";
import { SeriousBadge } from "@/components/case-badges";
import { canCoordinate, canViewSubmissions } from "@/lib/domain/access";
import { SUBMISSION_KIND_LABELS, SUBMISSION_METHOD_LABELS } from "@/lib/domain/labels";
import { formatDateTime, formatElapsed, nowAsLocalInput } from "@/lib/format";
import { Loaded } from "@/components/data/page-state";
import { FileLink } from "@/components/data/protected-file";
import { useRequireAccess, useUser } from "@/components/data/session";
import { actions } from "@/lib/api/actions";
import { useApi } from "@/lib/api/use-api";
import { files, pages } from "@/lib/routes";
import type { listSubmissionWork } from "@/server/workflow/submissions";

type SubmissionWork = Awaited<ReturnType<typeof listSubmissionWork>>;

type WorkCase = SubmissionWork["awaiting"][number];

function CaseLine({ c }: { c: WorkCase }) {
  const approved = c.versions[0];
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2">
          <Link href={pages.caseView(c.id)} className="font-semibold text-primary underline-offset-2 hover:underline">
            {c.caseNumber}
          </Link>
          {c.isPotentiallySerious ? <SeriousBadge /> : null}
        </p>
        <p className="text-sm">
          {c.suspectedMedicines[0]?.name ?? "-"} · {c.reactionTerms ?? "-"}
        </p>
        <p className="text-[13px] text-muted-foreground">
          Reporter {c.reporter.name}
          {c.approvedAt ? ` · approved ${formatDateTime(c.approvedAt)}` : ""}
        </p>
      </div>
      {approved ? (
        <FileLink path={files.casePdf(c.id, approved.versionNo)} className="text-[13px]">
          <FileText className="size-3.5" aria-hidden /> Final PDF (v{approved.versionNo})
        </FileLink>
      ) : null}
    </div>
  );
}

export function SubmissionsView() {
  const user = useUser();
  const allowed = useRequireAccess(canViewSubmissions);
  const [history, setHistory] = useState<string[]>([]);
  const [tab, setTab] = useState("awaiting");
  const after = history.at(-1);
  const state = useApi<SubmissionWork>(
    allowed ? "/submissions" + (after ? "?after=" + encodeURIComponent(after) : "") : null,
  );
  if (!allowed) return null;
  const coordinator = canCoordinate(user);
  const now = nowAsLocalInput();

  const submissionsOf = (c: WorkCase, ackAction: boolean) =>
    c.externalSubmissions.length ? (
      <ul className="mt-2 space-y-1.5 border-t pt-2 text-[13px]">
        {c.externalSubmissions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-start justify-between gap-2">
            <span>
              {SUBMISSION_KIND_LABELS[s.kind]}:{" "}
              {s.method === "OTHER" && s.methodOther ? s.methodOther : SUBMISSION_METHOD_LABELS[s.method]} to{" "}
              {s.destination} · {formatDateTime(s.submittedAt)} · recorded by {s.recordedBy.name}
              {s.externalReference ? ` · ref. ${s.externalReference}` : ""}
              <span className="block text-muted-foreground">
                {s.acknowledgedAt
                  ? `Acknowledged ${formatDateTime(s.acknowledgedAt)}${s.acknowledgementReference ? ` (ref. ${s.acknowledgementReference})` : ""}`
                  : `No acknowledgement yet · ${formatElapsed(s.submittedAt)} since sent`}
              </span>
            </span>
            {ackAction && coordinator && s.kind === "ROUTINE" && !s.acknowledgedAt ? (
              <ActionDialog
                trigger="Record acknowledgement"
                triggerSize="sm"
                title="Record acknowledgement"
                description="Record the acknowledgement received from the recipient outside the app."
                fields={[
                  {
                    name: "acknowledgedAt",
                    label: "Date and time received (IST)",
                    type: "datetime-local",
                    defaultValue: now,
                  },
                  {
                    name: "reference",
                    label: "Reference given by the recipient",
                    type: "text",
                    optional: true,
                    hint: "Copy it exactly. The app never creates official numbers.",
                  },
                  { name: "notes", label: "Notes", type: "textarea", optional: true },
                ]}
                submitLabel="Record acknowledgement"
                action={(values) => actions.recordAcknowledgement(s.id, values)}
              />
            ) : null}
          </li>
        ))}
      </ul>
    ) : null;

  return (
    <Loaded state={state}>
      {({ awaiting, submitted, acknowledged, nextAfter }) => (
        <div className="mx-auto max-w-5xl space-y-6">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">External submissions</h1>
            <p className="text-muted-foreground">
              Tracking only. Approved reports are sent to the AMC or NCC outside this app; coordinators record what was
              sent and any acknowledgement.
              {coordinator ? "" : " You can view this list; coordinators record submissions."}
            </p>
          </div>

          <WorkspaceTabs
            label="Work status"
            value={tab}
            onValueChange={setTab}
            tabs={[
              { value: "awaiting", label: `Ready to send (${awaiting.length})` },
              { value: "submitted", label: `Awaiting acknowledgement (${submitted.length})` },
              { value: "acknowledged", label: "Acknowledged" },
            ]}
          >
            <WorkspaceTabPanel value="awaiting">
              <section aria-labelledby="awaiting" className="space-y-2">
                <h2 id="awaiting" className="flex items-center gap-1.5 text-base font-semibold">
                  <Inbox className="size-4" aria-hidden /> Approved, awaiting submission ({awaiting.length})
                </h2>
                {awaiting.length === 0 ? <p className="text-sm text-muted-foreground">Nothing waiting.</p> : null}
                <ul className="space-y-2">
                  {awaiting.map((c) => (
                    <li key={c.id} className="rounded-lg border bg-card px-4 py-3">
                      <CaseLine c={c} />
                      {submissionsOf(c, false)}
                      {coordinator ? (
                        <div className="mt-2">
                          <ActionDialog
                            trigger={
                              <>
                                <Send aria-hidden /> Record submission
                              </>
                            }
                            triggerVariant="default"
                            triggerSize="sm"
                            title={`Record submission of ${c.caseNumber}`}
                            description="Record how the approved PDF was sent. The app does not send it."
                            fields={submissionFields(now, "e.g. AMC, Demo Medical College (fictional)")}
                            submitLabel="Record submission"
                            action={(values) => actions.recordSubmission(c.id, values)}
                          />
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            </WorkspaceTabPanel>

            <WorkspaceTabPanel value="submitted">
              <section aria-labelledby="submitted" className="space-y-2">
                <h2 id="submitted" className="text-base font-semibold">
                  Submitted, awaiting acknowledgement ({submitted.length})
                </h2>
                {submitted.length === 0 ? <p className="text-sm text-muted-foreground">None.</p> : null}
                <ul className="space-y-2">
                  {submitted.map((c) => (
                    <li key={c.id} className="rounded-lg border bg-card px-4 py-3">
                      <CaseLine c={c} />
                      {submissionsOf(c, true)}
                    </li>
                  ))}
                </ul>
              </section>
            </WorkspaceTabPanel>

            <WorkspaceTabPanel value="acknowledged">
              <section aria-labelledby="acknowledged" className="space-y-2">
                <h2 id="acknowledged" className="text-base font-semibold">
                  Acknowledged · Page {history.length + 1}
                </h2>
                {acknowledged.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : null}
                <ul className="space-y-2">
                  {acknowledged.map((c) => (
                    <li key={c.id} className="rounded-lg border bg-card px-4 py-3">
                      <CaseLine c={c} />
                      {submissionsOf(c, false)}
                    </li>
                  ))}
                </ul>
                <nav aria-label="Acknowledged reports" className="flex gap-4 text-sm text-primary">
                  {after && (
                    <button
                      className="min-h-11 underline"
                      type="button"
                      onClick={() => setHistory(history.slice(0, -1))}
                    >
                      Newer reports
                    </button>
                  )}
                  {nextAfter && (
                    <button
                      className="min-h-11 underline"
                      type="button"
                      onClick={() => setHistory([...history, nextAfter])}
                    >
                      Older reports
                    </button>
                  )}
                </nav>
              </section>
            </WorkspaceTabPanel>
          </WorkspaceTabs>
        </div>
      )}
    </Loaded>
  );
}
