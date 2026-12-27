import type { CaseFormValues } from "./case-form";
import type { ChatState } from "./report-chat";
import { OUTCOME_LABELS, SERIOUSNESS_CRITERION_LABELS } from "./labels";

/** What a document says about death or seriousness: kept, with its words, whatever the report says. */
export interface Claim {
  id: string;
  field: string;
  value: string;
  quote: string;
  source: string;
}
export const CLAIM_FIELDS = new Set(["outcome", "seriousAnswer", "seriousnessCriteria", "deathDate"]);

type Report = Pick<CaseFormValues, "outcome" | "seriousAnswer" | "seriousnessCriteria" | "deathDate"> &
  Partial<Pick<CaseFormValues, "unknownFields">>;
export interface Contradiction {
  /** What has to be settled: whether the patient died, or whether the reaction was serious. */
  topic: "died" | "seriousCheck";
  /** The field of the form it stands beside. */
  path: string;
  /** Both sides, with where each comes from. */
  message: string;
  /** "report": two answers in the report itself; "document": a document says something else than the report. */
  from: "report" | "document";
}

export const criteriaIn = (raw: string): string[] => {
  try {
    const items: unknown = JSON.parse(raw);
    return Array.isArray(items) ? items.map(String) : [];
  } catch {
    return [];
  }
};
const label = (labels: Record<string, string>, value: string) => labels[value] ?? value;
const criteriaText = (criteria: readonly string[]) =>
  criteria.map((c) => label(SERIOUSNESS_CRITERION_LABELS, c)).join(", ");

const saysDied = ({ field, value }: Claim) =>
  field === "deathDate" ||
  (field === "outcome" && value === "FATAL") ||
  (field === "seriousnessCriteria" && criteriaIn(value).includes("DEATH"));
/** What the reporter typed, and not beyond doubt: "maybe he died". It fills in nothing, and is asked about. */
export const TYPED = "message:";
/** "Recovering" can be written before a death; "recovered", or any of these typed after it, cannot stand beside one. */
const saysRecovered = ({ id, field, value }: Claim) =>
  field === "outcome" &&
  (value === "RECOVERED" ||
    value === "RECOVERED_WITH_SEQUELAE" ||
    (id.startsWith(TYPED) && value !== "FATAL" && value !== "UNKNOWN"));
const saysSerious = ({ field, value }: Claim) =>
  (field === "seriousAnswer" && value === "YES") ||
  (field === "seriousnessCriteria" && criteriaIn(value).some((c) => c !== "DEATH"));
const saysNotSerious = ({ field, value }: Claim) => field === "seriousAnswer" && value === "NO";

export const claimsAbout = (topic: Contradiction["topic"], claims: readonly Claim[]) =>
  claims.filter((c) => (topic === "died" ? saysDied(c) || saysRecovered(c) : saysSerious(c) || saysNotSerious(c)));

const SERIOUS_WORDS: Record<string, string> = { YES: "Serious", NO: "Not serious" };
const quoted = ({ source, quote, value, field }: Claim) => {
  const words = quote.trim() || (criteriaIn(value).length ? criteriaText(criteriaIn(value)) : value);
  return `${source} says “${quote.trim() ? words : label(field === "outcome" ? OUTCOME_LABELS : SERIOUS_WORDS, words)}”`;
};

/**
 * Statements about death and seriousness that cannot both be true: two answers in the report, or a document against
 * the report. Each stays open until the reporter says which is right; until then the case counts as potentially
 * serious, so it can be escalated, and its approval waits. `state` is null for a report without a conversation.
 */
export function openContradictions(
  report: Report,
  state: Pick<ChatState, "claims" | "settledClaims"> | null,
): Contradiction[] {
  const claims = state?.claims ?? [];
  const open = claims.filter((c) => !state?.settledClaims?.includes(c.id));
  const criteria: readonly string[] = report.seriousnessCriteria;
  const { outcome } = report;
  const death = criteria.includes("DEATH");
  const dead = outcome === "FATAL" || death || Boolean(report.deathDate.value);
  const contradiction = (
    topic: Contradiction["topic"],
    path: string,
    one: string,
    other: string,
    from: Contradiction["from"] = "report",
  ): Contradiction[] => [{ topic, path, message: `${one}, but ${other}.`, from }];
  /** The words of the document that a value in the report was read from. */
  const readIn = (says: (claim: Claim) => boolean) => {
    const claim = claims.find(says);
    return claim && quoted(claim);
  };
  const outcomeSaid = outcome ? `the report says “${label(OUTCOME_LABELS, outcome)}”` : "the report does not say so";

  // Whether the patient died comes first: it settles whether the reaction was serious too.
  // What the reporter typed last is what they are asked about, before what a paper says.
  const diedClaim = open.filter((c) => saysDied(c) && c.id.startsWith(TYPED)).at(-1) ?? open.find(saysDied);
  if (outcome !== "FATAL" && !death && diedClaim)
    return contradiction("died", "outcome", quoted(diedClaim), outcomeSaid, "document");
  const recoveredClaim =
    open.filter((c) => saysRecovered(c) && c.id.startsWith(TYPED)).at(-1) ?? open.find(saysRecovered);
  if (dead && recoveredClaim)
    return contradiction(
      "died",
      "outcome",
      quoted(recoveredClaim),
      outcome === "FATAL" ? outcomeSaid : "the report says the patient died",
      "document",
    );
  if (dead && outcome && outcome !== "FATAL")
    return contradiction(
      "died",
      "outcome",
      readIn((c) => saysDied(c) && c.field !== "outcome") ??
        (death ? "The report gives death as a reason it was serious" : "The report gives a date of death"),
      `the outcome is “${label(OUTCOME_LABELS, outcome)}”`,
    );
  if (dead && report.seriousAnswer === "NO")
    return contradiction(
      "died",
      "seriousAnswer",
      readIn(saysDied) ?? "The report says the patient died",
      "the report also says “Not serious”",
    );
  // Left out because the seriousness was answered without it; a seriousness not asked yet has its own question.
  if (outcome === "FATAL" && !death && (criteria.length || report.unknownFields?.includes("seriousAnswer")))
    return contradiction(
      "died",
      "seriousnessCriteria",
      "The report says the outcome was fatal",
      "death is not among the reasons it was serious",
    );
  if (dead) return [];

  if (report.seriousAnswer === "NO") {
    if (criteria.length)
      return contradiction(
        "seriousCheck",
        "seriousAnswer",
        readIn((c) => saysSerious(c) && criteriaIn(c.value).some((v) => criteria.includes(v))) ??
          `The report says “${criteriaText(criteria)}”`,
        "the report also says “Not serious”",
      );
    const claim = open.find(saysSerious);
    if (claim)
      return contradiction("seriousCheck", "seriousAnswer", quoted(claim), "the report says “Not serious”", "document");
  } else if (criteria.length || report.seriousAnswer === "YES") {
    const claim = open.find(saysNotSerious);
    if (claim)
      return contradiction(
        "seriousCheck",
        "seriousAnswer",
        quoted(claim),
        `the report says “${criteria.length ? criteriaText(criteria) : "Serious"}”`,
        "document",
      );
  }
  return [];
}
