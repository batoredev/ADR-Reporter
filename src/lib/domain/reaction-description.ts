// Item 7 (the description of the reaction) written from the finished form by fixed rules: every fact in it is a value
// in the form, so it can never disagree with the rest of the report.
import type { CaseFormValues } from "./case-form";
import { AGE_UNIT_LABELS, SERIOUSNESS_CRITERION_LABELS } from "./labels";
import { onlyPatientWords } from "./clinical-text";
import { formatForDisplay, parsePartialDate } from "./partial-date";

type DateValue = CaseFormValues["reactionStartDate"];
const exact = (d: DateValue) => !d.approx && /^\d{4}-\d{2}-\d{2}$/.test(d.value);
const shown = (d: DateValue) => `${d.approx ? "about " : ""}${formatForDisplay(d.value)}`;
/** "on 24 October 2026", "in October 2026", "around 24 October 2026". */
const when = (d: DateValue) =>
  d.approx ? `around ${formatForDisplay(d.value)}` : `${parsePartialDate(d.value)?.day ? "on" : "in"} ${shown(d)}`;
/** "Moxikind CV 1 gm (Amoxycillin & ...)" is written in full once, then as "Moxikind CV 1 gm". */
const shortName = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name;
/** Lower case for a word in a sentence; "BP", "IV" and names in capitals are kept. */
const inSentence = (text: string) => (/^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "Amoxicillin 250 mg tablets were stopped", "Crocin was stopped". */
const wasOrWere = (name: string) =>
  /\b(?:tablets|capsules|drops|injections|sachets|pills)$/i.test(name) ? "were" : "was";
/** The dose to write after a name: none when the name already says it ("Cetirizine 10 mg", 10 mg). */
export function doseBeside(name: string, dose: string): string {
  const plain = (text: string) => text.toLowerCase().replace(/\s+/g, "");
  const said = plain(dose);
  const at = /^\d/.test(said) && /[a-z]$/.test(said) ? plain(name).indexOf(said) : -1;
  if (at < 0) return dose;
  const before = plain(name)[at - 1] ?? "";
  const next = plain(name)[at + said.length] ?? "";
  // "50 mg" is not in "250 mg", nor "1 g" in "1 gel"; "250mgtablets" is only the spaces left out.
  return /[\d.]/.test(before) || (/g$/.test(said) && /^g/.test(said.replace(/^[\d.]+/, "")) && /[a-z]/.test(next))
    ? dose
    : "";
}
const NO_HISTORY = /^(?:none|nil|no)(?:\s+(?:(?:relevant|significant|known|other|past|medical)\s+)*history)?\.?$/i;
const list = (parts: string[]) =>
  parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
const ended = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

type Medicine = {
  name: string;
  dose: string;
  route: string;
  frequency: string;
  startDate: DateValue;
  stopDate: DateValue;
  ongoing: boolean;
  indication: string;
};
function course(m: Medicine): string {
  const regimen = [doseBeside(m.name, m.dose), m.route && inSentence(m.route), m.frequency].filter(Boolean).join(", ");
  const start = m.startDate.value,
    stop = m.stopDate.value;
  const dates =
    start && stop
      ? start === stop
        ? when(m.startDate)
        : `from ${shown(m.startDate)} to ${shown(m.stopDate)}`
      : start
        ? `from ${shown(m.startDate)}${m.ongoing ? ", and it is still being taken" : ""}`
        : stop
          ? `until ${shown(m.stopDate)}`
          : "";
  return [m.name + (regimen ? ` (${regimen})` : ""), m.indication && `for ${inSentence(m.indication)}`, dates]
    .filter(Boolean)
    .join(" ");
}

function patientWords(v: CaseFormValues): string {
  const gender = v.gender === "MALE" ? "male " : v.gender === "FEMALE" ? "female " : "";
  const unit = v.ageUnit ? AGE_UNIT_LABELS[v.ageUnit].replace(/s$/, "") : "";
  const age = v.ageValue && unit ? `${v.ageValue}-${unit}-old ` : "";
  const article = /^(?:8|11-|18-)/.test(age) ? "An" : "A";
  return `${article} ${age}${gender}patient${v.weightKg ? ` weighing ${v.weightKg} kg` : ""}`;
}

/**
 * The description, or "" when the reaction itself is not known yet. `notes` are the reporter's messages about the
 * reaction: one that says more than the form holds is added in quotation marks, as it was written. `undecided`: the
 * reporter does not know which of the suspected medicines it was.
 */
export function describeReaction(v: CaseFormValues, notes: string[] = [], undecided = false): string {
  const terms = v.reactionTerms.trim();
  if (!terms) return "";
  const suspects = v.suspectedMedicines.filter((m) => m.name.trim());
  const out: string[] = [];
  const who = patientWords(v);
  suspects.forEach((m, i) => out.push(`${i ? "The patient was also" : `${who} was`} given ${course(m)}.`));

  let after = "";
  const only = suspects.length === 1 ? suspects[0] : null;
  if (only && exact(only.startDate) && exact(v.reactionStartDate)) {
    const days = (Date.parse(v.reactionStartDate.value) - Date.parse(only.startDate.value)) / 86_400_000;
    if (days === 0) after = `, the day ${shortName(only.name)} ${wasOrWere(shortName(only.name))} started`;
    else if (days > 0)
      after = `, ${days} day${days === 1 ? "" : "s"} after ${shortName(only.name)} ${wasOrWere(shortName(only.name))} started`;
  }
  const onset = v.reactionStartDate.value ? ` ${when(v.reactionStartDate)}` : "";
  out.push(`${suspects.length ? "The patient" : who} developed ${inSentence(terms)}${onset}${after}.`);
  if (undecided && suspects.length > 1) out.push("It is not known which of these medicines caused the reaction.");

  const management = v.reactionManagement.trim();
  for (const m of suspects) {
    const name = shortName(m.name);
    const was = `${capital(name)} ${wasOrWere(name)}`;
    if (m.actionTaken === "DRUG_WITHDRAWN" && !/\bstopped\b/i.test(management)) out.push(`${was} stopped.`);
    if (m.actionTaken === "DOSE_REDUCED") out.push(`The dose of ${name} was reduced.`);
    if (m.actionTaken === "DOSE_INCREASED") out.push(`The dose of ${name} was increased.`);
    if (m.actionTaken === "DOSE_NOT_CHANGED") out.push(`${was} continued at the same dose.`);
  }
  if (management)
    out.push(`Management: ${ended(suspects.reduce((t, m) => t.replaceAll(m.name, shortName(m.name)), management))}`);

  if (v.seriousAnswer === "NO") out.push("The reaction was not serious.");
  else if (v.seriousnessCriteria.length)
    out.push(
      `The reaction was serious (${list(v.seriousnessCriteria.map((c) => SERIOUSNESS_CRITERION_LABELS[c].toLowerCase()))}).`,
    );
  else if (v.seriousAnswer === "YES") out.push("The reaction was serious.");

  const resolved = v.reactionStopDate.value ? ` ${when(v.reactionStopDate)}` : "";
  if (v.outcome === "RECOVERED") out.push(`The patient recovered${resolved}.`);
  if (v.outcome === "RECOVERED_WITH_SEQUELAE") out.push(`The patient recovered with sequelae${resolved}.`);
  if (v.outcome === "RECOVERING") out.push("The patient is recovering.");
  if (v.outcome === "NOT_RECOVERED") out.push("The patient has not recovered.");
  if (v.outcome === "FATAL") out.push(`The patient died${v.deathDate.value ? ` ${when(v.deathDate)}` : ""}.`);

  for (const m of suspects) {
    const was = `${capital(shortName(m.name))} ${wasOrWere(shortName(m.name))}`;
    if (m.rechallenge === "YES") out.push(`${was} given again and the reaction came back.`);
    if (m.rechallenge === "NO") out.push(`${was} given again and the reaction did not come back.`);
    if (m.rechallenge === "EFFECT_UNKNOWN") out.push(`${was} given again; the effect is not known.`);
    if (m.rechallenge === "NOT_REINTRODUCED") out.push(`${was} not given again.`);
  }

  const others = v.concomitantProducts.filter((m) => m.name.trim());
  const treating = others.filter((m) => m.usedToTreatReaction);
  const unsaid = treating.filter((m) => !management.toLowerCase().includes(shortName(m.name).toLowerCase()));
  if (unsaid.length) out.push(`Given to treat the reaction: ${unsaid.map(course).join("; ")}.`);
  const taken = others.filter((m) => !m.usedToTreatReaction);
  if (taken.length) out.push(`Other medicines taken: ${taken.map(course).join("; ")}.`);

  const tests = v.investigations.filter((i) => i.testName.trim());
  if (tests.length)
    out.push(
      `Investigations: ${tests.map((i) => [i.testName, i.result, i.date.value && `(${shown(i.date)})`].filter(Boolean).join(" ")).join("; ")}.`,
    );
  const history = v.medicalHistory.trim();
  if (NO_HISTORY.test(history)) out.push("No relevant medical history.");
  else if (history) out.push(`Relevant history: ${ended(capital(history))}`);

  // The reporter's own words, when they say more about the reaction than the form holds.
  const said = out.join(" ").toLowerCase();
  for (const note of notes) {
    const words = reactionPart(note);
    const extra = (words.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !said.includes(w) && !COMMON.has(w));
    if (extra.length >= 2 && !out.some((s) => s.includes(words))) out.push(`In the reporter's words: "${words}".`);
  }
  return out.join(" ").slice(0, 4000);
}

const COMMON = new Set(
  "about after again also around been before began developed from have hours into noticed over patient reaction seen since some started that then there they this took taking today were when which with yesterday days weeks ".split(
    " ",
  ),
);
/** The message without the patient's initials, age and weight at its start. */
function reactionPart(note: string): string {
  const parts = note.trim().split(/,\s*/);
  while (parts.length > 1 && onlyPatientWords(parts[0])) parts.shift();
  return onlyPatientWords(parts.join(", "))
    ? ""
    : parts
        .join(", ")
        .replace(/[."]+$/, "")
        .replaceAll('"', "'");
}
