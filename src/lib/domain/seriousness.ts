import type { Outcome, SeriousAnswer, SeriousnessCriterion } from "@/generated/prisma/enums";

/**
 * A case is "potentially serious" when the reporter answered "Serious: Yes",
 * ticked any seriousness criterion, or recorded a fatal outcome: a death is
 * serious whatever the answer to "serious". The flag comes only from what the
 * reporter recorded; nothing is inferred from free text.
 */
export function isPotentiallySerious(
  answer: SeriousAnswer | null | undefined,
  criteria: readonly SeriousnessCriterion[] | null | undefined,
  outcome?: Outcome | null,
): boolean {
  return answer === "YES" || (criteria?.length ?? 0) > 0 || outcome === "FATAL";
}
