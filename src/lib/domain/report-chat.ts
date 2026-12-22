import { z } from "zod";
import {
  caseFormSchema,
  emptySuspectedMedicine,
  emptyConcomitantProduct,
  emptyInvestigation,
  CASE_UNKNOWABLE,
  SUSPECTED_UNKNOWABLE,
  CONCOMITANT_UNKNOWABLE,
  INVESTIGATION_UNKNOWABLE,
  type CaseFormValues,
} from "./case-form";
import * as labels from "./labels";
import type { ReporterProfile } from "./completeness";
import {
  bestMedicineName,
  frequencyCode,
  inferRoute,
  medicineKey,
  normalizeRoute,
  sameMedicine,
  tidyMedicineName,
  correctMedicineSpelling,
} from "./medicines";
import { isRecognised, type MedicinePair, type MedicineRecord } from "./pack-groups";
import { formatForDisplay, isValidPartialDate } from "./partial-date";
import { parseIndianDate } from "./clinical-text";

export const UPLOAD_LIMITS = {
  files: 20,
  fileBytes: 10 * 1024 * 1024,
  batchBytes: 50 * 1024 * 1024,
  pagesPerPdf: 20,
  pagesPerBatch: 100,
};
/** Attempts per page before it is marked failed; AI services often refuse briefly when busy. */
export const MAX_READ_ATTEMPTS = 5;
/** The form has room for this many suspected medicines. */
export const MAX_SUSPECTED = 10;
export type EntityKind = "case" | "medicine" | "investigation";
/** TREATMENT: a concomitant product given to treat the reaction (printed under item 7 of the PvPI form). */
export type MedicineRole = "SUSPECTED" | "CONCOMITANT" | "TREATMENT" | "SKIP";
export const MEDICINE_ROLES = ["SUSPECTED", "CONCOMITANT", "TREATMENT", "SKIP"] as const;
export const ROLE_LABELS: Record<MedicineRole, string> = {
  SUSPECTED: "Suspected of causing the reaction",
  CONCOMITANT: "Another medicine the patient was taking",
  TREATMENT: "Given to treat the reaction",
  SKIP: "Not relevant to this report",
};
/** Medicines are keyed by ingredient, so "Cap. Amoxycillin 500mg" and "amoxicillin" are one entity. */
export const entityKey = (kind: EntityKind, name: string) =>
  kind === "case"
    ? "case"
    : kind === "medicine"
      ? `medicine:${medicineKey(name)}`
      : `${kind}:${name.trim().toLowerCase().replace(/\s+/g, " ")}`;

export const CASE_FIELDS: Record<string, string> = {
  patientInitials: "Patient initials",
  ageValue: "Age at onset",
  ageUnit: "Age unit",
  dateOfBirth: "Date of birth",
  gender: "Gender",
  weightKg: "Weight (kg)",
  reactionTerms: "Reaction or symptoms",
  reactionStartDate: "Reaction start date",
  reactionStopDate: "Reaction stop date",
  reactionOngoing: "Reaction ongoing",
  reactionDescription: "Reaction description",
  reactionManagement: "Reaction management",
  medicalHistory: "Medical and medication history",
  historyFlags: "Relevant history",
  seriousAnswer: "Is the reaction serious?",
  seriousnessCriteria: "Seriousness criteria",
  deathDate: "Date of death",
  outcome: "Outcome",
  additionalInformation: "Additional information",
};
export const MED_FIELDS: Record<string, string> = {
  name: "Medicine name",
  manufacturer: "Manufacturer",
  batchLot: "Batch or lot",
  expiryDate: "Expiry date",
  dose: "Dose",
  route: "Route",
  frequency: "Frequency",
  startDate: "Date started",
  stopDate: "Date stopped",
  ongoing: "Still being taken",
  indication: "Indication",
  actionTaken: "Action taken",
  rechallenge: "Reaction on reintroduction",
  rechallengeDose: "Reintroduction dose",
  usedToTreatReaction: "Used to treat the reaction",
};
export const TEST_FIELDS: Record<string, string> = {
  testName: "Test name",
  result: "Result and units",
  date: "Test date",
};
export const DATE_FIELDS = new Set([
  "dateOfBirth",
  "reactionStartDate",
  "reactionStopDate",
  "deathDate",
  "expiryDate",
  "startDate",
  "stopDate",
  "date",
]);
export const BOOLEAN_FIELDS = new Set(["reactionOngoing", "ongoing", "usedToTreatReaction"]);
/** Free-text fields where the reporter's own words are kept in full when they answer the question. */
export const LONG_TEXT_FIELDS = new Set([
  "reactionDescription",
  "reactionManagement",
  "medicalHistory",
  "additionalInformation",
]);
export const ARRAY_FIELDS = new Set(["historyFlags", "seriousnessCriteria"]);
export const FIELD_OPTIONS: Record<string, Record<string, string>> = {
  ageUnit: labels.AGE_UNIT_LABELS,
  gender: labels.GENDER_LABELS,
  seriousAnswer: labels.SERIOUS_ANSWER_LABELS,
  outcome: labels.OUTCOME_LABELS,
  actionTaken: labels.ACTION_TAKEN_LABELS,
  rechallenge: labels.RECHALLENGE_LABELS,
  historyFlags: labels.HISTORY_FLAG_LABELS,
  seriousnessCriteria: labels.SERIOUSNESS_CRITERION_LABELS,
};

export interface ChatFact {
  id: string;
  entity: EntityKind;
  entityKey: string;
  entityName: string;
  field: string;
  value: string;
  quote: string;
  approximate: boolean;
  uncertain: boolean;
  documentId?: string;
  documentName?: string;
  sourcePage?: number;
  itemId?: string;
  messageId?: string;
  /** An answer taken word for word because it could not be understood (not an AI reading). */
  asWritten?: boolean;
  /** The other reading of the same print, when two readings of a photo differ ("NND0361A" and "HND0361A"). */
  alternative?: string;
  /** For a date given in words ("yesterday", "2 days after the prescription"): what it was counted from. */
  dateBasis?: string;
}
export const NOTE_KINDS = [
  "UNCLEAR",
  "CONFLICT",
  "HELD",
  "INVALID",
  "SIMILAR",
  "UNDECIDED",
  "INFERRED",
  "MERGED",
  "CHANGED",
  /** The suspected medicine was taken to be the only medicine in the report; the reporter has not named it. */
  "PRESUMED",
] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
/** Kinds the reporter should look at before confirming; the others only explain what the app did. */
export const ATTENTION_KINDS: NoteKind[] = [
  "UNCLEAR",
  "CONFLICT",
  "HELD",
  "INVALID",
  "SIMILAR",
  "UNDECIDED",
  "PRESUMED",
];

/** Something the app decided while filling the report, shown at the final confirmation. */
export interface ChatNote {
  /** Field path the note is about (as used for provenance), or a document/medicine key. */
  key: string;
  kind: NoteKind;
  label: string;
  /** The raw value the note refers to; the note is hidden once the field holds something else. */
  value: string;
  message: string;
  documentId?: string;
}

export interface ChatState {
  /** USED: filled into the report. SKIPPED: not used. HELD: from a document that may belong to another patient. */
  decisions: Record<string, "USED" | "SKIPPED" | "HELD">;
  roles: Record<string, MedicineRole>;
  entities: Record<string, { rowId: string; list: "suspectedMedicines" | "concomitantProducts" | "investigations" }>;
  deferred: string[];
  identityConfirmed: string[];
  notes: ChatNote[];
  /** Unanswerable attempts per question, so the assistant never repeats a question forever. */
  attempts: Record<string, number>;
  /** The reporter chose to skip optional questions. */
  skipOptional: boolean;
  /**
   * A medicine recorded as suspected because it was the only medicine in the report, not because the reporter
   * said so. If more medicines appear later, the reporter is asked which one is suspected instead.
   */
  inferredSuspect?: string;
  /** Medicines recorded as suspected only because it is not known which one caused the reaction. */
  undecided: string[];
  /** What the photos say about each medicine, one entry per medicine however many photos show it. */
  medicines: Record<string, MedicineRecord>;
  /** Names that may be one medicine, with the reporter's answer. The key is "one medicine's key|the other's". */
  pairs: Record<string, MedicinePair>;
  /**
   * Medicine rows the assistant added to the form. Any other row was typed by the reporter, and two of those are joined
   * only when they are the same entry twice.
   */
  made?: string[];
}
const emptyState = (): ChatState => ({
  decisions: {},
  roles: {},
  entities: {},
  deferred: [],
  identityConfirmed: [],
  notes: [],
  attempts: {},
  skipOptional: false,
  undecided: [],
  medicines: {},
  pairs: {},
});

/** The question which medicine is suspected. */
export const SUSPECT_QUESTION = `${entityKey("medicine", "")}.name`;
/** Kept with the questions put aside: this medicine was said not to be the suspected one, and is not offered again. */
export const notSuspected = (medicine: string) => `${medicine}.suspected`;

/** What the documents say about a medicine that the form has no field for, used to ask with context. */
export interface MedicineHint {
  key: string;
  name: string;
  /** The date written on the prescription that lists the medicine (ISO). */
  prescribed?: string;
  /** The course written on the prescription ("5 days", "2 weeks"). */
  duration?: string;
}
export function chatState(raw: unknown): ChatState {
  // Each part falls back on its own, so one unreadable part never wipes the rest of the conversation state.
  const parsed = z
    .object({
      decisions: z
        .record(z.string(), z.enum(["USED", "SKIPPED", "HELD"]))
        .catch({})
        .default({}),
      roles: z.record(z.string(), z.enum(MEDICINE_ROLES)).catch({}).default({}),
      entities: z
        .record(
          z.string(),
          z.object({
            rowId: z.string(),
            list: z.enum(["suspectedMedicines", "concomitantProducts", "investigations"]),
          }),
        )
        .catch({})
        .default({}),
      deferred: z.array(z.string()).catch([]).default([]),
      identityConfirmed: z.array(z.string()).catch([]).default([]),
      notes: z
        .array(
          z.object({
            key: z.string(),
            kind: z.enum(NOTE_KINDS),
            label: z.string(),
            value: z.string(),
            message: z.string(),
            documentId: z.string().optional(),
          }),
        )
        .catch([])
        .default([]),
      attempts: z.record(z.string(), z.number()).catch({}).default({}),
      skipOptional: z.boolean().catch(false).default(false),
      inferredSuspect: z.string().optional().catch(undefined),
      undecided: z.array(z.string()).catch([]).default([]),
      medicines: z
        .record(
          z.string(),
          z.object({
            name: z.string(),
            edited: z.boolean().optional(),
            prescribed: z.string().optional(),
            brand: z.string().optional(),
            composition: z.string().optional(),
            spellings: z.array(z.string()),
            packs: z.array(
              z.object({
                name: z.string().optional(),
                batch: z.string().optional(),
                alternative: z.string().optional(),
                expiry: z.string().optional(),
                manufacturer: z.string().optional(),
                photos: z.array(z.string()),
              }),
            ),
            documents: z.array(z.string()),
          }),
        )
        .catch({})
        .default({}),
      pairs: z
        .record(
          z.string(),
          z.object({ a: z.string(), b: z.string(), answer: z.enum(["SAME", "DIFFERENT"]).optional().catch(undefined) }),
        )
        .catch({})
        .default({}),
      made: z.array(z.string()).catch([]).default([]),
    })
    .safeParse(raw ?? {});
  return parsed.success ? parsed.data : emptyState();
}
/** Adds or replaces the note for a key and kind. */
export function setNote(state: ChatState, note: ChatNote) {
  // Replaced in place, so re-applying the same notes never reorders (and needlessly re-saves) the state.
  const index = state.notes.findIndex((n) => n.key === note.key && n.kind === note.kind);
  if (index >= 0) state.notes[index] = note;
  else state.notes = [...state.notes, note].slice(-300);
}
/** A stored value as the reporter should read it: labels instead of codes, dates in words. */
export function displayValue(field: string, raw: string): string {
  if (!raw) return "";
  if (BOOLEAN_FIELDS.has(field)) return raw === "true" ? "Yes" : raw === "false" ? "No" : raw;
  if (ARRAY_FIELDS.has(field)) {
    try {
      const items = JSON.parse(raw);
      if (Array.isArray(items)) return items.map((i) => FIELD_OPTIONS[field]?.[i] ?? String(i)).join(", ");
    } catch {}
  }
  if (FIELD_OPTIONS[field]?.[raw]) return FIELD_OPTIONS[field][raw];
  if (DATE_FIELDS.has(field) && isValidPartialDate(raw)) return formatForDisplay(raw);
  return raw;
}
export function fieldLabel(fact: Pick<ChatFact, "entity" | "field">) {
  return (
    (fact.entity === "case" ? CASE_FIELDS : fact.entity === "medicine" ? MED_FIELDS : TEST_FIELDS)[fact.field] ??
    fact.field
  );
}
export function permittedField(kind: EntityKind, field: string) {
  return Object.hasOwn(kind === "case" ? CASE_FIELDS : kind === "medicine" ? MED_FIELDS : TEST_FIELDS, field);
}
export function factKey(f: Pick<ChatFact, "entityKey" | "field">) {
  return `${f.entityKey}.${f.field}`;
}

const FILLER_WORDS = new Set(["and", "with", "the", "of", "a", "an", "on", "in", "to", "had", "has", "have"]);
/** Unless negated ("no liver problems", "not serious"). Only the cue itself is matched. */
const unless = (negation: string, pattern: string) =>
  new RegExp(`(?<=^(?!.*\\b(?:${negation})\\b).*)\\b(?:${pattern})`, "i");
const NEGATED_FINDING = "no|not|denies|denied|without|normal|nil|none";
/** Words that make a listed option clear in its source quote. */
const ENUM_CUES: Record<string, RegExp> = {
  "actionTaken:DRUG_WITHDRAWN": /\b(?:stop\w*|discontinu\w*|withdr\w*|withheld|ceased|held|taken off)\b/i,
  "actionTaken:DOSE_REDUCED": /\b(?:reduc\w*|lower\w*|decreas\w*|taper\w*)\b/i,
  "actionTaken:DOSE_INCREASED": /\b(?:increas\w*|raised|higher dose)\b/i,
  "actionTaken:DOSE_NOT_CHANGED": /\b(?:continu\w*|unchanged|not changed|same dose|kept on)\b/i,
  "outcome:RECOVERED": unless(
    "not (?:\\w+ )?(?:recovered|resolved|cleared|subsided|fine|well|normal)|almost|nearly|partly|partially|mostly",
    "recovered|resolved|cleared|disappeared|subsided|fine now|well now|back to normal",
  ),
  "outcome:RECOVERING": /\b(?:recovering|improv\w*|better|settling|resolving)\b/i,
  "outcome:NOT_RECOVERED":
    /\b(?:not (?:yet )?(?:recovered|resolved|better|improved)|no improvement|persist\w*|wors\w*|ongoing|still)\b/i,
  "outcome:RECOVERED_WITH_SEQUELAE": /\b(?:sequel\w*|scar\w*|permanent|residual|lasting)\b/i,
  "outcome:FATAL": /\b(?:died|death|fatal|expired|passed away)\b/i,
  "seriousAnswer:NO": /\b(?:not serious|non[- ]?serious|mild|minor|no)\b/i,
  "seriousAnswer:YES": unless(
    "not serious|non[- ]?serious|not life",
    "serious|hospital\\w*|admitted|life[- ]threatening|death|died|disab\\w*|icu",
  ),
  "rechallenge:NOT_REINTRODUCED":
    /\b(?:not (?:given|restarted|re-?started|reintroduced|used|taken) again|not (?:reintroduced|re-?started|resumed)|never (?:given|restarted|used|taken) again|never (?:restarted|resumed)|no rechallenge|not re-?challenged)\b/i,
  "rechallenge:YES": unless("not|never|didn'?t|no recurrence", "came back|recurred|reappeared|returned|happened again"),
  "rechallenge:NO":
    /\b(?:did not (?:come back|recur|reappear|return)|didn'?t (?:come back|recur|reappear|return)|(?:never|not) (?:came back|recurred|reappeared|returned)|no recurrence)\b/i,
  "historyFlags:ALLERGY": unless(NEGATED_FINDING, "allerg\\w*"),
  "historyFlags:PREGNANCY": unless(NEGATED_FINDING, "pregnan\\w*"),
  "historyFlags:ADDICTION": unless(NEGATED_FINDING, "addict\\w*|alcohol\\w*|smok\\w*|tobacco|drug abuse|substance"),
  "historyFlags:HEPATIC_DYSFUNCTION": unless(NEGATED_FINDING, "liver|hepat\\w*|cirrhosis|jaundice"),
  "historyFlags:RENAL_DYSFUNCTION": unless(NEGATED_FINDING, "kidney|renal|ckd|dialysis|nephr\\w*"),
  "seriousnessCriteria:DEATH": /\b(?:died|death|fatal|expired|passed away)\b/i,
  "seriousnessCriteria:LIFE_THREATENING": unless("not", "life[- ]threatening"),
  "seriousnessCriteria:HOSPITALISATION": unless(NEGATED_FINDING, "hospital\\w*|admitted|admission|icu"),
  "seriousnessCriteria:DISABILITY": unless(NEGATED_FINDING, "disab\\w*|incapacit\\w*"),
  "seriousnessCriteria:CONGENITAL_ANOMALY": unless(NEGATED_FINDING, "congenital|birth defect"),
  "seriousnessCriteria:OTHER_MEDICALLY_IMPORTANT": /\b(?:medically important|important medical)\b/i,
};

// Words that change nothing in a short answer to each question. With any other word ("advised to stop", "almost
// recovered", "came back to the clinic") the answer says something more, and is read in full.
const PLAIN = "yes|it|its|is|it's|the|has|been|have|now|and|completely|fully|totally|same|again|yet|today|all";
const PLAIN_WORDS: Record<string, RegExp> = {
  outcome: new RegExp(
    `^(?:${PLAIN}|patient|pt|he|she|they|are|child|baby|reaction|symptoms|condition|everything|well|much|bit|a|little|slowly|gradually|still|getting|feeling)$`,
    "i",
  ),
  actionTaken: new RegExp(
    `^(?:${PLAIN}|was|were|we|i|he|she|they|patient|pt|doctor|doctors|dr|by|medicine|medication|drug|tablets?|tabs?|capsules?|caps?|injection|syrup|drops|spray|cream|ointment|dose|at|once|immediately|to|from|half|\\d+(?:\\.\\d+)?(?:mg|mcg|g|ml)?|mg|mcg|ml|g|od|bd|tds|daily|this|that)$`,
    "i",
  ),
  rechallenge: new RegExp(
    `^(?:${PLAIN}|was|reaction|rash|itching|symptoms|medicine|drug|when|on|after|given|restarted|restarting|but)$`,
    "i",
  ),
};

/**
 * The one listed option a short answer clearly says ("better now": Recovering; "not given again": Not reintroduced;
 * "stopped it": Drug withdrawn), or null when none or several fit, the cue is negated ("not stopped"), or any word is
 * left that could change it. `medicine` is the medicine the question is about.
 */
export function cuedOption(field: string, text: string, medicine = ""): string | null {
  const v = text.trim();
  if (!v || v.split(/\s+/).length > 8 || !FIELD_OPTIONS[field]) return null;
  const fits = Object.keys(FIELD_OPTIONS[field]).filter((option) => {
    const found = ENUM_CUES[`${field}:${option}`]?.exec(v);
    return found && !/(?:\b(?:not|never|no)|n't)\s*$/i.test(v.slice(0, found.index));
  });
  if (fits.length !== 1) return null;
  const plain = PLAIN_WORDS[field];
  if (!plain) return fits[0];
  if (v.includes("?")) return null;
  const own = new Set(medicine.toLowerCase().split(/[^a-z0-9]+/));
  const negative = ["NO", "NOT_REINTRODUCED"].includes(fits[0]);
  const left = v.replace(new RegExp(ENUM_CUES[`${field}:${fits[0]}`].source, "gi"), " ");
  return left
    .toLowerCase()
    .split(/[^a-z0-9.']+/)
    .map((word) => word.replace(/^\.+|\.+$/g, ""))
    .every((word) => !word || plain.test(word) || own.has(word) || (negative && word === "no"))
    ? fits[0]
    : null;
}

/**
 * The history flags a history text states ("10 weeks pregnant", "CKD on dialysis", "allergic to sulfa drugs"), each
 * part read on its own so "no allergies, known CKD" gives renal only. Occasional alcohol is not addiction, so that
 * flag is left to the reporter.
 */
export function historyFlagsIn(text: string): string[] {
  const parts = text.split(/[.;,]|\band\b|\bbut\b/i);
  return ["ALLERGY", "PREGNANCY", "HEPATIC_DYSFUNCTION", "RENAL_DYSFUNCTION"].filter((flag) =>
    parts.some((p) => ENUM_CUES[`historyFlags:${flag}`].test(p)),
  );
}

/**
 * Whether a value stands in a quote as whole words, whatever the spaces and signs ("Sun Pharma" in "SUNPHARMA Ltd"):
 * "OD" is not in "today", nor "BD" in "abdomen".
 */
function holdsWords(quote: string, value: string): boolean {
  const words = quote.match(/[a-z]+|\d+/g) ?? [];
  const wanted = value.replace(/[^a-z0-9]/g, "");
  return words.some((_, from) => {
    let text = "";
    for (const word of words.slice(from)) {
      text += word;
      if (text === wanted || text === `${wanted}s`) return true;
      if (text.length > wanted.length) return false;
    }
    return false;
  });
}
/** Conservative quote checks flag transformations; they never certify what an image says. */
export function needsEvidenceCheck(field: string, value: string, quote: string): boolean {
  if (!quote.trim()) return true;
  const numbers = (text: string) => (text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n)));
  const known = new Set(numbers(quote));
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  if (DATE_FIELDS.has(field)) {
    // A pack's manufacturing date read as its expiry date.
    if (field === "expiryDate" && /\b(?:mfg|mfd|manufactur\w*)\b/i.test(quote) && !/\bexp/i.test(quote)) return true;
    months.forEach((month, index) => {
      if (new RegExp(`\\b${month}[a-z]*\\b`, "i").test(quote)) known.add(String(index + 1));
    });
    // Dates are read day first, as written in India ("10/11/26" is 10 November 2026); "26" stands for 2026,
    // and a day and month with no year ("on 12/11") belongs to this year or the last.
    for (const short of quote.match(/(?<=[/.-])\d{2}\b/g) ?? []) known.add(String(2000 + Number(short)));
    // A numeric date read month first ("10/12/2026" saved as 12 October) is wrong under the day-first convention.
    // A range ("from 8/11/2026 to 11/11/2026") is right for either of its dates.
    const dayFirst = (quote.match(/\b\d{1,2}[/.-]\d{1,2}[/.-](?:\d{4}|\d{2})\b/g) ?? [])
      .map((text) => parseIndianDate(text))
      .filter(Boolean);
    if (dayFirst.length && value.length === 10 && !dayFirst.includes(value)) return true;
    if (/\b\d{1,2}[/.-]\d{1,2}\b(?![/.-]\d)|\b\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,}\b(?!\s+\d)/i.test(quote)) {
      const year = new Date().getFullYear();
      known.add(String(year));
      known.add(String(year - 1));
    }
    return numbers(value).some((n) => !known.has(n));
  }
  if (numbers(value).some((n) => !known.has(n))) return true;
  // A licence number, price or barcode read as the batch number.
  if (
    field === "batchLot" &&
    /\b(?:lic|licen[cs]e|mrp|price|rs)\b|₹/i.test(quote) &&
    !/\b(?:batch|b\.?\s*no|lot)\b/i.test(quote)
  )
    return true;
  if (field === "weightKg" && /\blbs?\b|\bpounds?\b/i.test(quote.replace(/(\d)([a-z])/gi, "$1 $2"))) return true;
  const canonical = (text: string) =>
    text
      .toLowerCase()
      .replace(/\b(?:cap|caps|capsules)\b/g, "capsule")
      .replace(/\b(?:tab|tabs|tablets)\b/g, "tablet");
  if (field === "name") {
    const tokens = (text: string) =>
      (text.toLowerCase().match(/[a-z]+/g) ?? []).map(
        (t) =>
          (
            ({
              cap: "capsule",
              caps: "capsule",
              capsules: "capsule",
              tab: "tablet",
              tabs: "tablet",
              tablets: "tablet",
            }) as Record<string, string>
          )[t] ?? t,
      );
    // Misspelt form words count as written ("nassal spary" supports "nasal spray").
    const clean = (text: string) => correctMedicineSpelling(tidyMedicineName(text)).name;
    const sourceTokens = new Set(tokens(clean(quote)));
    return tokens(clean(value)).some((token) => !sourceTokens.has(token));
  }
  // A listed option is clear when the words say it ("flutifer was stopped": Drug withdrawn).
  const cue = ENUM_CUES[`${field}:${value}`];
  if (cue) return !cue.test(quote);
  if (ARRAY_FIELDS.has(field)) {
    try {
      const items: unknown = JSON.parse(value);
      if (Array.isArray(items) && items.length)
        return !items.every((item) => ENUM_CUES[`${field}:${String(item)}`]?.test(quote));
    } catch {}
    return true;
  }
  if (holdsWords(canonical(quote), canonical(value))) return false;
  // Free text made of the reporter's own words ("nose bleeding and headache" as "nose bleeding, headache").
  if (!FIELD_OPTIONS[field] && !BOOLEAN_FIELDS.has(field)) {
    const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !FILLER_WORDS.has(w));
    const source = new Set(words(quote));
    const own = words(value);
    if (own.length && own.every((w) => source.has(w))) return false;
  }
  // "nassal spary" clearly says Nasal.
  if (field === "route" && inferRoute([quote])?.route === normalizeRoute(value)) return false;
  if (BOOLEAN_FIELDS.has(field)) {
    // A yes/no reading is clear only when the words say it.
    const cues: Record<string, RegExp> = {
      "usedToTreatReaction:true":
        /\b(?:treat(?:ed|ment)?|reliev\w*|to control|managed with|for (?:it|this|that|the (?:reaction|rash|itch\w*|symptoms?|swelling|allergy|hives|urticaria)))\b/i,
      "ongoing:true": /\b(?:still|continu\w*|ongoing|daily|regularly|currently|every day|is on|remains on)\b/i,
      "ongoing:false": /\b(?:stopped|discontinued|withdrawn|withheld|no longer|completed|finished)\b/i,
      "reactionOngoing:true":
        /\b(?:still|ongoing|persist\w*|continu\w*|not (?:yet )?(?:resolved|recovered|better|gone))\b/i,
      "reactionOngoing:false": /\b(?:resolved|recovered|stopped|subsided|disappeared|gone|settled|cleared)\b/i,
    };
    return !cues[`${field}:${value}`]?.test(quote);
  }
  if (field === "ageUnit") {
    const patterns: Record<string, RegExp> = {
      YEARS: /\b(?:y|yr|yrs|years?)\b/i,
      MONTHS: /\b(?:mo|mos|months?)\b/i,
      WEEKS: /\b(?:w|wk|wks|weeks?)\b/i,
      DAYS: /\b(?:d|days?)\b/i,
    };
    return !patterns[value]?.test(quote.replace(/(\d)([a-z])/gi, "$1 $2"));
  }
  if (field === "gender")
    return !(
      {
        MALE: /\b(?:m|male|man|boy|gentleman|mr|he|his|him)\b/i,
        FEMALE: /\b(?:f|female|woman|girl|lady|mrs|ms|miss|she|her)\b/i,
        OTHER: /\bother\b/i,
      } as Record<string, RegExp>
    )[value]?.test(quote);
  return true;
}
/**
 * A medicine name as saved: exactly as written or read, any medicine, listed or not. Only misspelt dosage-form
 * words are tidied ("nassal spary" → "nasal spray"); the reference list links duplicates but never renames.
 */
export const medicineDisplayName = (name: string) => tidyMedicineName(name);

/** Joins a medicine key and the prescription line it was read from, for a second line of one ingredient. */
export const LINE = "#line:";
/** Joins a medicine key and a pack's name, for a pack of another type or salt than the prescription says. */
export const PRODUCT = "#product:";

export function rowFor(
  values: CaseFormValues,
  state: ChatState,
  fact: Pick<ChatFact, "entity" | "entityKey" | "entityName">,
) {
  const saved = state.entities[fact.entityKey];
  if (saved) {
    const index = values[saved.list].findIndex((r) => r.id === saved.rowId);
    if (index >= 0) return { list: saved.list, index };
  }
  // A line of a prescription that shares its ingredient with another line, or a pack of another type or salt, has
  // only the entry made for it.
  if (fact.entityKey.includes(LINE) || fact.entityKey.includes(PRODUCT)) return null;
  for (const list of fact.entity === "medicine"
    ? (["suspectedMedicines", "concomitantProducts"] as const)
    : (["investigations"] as const)) {
    const index = values[list].findIndex(
      (row) => entityKey(fact.entity, "name" in row ? row.name : row.testName) === fact.entityKey,
    );
    if (index >= 0) return { list, index };
  }
  // A one-letter spelling difference in a long medicine name ("cetrizine") is the same medicine.
  if (fact.entity === "medicine" && fact.entityName)
    for (const list of ["suspectedMedicines", "concomitantProducts"] as const) {
      const index = values[list].findIndex((row) => row.name && sameMedicine(row.name, fact.entityName));
      if (index >= 0) return { list, index };
    }
  return null;
}

/**
 * The suspected medicine the reporter has not named: recorded as suspected only because it was the only medicine in
 * the report. It stays provisional, to be checked, until the reporter names it as suspected, answers which medicine
 * is suspected, or moves or removes it in the form. Null when every suspected medicine was the reporter's choice.
 */
export function presumedSuspect(values: CaseFormValues, state: ChatState): { rowId: string; name: string } | null {
  if (!state.inferredSuspect) return null;
  const at = rowFor(values, state, { entity: "medicine", entityKey: state.inferredSuspect, entityName: "" });
  const row = at?.list === "suspectedMedicines" ? values.suspectedMedicines[at.index] : null;
  return row?.id && row.name.trim() ? { rowId: row.id, name: row.name } : null;
}
export function readFactValue(values: CaseFormValues, state: ChatState, fact: ChatFact): string {
  const row =
    fact.entity === "case"
      ? values
      : (() => {
          const r = rowFor(values, state, fact);
          return r ? values[r.list][r.index] : null;
        })();
  const value = row ? (row as unknown as Record<string, unknown>)[fact.field] : undefined;
  if (value === undefined || value === null) return "";
  if (typeof value === "object" && "value" in value) return String(value.value);
  if (Array.isArray(value)) return value.length ? JSON.stringify(value) : "";
  return typeof value === "boolean" ? String(value) : String(value);
}
export function parsedFactValue(field: string, value: string, approximate = false): unknown {
  if (DATE_FIELDS.has(field)) {
    if (!isValidPartialDate(value)) throw new Error("Enter a valid date, month and year, or year.");
    return { value, approx: approximate };
  }
  if (BOOLEAN_FIELDS.has(field)) {
    if (!/^(true|false)$/.test(value)) throw new Error("Choose yes or no.");
    return value === "true";
  }
  if (ARRAY_FIELDS.has(field)) {
    let a: unknown;
    try {
      a = JSON.parse(value);
    } catch {
      throw new Error("Choose the applicable options.");
    }
    if (!Array.isArray(a) || a.some((v) => typeof v !== "string" || !Object.hasOwn(FIELD_OPTIONS[field], v)))
      throw new Error("Choose the applicable options.");
    return [...new Set(a)];
  }
  if (FIELD_OPTIONS[field] && !Object.hasOwn(FIELD_OPTIONS[field], value))
    throw new Error("Choose one of the listed options.");
  return value.trim();
}
/** Whitelist first, validate the complete form afterwards. No protected properties can be written. */
export function putFact(values: CaseFormValues, state: ChatState, fact: ChatFact, value: string) {
  if (!permittedField(fact.entity, fact.field)) throw new Error("This field cannot be filled here.");
  // An entry the assistant made for this very medicine (one line of a prescription) is its own, whatever its name.
  const saved = state.entities[fact.entityKey];
  const own =
    saved &&
    (saved.rowId === `chat-new:${fact.entityKey}` || Boolean(state.made?.includes(saved.rowId))) &&
    values[saved.list].some((row) => row.id === saved.rowId);
  if (
    fact.entity === "medicine" &&
    !own &&
    [...values.suspectedMedicines, ...values.concomitantProducts].filter(
      (row) => entityKey("medicine", row.name) === fact.entityKey,
    ).length > 1
  )
    throw new Error("More than one existing medicine entry has this name. Check the matching entry in the form.");
  let row: Record<string, unknown>;
  let location: ReturnType<typeof rowFor> = null;
  if (fact.entity === "case") row = values as unknown as Record<string, unknown>;
  else {
    location = rowFor(values, state, fact);
    if (!location) {
      if (fact.entity === "medicine") {
        const role = state.roles[fact.entityKey];
        if (!role || role === "SKIP") throw new Error(`Choose how ${fact.entityName} belongs in this report.`);
        const list = role === "SUSPECTED" ? "suspectedMedicines" : "concomitantProducts";
        if (values[list].length >= (list === "suspectedMedicines" ? MAX_SUSPECTED : 20))
          throw new Error(
            `A report can include at most ${list === "suspectedMedicines" ? `${MAX_SUSPECTED} suspected medicines` : "20 concomitant products"}.`,
          );
        values[list].push({
          ...(list === "suspectedMedicines"
            ? emptySuspectedMedicine()
            : { ...emptyConcomitantProduct(), usedToTreatReaction: role === "TREATMENT" }),
          name: medicineDisplayName(fact.entityName),
          id: `chat-new:${fact.entityKey}`,
        } as never);
        location = { list, index: values[list].length - 1 };
      } else {
        if (values.investigations.length >= 20) throw new Error("A report can include at most 20 investigations.");
        values.investigations.push({
          ...emptyInvestigation(),
          testName: fact.entityName,
          id: `chat-new:${fact.entityKey}`,
        });
        location = { list: "investigations", index: values.investigations.length - 1 };
      }
    }
    const rowId = values[location.list][location.index].id;
    if (rowId) state.entities[fact.entityKey] = { list: location.list, rowId };
    row = values[location.list][location.index] as unknown as Record<string, unknown>;
    if (!Object.hasOwn(row, fact.field)) throw new Error("This field does not apply to the selected row type.");
  }
  const parsedValue = parsedFactValue(fact.field, value, fact.approximate);
  // Keep the most informative name for the same medicine ("Amoxicillin 500 mg capsule" over "amoxicillin").
  row[fact.field] =
    fact.entity === "medicine" && fact.field === "name"
      ? medicineDisplayName(bestMedicineName([typeof row.name === "string" ? row.name : "", String(parsedValue)]))
      : fact.field === "route" && typeof parsedValue === "string"
        ? normalizeRoute(parsedValue)
        : parsedValue;
  if (fact.field === "stopDate" && (parsedValue as { value?: string }).value) row.ongoing = false;
  if (fact.field === "reactionStopDate" && (parsedValue as { value?: string }).value) row.reactionOngoing = false;
  if (fact.field === "ongoing" && parsedValue === true) row.stopDate = { value: "", approx: false };
  if (fact.field === "reactionOngoing" && parsedValue === true) row.reactionStopDate = { value: "", approx: false };
  if (Array.isArray(row.unknownFields)) row.unknownFields = row.unknownFields.filter((f) => f !== fact.field);
  const parsed = caseFormSchema.safeParse(values);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  return location;
}

export interface FactGroup {
  key: string;
  label: string;
  entityKey: string;
  entityName: string;
  field: string;
  current: string;
  facts: ChatFact[];
  conflict: boolean;
}
export function pendingGroups(facts: ChatFact[], state: ChatState, values: CaseFormValues): FactGroup[] {
  const grouped = new Map<string, FactGroup>();
  for (const f of facts) {
    if (state.decisions[f.id] || state.roles[f.entityKey] === "SKIP") continue;
    const current = readFactValue(values, state, f);
    if (current && current === f.value && !BOOLEAN_FIELDS.has(f.field)) continue;
    const key = factKey(f);
    const group = grouped.get(key) ?? {
      key,
      label: fieldLabel(f),
      entityKey: f.entityKey,
      entityName: f.entityName,
      field: f.field,
      current,
      facts: [],
      conflict: false,
    };
    group.facts.push(f);
    grouped.set(key, group);
  }
  return [...grouped.values()].map((g) => ({
    ...g,
    conflict:
      new Set(g.facts.map((f) => f.value)).size > 1 || Boolean(g.current && g.facts.some((f) => f.value !== g.current)),
  }));
}

export interface ChatQuestion {
  key: string;
  text: string;
  entity: EntityKind;
  entityKey: string;
  entityName: string;
  field: string;
  required: boolean;
  /** Optional details can be skipped together. */
  optional?: boolean;
  /**
   * role: how a medicine belongs; suspect: which medicine is suspected; group: several optional fields at once;
   * pair: whether two names are one medicine; pack: which of two packs was taken; confirm: whether hard-to-read print
   * was read right.
   */
  kind?: "role" | "suspect" | "group" | "pair" | "pack" | "confirm";
  /** The fields a group question covers. */
  fields?: string[];
  options?: Record<string, string>;
  /**
   * Answers the report already points to, offered as buttons. `add` puts the words into the answer box, so several
   * can be combined; the others are sent at once.
   */
  quick?: { label: string; text: string; add?: boolean }[];
  /** The report has a value, read two ways from a photo: the question asks which is right. */
  check?: boolean;
  /** What each option fills in, when one tap settles several details. */
  fills?: Record<string, Record<string, string>>;
}

/** What the photos say about the medicine in this row of the report. */
export function recordOf(state: ChatState, row: { id?: string; name: string }): MedicineRecord | undefined {
  const key = Object.keys(state.medicines).find((k) => row.id && state.entities[k]?.rowId === row.id);
  return (key && state.medicines[key]) || Object.values(state.medicines).find((m) => m.name === row.name);
}

/** Medicine entities read from documents or answers that are not in the report yet and have no role. */
export function unplacedMedicines(values: CaseFormValues, state: ChatState, facts: ChatFact[]) {
  const seen = new Map<string, string>();
  for (const f of facts) {
    if (f.entity !== "medicine" || state.decisions[f.id] || seen.has(f.entityKey)) continue;
    if (state.roles[f.entityKey] || rowFor(values, state, f)) continue;
    seen.set(f.entityKey, medicineDisplayName(f.entityName));
  }
  const open = [...seen.entries()].map(([key, plain]) => ({ key, name: plain, plain }));
  // Two lines of one prescription that give one name are told apart by what else each line says.
  for (const m of open) {
    if (open.filter((o) => o.plain === m.plain).length < 2) continue;
    const written = ["dose", "frequency", "route", "duration", "composition"]
      .map((field) => facts.find((f) => f.entityKey === m.key && f.field === field)?.value)
      .filter(Boolean);
    m.name = `${m.plain} (${written.length ? written.join(", ") : "nothing else written"})`;
  }
  open.forEach((m, i) => {
    if (open.findIndex((o) => o.name === m.name) !== i) m.name = `${m.name} (line ${i + 1})`;
  });
  return open;
}

/** Moves an existing medicine row to the list its new role needs, keeping the shared details. */
export function moveMedicine(values: CaseFormValues, state: ChatState, key: string, name: string, role: MedicineRole) {
  const location = rowFor(values, state, { entity: "medicine", entityKey: key, entityName: name });
  if (!location || role === "SKIP") return;
  const target = role === "SUSPECTED" ? "suspectedMedicines" : "concomitantProducts";
  if (location.list === target) {
    if (target === "concomitantProducts")
      values.concomitantProducts[location.index].usedToTreatReaction = role === "TREATMENT";
    return;
  }
  if (location.list === "investigations") return;
  const old = values[location.list][location.index] as Record<string, unknown> & { unknownFields: string[] };
  values[location.list].splice(location.index, 1);
  const base: Record<string, unknown> =
    target === "suspectedMedicines"
      ? emptySuspectedMedicine()
      : { ...emptyConcomitantProduct(), usedToTreatReaction: role === "TREATMENT" };
  for (const field of ["name", "dose", "route", "frequency", "startDate", "stopDate", "ongoing", "indication"])
    if (field in old) base[field] = old[field];
  const allowed = target === "suspectedMedicines" ? SUSPECTED_UNKNOWABLE : CONCOMITANT_UNKNOWABLE;
  base.unknownFields = old.unknownFields.filter((f) => (allowed as readonly string[]).includes(f));
  // A row the reporter typed stays theirs when it moves to the other list.
  const typed = typeof old.id === "string" && !old.id.startsWith("chat-new:") && !state.made?.includes(old.id);
  base.id = `${typed ? "chat-moved" : "chat-new"}:${key}`;
  (values[target] as unknown[]).push(base);
  delete state.entities[key];
}

const UNKNOWN_ANSWER =
  /^(?:(?:i|we)\s+)?(?:unknown|unk|not known|don'?t know|dont know|do not know|no idea|not sure|unsure|not certain|not clear|unclear|hard to say|can'?t tell|cannot tell|n\/?a|not available|not applicable|can'?t say|cannot say|can'?t remember|cannot remember|don'?t remember|not recorded|not mentioned|not documented|not given on the (?:document|prescription)|skip|pass|-+|\?+)(?:\s+(?:this|that|it))?[.!]*$/i;
/** "Which one", "which of them it was", "which medicine caused it" after "don't know". */
const WHICH_ONE =
  /\s+which\b(?:\s+(?:one|medicines?|drugs?|tablets?|of|them|these|those|the|two|three|it|this|that|is|was|did|exactly|caus(?:ed|es)|reaction|rash))*[.!]*$/i;
/** True when an answer means "I do not know this" in any common phrasing. */
export function isUnknownAnswer(text: string) {
  return UNKNOWN_ANSWER.test(text.trim().toLowerCase().replace(WHICH_ONE, ""));
}
const ANY_OF_THEM =
  /^(?:(?:it\s+)?(?:can|could|may|might)\s+(?:have\s+been|be)\s+)?(?:(?:any|either)(?:\s+one)?|(?:any|either|one)\s+of\s+(?:them|these|those|the\s+(?:two|three)))[.!]*$/i;
/** The answer to which medicine is suspected says that nobody knows: "not sure", "could be any of them". */
export const suspectNotKnown = (text: string) => isUnknownAnswer(text) || ANY_OF_THEM.test(text.trim());
const NONE_ANSWER = /^(?:none|no|nil|nothing|not any)[.!]*$/i;
/**
 * "None"/"no" answers that are real values for some fields (no history, no treatment). Words about one of them
 * ("no treatment", "no known allergies") say nothing about the other.
 */
export function noneAnswer(field: string, text: string): string | null {
  const said = text.trim();
  if (field === "medicalHistory") {
    if (/^(?:nka|nkda|no known allergies)[.!]*$/i.test(said)) return "No known allergies";
    return NONE_ANSWER.test(said) || /^(?:no history|none known|no known history)[.!]*$/i.test(said) ? "None" : null;
  }
  if (field === "reactionManagement")
    return NONE_ANSWER.test(said) || /^no treatment[.!]*$/i.test(said) ? "No treatment given" : null;
  return null;
}

/** Puts an answer into the form's own wording: option codes, yes/no, standard routes. Unknown wording is returned unchanged. */
export function normalizeChatValue(field: string, value: string): string {
  const v = value.trim();
  if (BOOLEAN_FIELDS.has(field)) {
    if (/^(?:true|yes|y|ongoing|still|continued|still taking|still present)$/i.test(v)) return "true";
    if (/^(?:false|no|n|stopped|resolved|not ongoing)$/i.test(v)) return "false";
    return v;
  }
  const options = FIELD_OPTIONS[field];
  const match = (text: string) =>
    options &&
    Object.entries(options).find(
      ([key, label]) =>
        key.toLowerCase() === text.toLowerCase() ||
        label.toLowerCase() === text.toLowerCase() ||
        key.toLowerCase().replace(/_/g, " ") === text.toLowerCase(),
    )?.[0];
  if (ARRAY_FIELDS.has(field)) {
    let items: string[];
    try {
      const parsed = JSON.parse(v);
      items = Array.isArray(parsed) ? parsed.map(String) : [String(parsed)];
    } catch {
      items = v.split(/\s*(?:,|;|\band\b)\s*/).filter(Boolean);
    }
    const mapped = items.map((item) => match(item) ?? item);
    return JSON.stringify([...new Set(mapped)]);
  }
  if (options) {
    if (field === "gender") {
      if (/^(?:m|male|man|boy)$/i.test(v)) return "MALE";
      if (/^(?:f|female|woman|girl|lady)$/i.test(v)) return "FEMALE";
    }
    if (field === "ageUnit") {
      if (/^(?:y|yrs?|years?)$/i.test(v)) return "YEARS";
      if (/^(?:mo|mos|months?)$/i.test(v)) return "MONTHS";
      if (/^(?:w|wks?|weeks?)$/i.test(v)) return "WEEKS";
      if (/^(?:d|days?)$/i.test(v)) return "DAYS";
    }
    return match(v) ?? v;
  }
  if (field === "route") return normalizeRoute(v);
  return v;
}

/** The quote occurs in the message, ignoring case, spacing and quotation marks. */
export function quoteFound(message: string, quote: string) {
  const norm = (t: string) =>
    t
      .toLowerCase()
      .replace(/[“”"'‘’`]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  return Boolean(quote.trim()) && norm(message).includes(norm(quote));
}

const canonicalText = (text: string) =>
  text
    .toLowerCase()
    .replace(/\b(?:caps?|capsules)\b/g, "capsule")
    .replace(/\b(?:tabs?|tablets)\b/g, "tablet")
    .replace(/\s+/g, "")
    .replace(/[.,;]+$/, "");
/**
 * True when two values say the same thing in different words: "TDS" and "three
 * times a day", "500mg" and "500 mg", "orally" and "Oral". Used so that agreeing
 * sources are not reported as differing. Codes, dates and yes/no must match exactly.
 */
export function equivalentValues(field: string, a: string, b: string): boolean {
  if (a === b) return true;
  const x = a.trim(),
    y = b.trim();
  if (!x || !y) return false;
  if (FIELD_OPTIONS[field] || BOOLEAN_FIELDS.has(field) || DATE_FIELDS.has(field) || ARRAY_FIELDS.has(field))
    return false;
  if (field === "name") return sameMedicine(x, y);
  if (field === "route") return normalizeRoute(x).toLowerCase() === normalizeRoute(y).toLowerCase();
  if (field === "frequency" && frequencyCode(x) && frequencyCode(x) === frequencyCode(y)) return true;
  if (canonicalText(x) === canonicalText(y)) return true;
  // The same words apart from fillers: "for fever" and "fever", "Dx: Acute sinusitis" and "acute sinusitis".
  const meaningful = (text: string) =>
    new Set(
      (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
        .map((w) => (/^caps?$/.test(w) ? "capsule" : /^tabs?$/.test(w) ? "tablet" : w))
        .filter((w) => !EQUIVALENT_FILLERS.has(w)),
    );
  const [wx, wy] = [meaningful(x), meaningful(y)];
  return wx.size > 0 && wx.size === wy.size && [...wx].every((w) => wy.has(w));
}
const EQUIVALENT_FILLERS = new Set([
  "for",
  "to",
  "of",
  "the",
  "a",
  "an",
  "and",
  "with",
  "dx",
  "diagnosis",
  "as",
  "in",
  "on",
]);

/** Sentences of a message; "Inj. Ceftriaxone", "Tab. X" and initials such as "R.K." do not end a sentence. */
export function splitSentences(text: string): string[] {
  return text
    .split(
      /(?<=[!?;]|(?<!\b(?:[Ii]nj|INJ|[Tt]abs?|TABS?|[Cc]aps?|CAPS?|[Ss]yp|[Ss]yr|[Ss]usp|[Oo]int|[Dd]r|[Mm]rs?|[Mm]s|[Nn]o|[Aa]pprox|vs|[A-Z]))\.)\s+|\n+/,
    )
    .filter((sentence) => sentence.trim());
}

const ROLE_CUES: Partial<Record<MedicineRole, RegExp>> = {
  SUSPECTED:
    /\b(?:suspect\w*|caus\w*|due to|because of|reaction to|reacted to|allerg\w* to|after|post|induced|following|culprit|blame\w*|side[- ]effects?|adverse|developed|stopped|withdrawn|discontinued|withheld|omitted|held)\b/i,
  CONCOMITANT:
    /\b(?:also|already|regular(?:ly)?|usual(?:ly)?|routine(?:ly)?|background|long[- ]term|chronic(?:ally)?|maintenance|other medicines?|another medicine|concomitant(?:ly)?|alongside|as well|in addition|besides|for (?:many |several |the (?:last|past) )?(?:years|months)|since (?:years|childhood|\d{4})|has been (?:on|taking)|not (?:the )?(?:suspect(?:ed)?|cause|culprit)|unrelated|not related|k\/c\/o|known case|known (?:diabetic|hypertensive|asthmatic|epileptic)|on (?:treatment|medication) for|for (?:his|her|their|the) (?:dm|htn|diabetes|hypertension|thyroid|hypothyroidism|asthma|epilepsy|bp|blood pressure|sugar))\b/i,
};
/**
 * Whether the message actually says the role the AI gave a medicine. A reporter
 * writing "she was taking X" has not said whether X is suspected, so that
 * medicine is left for a role question instead of being placed by the AI.
 * Only the sentences that name the medicine count.
 */
export function roleStated(role: MedicineRole, message: string, name: string): boolean {
  const cues = ROLE_CUES[role];
  if (!cues) return true;
  // "Not suspected", "was not caused by", "not on metformin regularly": a cue that is denied says nothing.
  const denied = new RegExp(`(?:\\b(?:not|never|no|without)|n['’]?t)\\s+(?:[\\w']+\\s+){0,2}?${cues.source}`, "gi");
  return splitSentences(message)
    .filter((sentence) => namesMedicine(sentence, name))
    .some((sentence) => cues.test(sentence.replace(denied, " ")));
}
const EARLIER =
  /\b(?:history|past|previous(?:ly)?|earlier|ago|before|childhood|as\s+a\s+child|last\s+(?:year|month|time)|in\s+(?:19|20)\d\d|known\s+(?:reaction|allerg\w*|case|sensitiv\w*)|h\/o|k\/c\/o)\b/i;
/**
 * The message says outright that this medicine, and no other, caused the reaction. "Stopped because of the rash" and
 * "rash after amoxicillin" do not, and neither does "amoxicillin or ibuprofen", or a reaction the patient had before.
 */
export function causeStated(message: string, name: string): boolean {
  return splitSentences(message).some((sentence) => {
    if (!namesMedicine(sentence, name)) return false;
    if (/\b(?:too|also|as\s+well|either|or|may|might|maybe|could|possibl[ey]|perhaps)\b/i.test(sentence)) return false;
    if (/\b(?:not|never|no)\b|n['’]t\b/i.test(sentence) || EARLIER.test(sentence)) return false;
    return (
      /\b(?:suspect\w*|caus\w*|culprit|responsible|blame\w*)\b/i.test(sentence) ||
      [...sentence.matchAll(/\b(?:due|reaction|reacted)\s+to\b|\b(?:because|side[- ]effects?)\s+of\b/gi)].some((cue) =>
        namesMedicine(sentence.slice(cue.index + cue[0].length), name),
      )
    );
  });
}
/** The text names the medicine, by its name or by one of its ingredients. */
export function namesMedicine(text: string, name: string): boolean {
  const ingredients = new Set(medicineKey(name).split("+"));
  const lower = name.toLowerCase().trim();
  return (
    (Boolean(lower) && text.toLowerCase().includes(lower)) ||
    (text.match(/[A-Za-z][A-Za-z-]{2,}/g) ?? []).some(
      (word) => ingredients.has(medicineKey(word)) || sameMedicine(word, name),
    )
  );
}

const ask = (
  entity: EntityKind,
  name: string,
  field: string,
  text: string,
  extra: Partial<ChatQuestion> = {},
): ChatQuestion => ({
  key: `${entityKey(entity, name)}.${field}`,
  text,
  entity,
  entityKey: entityKey(entity, name),
  entityName: name,
  field,
  required: false,
  options: FIELD_OPTIONS[field] ?? (BOOLEAN_FIELDS.has(field) ? { true: "Yes", false: "No" } : undefined),
  ...extra,
});

/**
 * What a prescription or a medicine pack never tells: what happened to the patient. These are asked while the photos
 * are still being read (minutes on a small computer), so the reporter is not kept waiting.
 */
const ASKED_WHILE_READING = new Set([
  "reaction",
  "reactionTerms",
  "reactionStartDate",
  "outcome",
  "seriousness",
  "seriousnessCriteria",
  "deathDate",
]);
export const askedWhileReading = (question: ChatQuestion) =>
  question.entity === "case" && ASKED_WHILE_READING.has(question.field);

/** After these the medicine went on, so there is no stop date to ask for. */
export const MEDICINE_CONTINUED = new Set(["DOSE_NOT_CHANGED", "DOSE_REDUCED", "DOSE_INCREASED"]);

/** The next question, or null when nothing is left to ask: the first of openQuestions. */
export function nextQuestion(...args: Parameters<typeof openQuestions>): ChatQuestion | null {
  return openQuestions(...args)[0] ?? null;
}

/**
 * Every question still worth asking, most important first:
 * 1. how each newly found medicine belongs (suspected, other, treatment);
 * 2. the details PvPI requires;
 * 3. the details that make a report usable (outcome, stop dates, action taken, dose...);
 * 4. optional details, grouped, unless the reporter chose to skip them.
 * Nothing already answered, inferred, marked unknown or deferred is asked again.
 */
export function openQuestions(
  values: CaseFormValues,
  state: ChatState,
  facts: ChatFact[],
  _profile?: ReporterProfile,
  hints: MedicineHint[] = [],
): ChatQuestion[] {
  const questions: ChatQuestion[] = [];
  const unknown = new Set(values.unknownFields);
  const empty = (field: keyof CaseFormValues) => {
    const v = values[field] as unknown;
    if (typeof v === "string") return !v.trim();
    if (v && typeof v === "object" && "value" in v) return !(v as { value: string }).value;
    return v === undefined || v === null;
  };

  const asked = (key: string) => state.deferred.includes(key);
  const filledIn = (row: object, field: string) => {
    const value = (row as Record<string, unknown>)[field];
    return typeof value === "string"
      ? Boolean(value.trim())
      : Boolean((value as { value?: string } | undefined)?.value);
  };
  // Dates the report already points to: the day it was prescribed, and the day the reaction began for a medicine
  // stopped because of it. Offered as buttons, never filled in unasked.
  const likelyDates = (missing: string[], prescribed: string | undefined, action: string) => {
    const reaction = values.reactionStartDate.approx ? "" : values.reactionStartDate.value;
    const day = (iso: string) => iso.split("-").reverse().join("/");
    const full = (iso: string | undefined): iso is string => /^\d{4}-\d{2}-\d{2}$/.test(iso ?? "");
    const quick: NonNullable<ChatQuestion["quick"]> = [];
    if (missing.includes("startDate") && full(prescribed) && !(full(reaction) && reaction < prescribed))
      quick.push({
        label: `Started ${formatForDisplay(prescribed)} (day prescribed)`,
        text: `started on ${day(prescribed)}`,
        add: true,
      });
    if (missing.includes("stopDate") && action === "DRUG_WITHDRAWN" && full(reaction))
      quick.push({
        label: `Stopped ${formatForDisplay(reaction)} (day the reaction began)`,
        text: `stopped on ${day(reaction)}`,
        add: true,
      });
    return quick.length ? quick : undefined;
  };
  const listOf = (parts: string[]) =>
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "");
  const group = (entity: EntityKind, name: string, field: string, text: string, fields: string[], extra = {}) =>
    ask(entity, name, field, text, { kind: "group", fields, options: undefined, ...extra });

  // 1. The patient, in one question ("R.K., 34, female").
  const patientMissing = [
    empty("patientInitials") ? "patientInitials" : "",
    empty("ageValue") && empty("dateOfBirth") ? "ageValue" : "",
    empty("gender") && !unknown.has("gender") ? "gender" : "",
  ].filter(Boolean);
  if (patientMissing.some((f) => f !== "gender") && !asked("case.patient"))
    questions.push(
      group(
        "case",
        "",
        "patient",
        `Patient's ${listOf(
          patientMissing.map((f) => ({ patientInitials: "initials", ageValue: "age", gender: "gender" })[f]!),
        )}${empty("weightKg") ? " (and weight, if known)" : ""}?`,
        [...patientMissing, ...(empty("weightKg") ? ["weightKg"] : [])],
        { required: true },
      ),
    );
  if (asked("case.patient")) {
    if (empty("patientInitials"))
      questions.push(
        ask("case", "", "patientInitials", "What are the patient's initials? Initials only, never the full name.", {
          required: true,
        }),
      );
    if (empty("ageValue") && empty("dateOfBirth"))
      questions.push(
        ask("case", "", "ageValue", "How old was the patient when the reaction began? A date of birth also works.", {
          required: true,
        }),
      );
  }
  if (patientMissing.length === 1 && patientMissing[0] === "gender" && !asked("case.patient"))
    questions.push(ask("case", "", "gender", "What is the patient's gender?"));
  // Only an age under 2 needs its unit; older ages are taken as years.
  if (values.ageValue && !values.ageUnit && Number(values.ageValue) < 2)
    questions.push(ask("case", "", "ageUnit", "Is that age in years, months, weeks or days?", { required: true }));

  // 2. The reaction and when it started, in one question.
  if (empty("reactionTerms") && empty("reactionStartDate") && !asked("case.reaction"))
    questions.push(
      group(
        "case",
        "",
        "reaction",
        "What reaction did the patient have, and when did it start?",
        ["reactionTerms", "reactionStartDate"],
        { required: true },
      ),
    );
  else {
    if (empty("reactionTerms"))
      questions.push(
        ask("case", "", "reactionTerms", "What reaction or symptoms did the patient have?", { required: true }),
      );
    if (empty("reactionStartDate"))
      questions.push(
        ask(
          "case",
          "",
          "reactionStartDate",
          `When did the ${values.reactionTerms.trim() || "reaction"} start? A month and year is fine.`,
          { required: true },
        ),
      );
  }

  // 3a. Two spellings that may be one medicine. Asked before the suspected medicine, so the choice never shows one
  // medicine twice.
  for (const [pair, { a, b, answer }] of Object.entries(state.pairs))
    if (!answer)
      questions.push({
        key: `${pair}.pair`,
        text: `Are "${a}" and "${b}" the same medicine?`,
        entity: "medicine",
        entityKey: pair,
        entityName: a,
        field: "pair",
        kind: "pair",
        check: true,
        required: false,
        options: { SAME: "Same medicine", DIFFERENT: "Two different medicines" },
      });

  // 3. The suspected medicine: one question, with the medicines already named as buttons. A single medicine is
  // recorded as suspected without asking (see applyFacts); the question returns only when there is a real choice,
  // including when more medicines turn up after one was taken as suspected for being the only one.
  const named = <T extends { name: string }>(rows: T[]) => rows.filter((r) => r.name.trim());
  const open = unplacedMedicines(values, state, facts).map((m) => m.name);
  const inferredRow = state.inferredSuspect
    ? rowFor(values, state, { entity: "medicine", entityKey: state.inferredSuspect, entityName: "" })
    : null;
  const inferredName =
    inferredRow && inferredRow.list === "suspectedMedicines" ? values.suspectedMedicines[inferredRow.index].name : "";
  const statedSuspects = named(values.suspectedMedicines).filter((m) => m.name !== inferredName);
  const keysOf = (row: { id?: string; name: string }) => [
    entityKey("medicine", row.name),
    ...Object.keys(state.entities).filter((key) => state.entities[key].rowId === row.id),
  ];
  const ruledOut = (row: { id?: string; name: string }) => keysOf(row).map(notSuspected).some(asked);
  if (!statedSuspects.length && (!inferredName || open.length)) {
    // Medicines whose role is still open; if none, the other medicines already in the report.
    const candidates = [
      ...(inferredName ? [inferredName] : []),
      ...(open.length
        ? open
        : named(values.concomitantProducts)
            .filter((r) => !r.usedToTreatReaction && !ruledOut(r))
            .map((r) => r.name)),
    ];
    questions.push(
      ask(
        "medicine",
        "",
        "name",
        candidates.length === 1
          ? `Is ${candidates[0]} the medicine suspected of causing the reaction?`
          : "Which medicine is suspected of causing the reaction?",
        {
          kind: "suspect",
          required: true,
          options: candidates.length
            ? Object.fromEntries(candidates.map((name) => [name, candidates.length === 1 ? `Yes, ${name}` : name]))
            : undefined,
        },
      ),
    );
  }

  // 4. Outcome and seriousness: one tap each.
  if (empty("outcome") && !unknown.has("outcome"))
    questions.push(ask("case", "", "outcome", "How is the patient now?"));
  if (empty("seriousAnswer") && !values.seriousnessCriteria.length && !unknown.has("seriousAnswer"))
    questions.push(
      ask("case", "", "seriousness", "Was the reaction serious? Choose the one that applies.", {
        options: { NOT_SERIOUS: "Not serious", ...FIELD_OPTIONS.seriousnessCriteria },
      }),
    );
  if (values.seriousAnswer === "YES" && !values.seriousnessCriteria.length)
    questions.push(ask("case", "", "seriousnessCriteria", "Which of these applied?"));
  if (values.seriousnessCriteria.includes("DEATH") && empty("deathDate"))
    questions.push(ask("case", "", "deathDate", "What was the date of death?"));

  // 5. Each suspected medicine: what was done with it (one tap, and it settles whether there is a stop date), then
  // its missing details in one question.
  const names = [...values.suspectedMedicines, ...values.concomitantProducts]
    .filter((row) => row.name)
    .map((row) => entityKey("medicine", row.name));
  const duplicate = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  const detailWords: Record<string, string> = {
    dose: "dose",
    route: "route",
    frequency: "how often",
    startDate: "start date",
    stopDate: "stop date",
    indication: "what it was for",
  };
  const packWords: Record<string, string> = {
    manufacturer: "manufacturer",
    batchLot: "batch number",
    expiryDate: "expiry date",
  };
  // Each suspected medicine brings three or four questions. When more than two were entered only because it is not known
  // which one it was, they are not asked one by one: what is missing stays visible in the report.
  const askedAbout = named(values.suspectedMedicines).filter(
    (m) => state.undecided.length < 3 || !keysOf(m).some((key) => state.undecided.includes(key)),
  );
  for (const m of askedAbout) {
    if (duplicate.has(entityKey("medicine", m.name))) continue;
    if (!m.actionTaken && !m.unknownFields.includes("actionTaken"))
      questions.push(ask("medicine", m.name, "actionTaken", `What was done with ${m.name} after the reaction?`));
    const missing = ["dose", "route", "frequency", "startDate", "stopDate", "indication"].filter(
      (field) =>
        !filledIn(m, field) &&
        !m.unknownFields.includes(field) &&
        !(field === "stopDate" && (m.ongoing || MEDICINE_CONTINUED.has(m.actionTaken))),
    );
    // What the prescription already says, so the reporter can answer "same day" or "finished the course".
    const hint = hints.find((h) => h.key === entityKey("medicine", m.name) || sameMedicine(h.name, m.name));
    const context = [
      hint?.prescribed && missing.includes("startDate") ? `prescribed ${formatForDisplay(hint.prescribed)}` : "",
      hint?.duration && (missing.includes("stopDate") || missing.includes("startDate"))
        ? `for ${hint.duration.replace(/^\s*(?:(?:for|x|×)\s*)+(?=\d|[a-z])/i, "")}`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (missing.length)
      questions.push(
        group(
          "medicine",
          m.name,
          "details",
          `${m.name}${context ? ` (${context})` : ""}: ${listOf(missing.map((f) => detailWords[f]))}?`,
          missing,
          { quick: likelyDates(missing, hint?.prescribed, m.actionTaken) },
        ),
      );
  }

  // 6. Treatment and history. Treatment is usually filled in from the medicines given for the reaction. Written
  // only from the medicines stopped ("Amoxicillin stopped."), it says nothing of treatment given, so it is still asked.
  const inferredManagement = state.notes.find((n) => n.key === "reactionManagement" && n.kind === "INFERRED")?.value;
  const onlyStopped =
    !!inferredManagement &&
    inferredManagement === values.reactionManagement &&
    !/\bgiven\b/i.test(values.reactionManagement);
  const historyMissing = [
    (empty("reactionManagement") || onlyStopped) && !unknown.has("reactionManagement") ? "reactionManagement" : "",
    empty("medicalHistory") && !unknown.has("medicalHistory") ? "medicalHistory" : "",
  ].filter(Boolean);
  if (asked("case.treatmentHistory")) {
    // Asked together once; not asked again in parts.
  } else if (historyMissing.length === 2)
    questions.push(
      group(
        "case",
        "",
        "treatmentHistory",
        'Was any treatment given for the reaction, and is there relevant history (allergies, long-term illness, pregnancy, liver or kidney problems)? Say "none" if not.',
        historyMissing,
        { quick: [{ label: "No treatment and no history", text: "none" }] },
      ),
    );
  else if (historyMissing[0] === "reactionManagement")
    questions.push(
      ask("case", "", "reactionManagement", 'How was the reaction treated? Say "no treatment" if none.', {
        quick: [{ label: "No treatment", text: "no treatment" }],
      }),
    );
  else if (historyMissing[0] === "medicalHistory")
    questions.push(
      ask(
        "case",
        "",
        "medicalHistory",
        'Any relevant medical history, allergies, pregnancy, or liver or kidney problems? Say "none" if not.',
        { quick: [{ label: "No relevant history", text: "none" }] },
      ),
    );

  // 7. Optional details, skipped together on request.
  for (const m of askedAbout) {
    const record = recordOf(state, m);
    const key = entityKey("medicine", m.name);
    const about = (field: string) =>
      facts.filter(
        (f) =>
          f.entity === "medicine" && f.field === field && (f.entityKey === key || sameMedicine(f.entityName, m.name)),
      );
    const answered = (field: string) => about(field).some((f) => f.messageId);
    // Photos of two packs of one medicine: only the reporter knows which one the patient took from.
    const packs = (record?.packs ?? []).filter((p) => p.batch || p.expiry).slice(0, 5);
    const held = (p: (typeof packs)[number]) =>
      m.batchLot
        ? [p.batch, p.alternative].includes(m.batchLot)
        : !m.expiryDate.value || p.expiry === m.expiryDate.value;
    const choosing = packs.length > 1 && packs.some(held) && !answered("batchLot") && !answered("expiryDate");
    if (choosing) {
      const brands = new Set(packs.flatMap((p) => (p.name ? [medicineDisplayName(p.name).toLowerCase()] : [])));
      const fills = Object.fromEntries(
        packs.map((p) => [
          (p.batch ?? p.expiry)!,
          Object.fromEntries(
            [
              ["batchLot", p.batch],
              ["expiryDate", p.expiry],
              ["manufacturer", p.manufacturer],
            ].filter((f): f is [string, string] => Boolean(f[1])),
          ),
        ]),
      );
      questions.push(
        ask(
          "medicine",
          m.name,
          "pack",
          `${m.name}: the photos show ${packs.length} packs. Which one did the patient take?`,
          {
            kind: "pack",
            check: true,
            fills,
            options: Object.fromEntries(
              packs.map((p) => [
                (p.batch ?? p.expiry)!,
                [
                  brands.size > 1 && p.name ? medicineDisplayName(p.name) : "",
                  p.batch ? `batch ${p.batch}` : "",
                  p.expiry ? `expiry ${displayValue("expiryDate", p.expiry)}` : "",
                ]
                  .filter(Boolean)
                  .join(", ")
                  .replace(/^./, (c) => c.toUpperCase()),
              ]),
            ),
          },
        ),
      );
    }
    // Print that was hard to read and that no other photo shows clearly: one tap if it was read right, otherwise a
    // closer photo or the right value.
    const hard = (field: "batchLot" | "expiryDate") => {
      const value = field === "batchLot" ? m.batchLot : m.expiryDate.value;
      const here = about(field);
      const read = here.filter((f) => f.documentId && equivalentValues(field, f.value, value));
      return (
        Boolean(value) &&
        read.length > 0 &&
        !here.some((f) => f.messageId) &&
        read.every((f) => f.uncertain && !f.alternative) &&
        !record?.packs.some((p) => p.alternative && [p.batch, p.alternative].includes(value))
      );
    };
    const unsure = choosing ? [] : (["batchLot", "expiryDate"] as const).filter(hard);
    if (unsure.length) {
      const shown = unsure.map(
        (field) =>
          `${field === "batchLot" ? "batch number" : "expiry date"} ${displayValue(field, field === "batchLot" ? m.batchLot : m.expiryDate.value)}`,
      );
      questions.push(
        ask(
          "medicine",
          m.name,
          "confirm",
          `${m.name}: ${listOf(shown)} ${shown.length > 1 ? "were" : "was"} hard to read. Right? If not, type ${shown.length > 1 ? "them" : "it"} or add a closer photo.`,
          { kind: "confirm", check: true, fields: [...unsure], options: { YES: "Yes, that is right" } },
        ),
      );
    }
    // A name no document shows clearly, and that is not a medicine the app knows.
    const names = about("name");
    const other = names.find((f) => f.alternative && f.alternative !== f.value);
    if (
      names.length &&
      names.every((f) => f.documentId && f.uncertain) &&
      !isRecognised(m.name) &&
      !record?.edited &&
      (!record || record.name === m.name)
    )
      questions.push(
        ask(
          "medicine",
          m.name,
          "confirmName",
          other
            ? `The medicine's name can be read two ways. Which is printed on the pack?`
            : `The medicine's name was hard to read. Is it "${m.name}"? If not, type it or add a closer photo of the name.`,
          {
            kind: "confirm",
            check: true,
            fields: ["name"],
            options: other
              ? { YES: other.value, [other.alternative!]: other.alternative! }
              : { YES: "Yes, that is right" },
          },
        ),
      );
  }
  // Print two readings disagree on ("NND0361A" or "HND0361A"): one tap settles what only the pack can tell.
  for (const m of askedAbout)
    for (const field of ["batchLot", "expiryDate"] as const) {
      const here = facts.filter(
        (f) =>
          f.entity === "medicine" &&
          f.field === field &&
          (f.entityKey === entityKey("medicine", m.name) || sameMedicine(f.entityName, m.name)),
      );
      const value = field === "batchLot" ? m.batchLot : m.expiryDate.value;
      // One reading of one photo, or two photos of one pack.
      const pack = recordOf(state, m)?.packs.find(
        (p) => field === "batchLot" && p.alternative && [p.batch, p.alternative].includes(value),
      );
      const alternative =
        (pack?.batch === value ? pack.alternative : pack?.batch) ??
        here.find((f) => f.alternative && equivalentValues(field, f.value, value))?.alternative;
      // An answer, or another photo that shows the same value clearly, has settled it.
      const settled = here.some(
        (f) => f.messageId || (!pack && !f.uncertain && equivalentValues(field, f.value, value)),
      );
      if (!alternative || settled) continue;
      questions.push(
        ask(
          "medicine",
          m.name,
          field,
          `${m.name}: the ${field === "batchLot" ? "batch number" : "expiry date"} on the pack can be read two ways. Which is printed on it?`,
          {
            check: true,
            options: Object.fromEntries([value, alternative].map((v) => [v, displayValue(field, v)])),
          },
        ),
      );
    }
  if (!state.skipOptional) {
    if (
      ["RECOVERED", "RECOVERED_WITH_SEQUELAE"].includes(values.outcome) &&
      !values.reactionOngoing &&
      empty("reactionStopDate") &&
      !unknown.has("reactionStopDate")
    )
      questions.push(
        ask("case", "", "reactionStopDate", "On what date had the reaction resolved? (optional)", { optional: true }),
      );
    for (const m of askedAbout) {
      if (!m.rechallenge && ["DRUG_WITHDRAWN", "DOSE_REDUCED"].includes(m.actionTaken))
        questions.push(
          ask(
            "medicine",
            m.name,
            "rechallenge",
            `Was ${m.name} given again later? If so, did the reaction come back? (optional)`,
            {
              optional: true,
              options: {
                NOT_REINTRODUCED: "Not given again",
                REAPPEARED: "Given again, and the reaction came back",
                DID_NOT_REAPPEAR: "Given again, and it did not come back",
                EFFECT_UNKNOWN: "Given again, effect not known",
              },
            },
          ),
        );
      const pack = ["manufacturer", "batchLot", "expiryDate"].filter(
        (field) => !filledIn(m, field) && !m.unknownFields.includes(field),
      );
      if (pack.length)
        questions.push(
          group(
            "medicine",
            m.name,
            "optionalDetails",
            `${m.name}: ${listOf(pack.map((f) => packWords[f]))}? Type ${pack.length > 1 ? "them" : "it"} or add a photo of that side of the pack. (optional)`,
            pack,
            { optional: true },
          ),
        );
    }
  }
  return questions.filter((question) => !state.deferred.includes(question.key));
}

/** Records "not known" for a question: never asked again, and marked Unknown on the form where the form allows it. */
export function deferQuestion(values: CaseFormValues, state: ChatState, question: ChatQuestion) {
  if (!state.deferred.includes(question.key)) state.deferred.push(question.key);
  // The value in the report stays, marked for a look.
  if (question.check) return;
  if (question.kind === "role") {
    state.roles[question.entityKey] = "SKIP";
    return;
  }
  const fields = question.kind === "group" ? (question.fields ?? []) : [question.field];
  // "Not known" to a combined question answers each of its parts: they are not asked again one by one.
  if (question.kind === "group")
    for (const field of fields) {
      const key = `${question.entityKey}.${field}`;
      if (!state.deferred.includes(key)) state.deferred.push(key);
    }
  if (question.entity === "case") {
    for (const field of fields)
      if ((CASE_UNKNOWABLE as readonly string[]).includes(field) && !values.unknownFields.includes(field))
        values.unknownFields.push(field);
  } else {
    const r = rowFor(values, state, question);
    if (!r) return;
    const allowed =
      r.list === "suspectedMedicines"
        ? SUSPECTED_UNKNOWABLE
        : r.list === "concomitantProducts"
          ? CONCOMITANT_UNKNOWABLE
          : INVESTIGATION_UNKNOWABLE;
    const row = values[r.list][r.index];
    for (const field of fields)
      if ((allowed as readonly string[]).includes(field) && !row.unknownFields.includes(field))
        row.unknownFields.push(field);
      // The official form has its own "Unknown" box for the action taken.
      else if (field === "actionTaken" && "actionTaken" in row && !row.actionTaken) row.actionTaken = "UNKNOWN";
  }
}

export const chatAnswerSchema = z.object({
  roles: z
    .array(
      z.object({
        entityName: z.string().max(200),
        role: z.enum(["SUSPECTED", "CONCOMITANT", "TREATMENT"]),
        sourceText: z.string().max(4000),
      }),
    )
    .max(40)
    .default([]),
  updates: z
    .array(
      z.object({
        entity: z.enum(["case", "medicine", "investigation"]),
        entityName: z.string().max(200),
        field: z.string().max(60),
        value: z.string().max(4000),
        sourceText: z.string().max(4000),
        approximate: z.boolean().default(false),
        /** Set by the app (never trusted from the AI) for answers taken as written without understanding. */
        uncertain: z.boolean().default(false),
      }),
    )
    .max(100),
});
