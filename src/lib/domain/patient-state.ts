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
  if (patient !== "DIED" && dead) {
    const unknown = patient === "UNKNOWN";
    // Everything in the form that says so: with one of the two left, the report would be refused again. The date of
    // death goes with the tick.
    const steps = [
      ...(report.outcome === "FATAL" ? [unknown ? "set the outcome to “Unknown”" : "change the outcome"] : []),
      ...(report.seriousnessCriteria.includes("DEATH") || report.deathDate.value ? ["untick “Death”"] : []),
    ].join(" and ");
    return unknown
      ? `This report says that the patient died. If nobody knows whether that is so, open the report and ${steps} in the form.`
      : `This report says that the patient died. If that is wrong, open the report and write “The patient is alive” in the chat, or ${steps} in the form.`;
  }
  return null;
}
