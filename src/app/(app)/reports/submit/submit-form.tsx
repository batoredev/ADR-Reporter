"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { actions } from "@/lib/api/actions";
import { PATIENT_STATE_LABELS, type PatientState } from "@/lib/domain/patient-state";
import { pages } from "@/lib/routes";

export function SubmitForm({
  caseId,
  lockVersion,
  resubmission,
  autoFilled = 0,
}: {
  caseId: string;
  lockVersion: number;
  resubmission: boolean;
  /** Values filled from documents and answers; this one confirmation covers them all. */
  autoFilled?: number;
}) {
  const router = useRouter();
  const [patient, setPatient] = useState<PatientState | null>(null);
  const [responseNote, setResponseNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!patient) return;
    setPending(true);
    setError(null);
    const result = await actions.submit(caseId, { lockVersion, declaration: true, patient, responseNote });
    if (!result.ok) {
      setError(result.error);
      setPending(false);
      return;
    }
    router.push(`${pages.caseView(caseId)}&submitted=${result.data.versionNo}`);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3 rounded-lg border bg-card p-4">
      {resubmission ? (
        <div className="space-y-1">
          <label htmlFor="responseNote" className="text-[13px] font-medium">
            Note to the reviewer (optional)
          </label>
          <textarea
            id="responseNote"
            rows={3}
            value={responseNote}
            maxLength={4000}
            disabled={pending}
            onChange={(e) => setResponseNote(e.target.value)}
            className="w-full rounded-lg border border-input px-2.5 py-1.5 text-sm focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            placeholder="What you corrected, or why something is unavailable"
          />
        </div>
      ) : null}
      <fieldset className="space-y-1" disabled={pending}>
        <legend className="text-sm font-medium">How was the patient when you last heard?</legend>
        {Object.entries(PATIENT_STATE_LABELS).map(([value, label]) => (
          <label key={value} className="flex min-h-9 items-center gap-2 text-sm">
            <input
              type="radio"
              name="patient"
              className="size-4 shrink-0 accent-primary"
              checked={patient === value}
              onChange={() => {
                setPatient(value as PatientState);
                setError(null);
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <p className="text-[13px]">
        By submitting, I confirm that I have reviewed this report
        {autoFilled ? ", including the details filled in from documents and answers," : ""} and that it is accurate to
        the best of my knowledge and contains no invented information. Submitting it is not an admission that the
        medicine caused the reaction.
      </p>
      <p className="text-xs text-muted-foreground">
        Submitting sends the report to the institutional review pool. It does not send anything to PvPI. Signing in is
        not a signature; the printed form has a space for a handwritten one.
      </p>
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}{" "}
          <Link href={pages.caseEdit(caseId)} className="underline underline-offset-2">
            Open the report
          </Link>
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={!patient || pending}>
        <Send aria-hidden /> {resubmission ? "Resubmit for review" : "Submit for institutional review"}
      </Button>
    </form>
  );
}
