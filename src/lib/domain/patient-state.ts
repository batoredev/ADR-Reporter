import type { CaseFormValues } from "./case-form";
import { OUTCOME_LABELS } from "./labels";

/** What whoever sends the report says about the patient, as last heard. It takes the place of a general "I confirm". */
export const PATIENT_STATE_LABELS = {
  ALIVE: "The patient is alive",
  DIED: "The patient died",
  UNKNOWN: "I do not know",
} as const;
export type PatientState = keyof typeof PATIENT_STATE_LABELS;

export const isPatientState = (value: unknown): value is PatientState =>
  typeof value === "string" && Object.hasOwn(PATIENT_STATE_LABELS, value);

/**
 * Why the report cannot be sent with this answer, with the way out, or null when both say the same. The answer is
 * compared with the report itself, not with what was typed in the chat, so it depends on no wording.
 */
export function notAsReported(
  report: Pick<CaseFormValues, "outcome" | "seriousnessCriteria" | "deathDate">,
  patient: PatientState,
): string | null {
  const dead =
    report.outcome === "FATAL" || report.seriousnessCriteria.includes("DEATH") || Boolean(report.deathDate.value);
  if (patient === "DIED" && !dead) {
    const says = report.outcome ? `: the outcome is “${OUTCOME_LABELS[report.outcome]}”` : "";
    return `This report does not say that the patient died${says}. If the patient died, open the report and write “The patient died” in the chat, or change the outcome in the form.`;
  }
  if (patient !== "DIED" && dead)
    return "This report says that the patient died. If that is wrong, open the report and write “The patient is alive” in the chat, or correct the outcome in the form.";
  return null;
}
