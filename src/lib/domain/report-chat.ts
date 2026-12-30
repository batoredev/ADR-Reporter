import { z } from "zod";
import {
  caseFormSchema,
  emptySuspectedMedicine,
  emptyConcomitantProduct,
  emptyInvestigation,
  suspectedMedicineSchema,
  concomitantProductSchema,
  investigationSchema,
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
  brandsOf,
  foodOf,
  frequencyCode,
  inferRoute,
  medicineKey,
  normalizeRoute,
  plainAmounts,
  productDifference,
  sameMedicine,
  tidyMedicineName,
  correctMedicineSpelling,
  packDifference,
} from "./medicines";
import {
  isRecognised,
  namesProduct,
  packsCalled,
  packsLeft,
  packsNamed,
  sameExpiry,
  type MedicinePack,
  type MedicinePair,
  type MedicineRecord,
} from "./pack-groups";
import { formatForDisplay, isValidPartialDate } from "./partial-date";
import { partOfAmount, plainFractions, unclearDose } from "./amounts";
import { nameForForm } from "./long-text";
import { parseIndianDate, YEARS_FROM_AGE } from "./clinical-text";
import {
  dateOfSomethingElse,
  doubtfullyDenied,
  endSaid,
  optionAt,
  numberOfSomethingElse,
  overstated,
  sameInOtherWords,
  STATED,
  withoutDenied,
  type Said,
} from "./evidence";
import { claimsAbout, criteriaIn, openContradictions, type Claim, type Contradiction } from "./contradictions";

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
  /** The date or maker of the pack the reporter chose, by its batch or its place: chosen with the pack, not told. */
  withPack?: boolean;
  /** Read from a pack, which prints a strength and not the dose that was taken. */
  onPack?: boolean;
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

/** Names the medicines that wait for the reporter to say which one is suspected: they are not in the report yet. */
export const WAITING_NOTE = "placed:waiting";

/** The answer that every product offered was taken. */
export const BOTH_TAKEN = "BOTH";
/** The same button with three or more to choose from. Not "BOTH": typed, that leaves open which two. */
export const ALL_TAKEN = "ALL";
/** Names the product that was not taken, where the prescription and a pack differ and the reporter said which one was. */
export const TAKEN_NOTE = "taken:";

/** Where the name stands that a pack differs from; PAPER is one that prescribes nothing, such as a laboratory report. */
export type WrittenIn = "PRESCRIPTION" | "REPORT" | "PAPER";
export const SAYING: Record<WrittenIn, string> = {
  PRESCRIPTION: "The prescription",
  REPORT: "The report",
  PAPER: "Another document",
};

/**
 * Two names that may be one medicine; or (with a source) the product that a document or the report names and a
 * pack of another one: then `taken` is the key of the one the reporter said was taken.
 */
export interface ChatPair extends MedicinePair {
  source?: WrittenIn;
  taken?: string;
  /** The message with that answer. An earlier one, undone or asked again since, says nothing any more. */
  takenBy?: string;
  /** Open again after an answer: a photo added later shows a product that was not offered then. */
  again?: boolean;
}

/** How many of each the form has room for. */
export const MAX_ROWS = { suspectedMedicines: MAX_SUSPECTED, concomitantProducts: 20, investigations: 20 } as const;
export type RowList = keyof typeof MAX_ROWS;
const ROW_NAMES: Record<RowList, string> = {
  suspectedMedicines: "suspected medicines",
  concomitantProducts: "other medicines",
  investigations: "tests",
};
/** Names what was read or answered and found no place in the form: one note for each list that is full. */
export const NO_ROOM_NOTE = "placed:full:";
export function noRoomMessage(list: RowList, names: string[]) {
  const several = names.length > 1;
  const all = several ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `${all} ${several ? "are" : "is"} not in the report: the form has room for ${MAX_ROWS[list]} ${ROW_NAMES[list]}. Write ${several ? "them" : "it"} under "${CASE_FIELDS.additionalInformation}" in the form.`;
}
/** Names photographed packs of other products than the one that was named: nobody has said whether they were taken. */
export const UNLISTED_NOTE = "unlisted:";
/** Which of these products have no entry. An entry may tell more: "Velpran 40 mg", "Velpran 40 (Telmisartan 40 mg)". */
export const notListed = (names: string[], entries: { name: string }[]) =>
  names.filter((name) => !entries.some((entry) => namesProduct(entry.name, name)));
export function unlistedMessage(names: string[]) {
  const several = names.length > 1;
  const all = several ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  const them = several ? "them" : "it";
  return `The photos also show ${several ? "packs" : "a pack"} of ${all}, which ${several ? "are" : "is"} not in the report. If the patient took ${them} too, add ${them} in the form.`;
}
/** The form has no place left for another medicine or test of this kind. */
export class NoRoomError extends Error {
  constructor(readonly list: RowList) {
    super(`The form has room for ${MAX_ROWS[list]} ${ROW_NAMES[list]}.`);
  }
}
/** Failed tries to fill the report from what is recorded, after which it is left to the reporter. */
export const FILL_TRIES = 5;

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
  /**
   * Packs on photos that belong to no entry, because the medicine is entered more than once and nothing tells which one
   * it is, by medicine. What was read from them may stand in the report still.
   */
  unplaced?: Record<string, MedicineRecord["packs"]>;
  /** Names that may be one medicine, with the reporter's answer. The key is "one medicine's key|the other's". */
  pairs: Record<string, ChatPair>;
  /**
   * Medicine rows the assistant added to the form. Any other row was typed by the reporter, and two of those are joined
   * only when they are the same entry twice.
   */
  made?: string[];
  /** Facts that fill in nothing because they were said of another strength or form than the entry has by its name. */
  setAside?: string[];
  /**
   * Set together with an answer that is recorded, and removed when the report is filled from it: the failed tries so
   * far. While it is here, the report may lack something the reporter has said.
   */
  unfilled?: number;
  /** A message with a detail of a medicine it does not name: the reporter says which one it is about. */
  unnamed?: { id: string; text: string };
  /** Packs on photos that show no name, by photo: what they show, and the medicine the reporter says it is. */
  owners: Record<string, PackOwner>;
  /**
   * Where the details of a pack without a name were put, by photo. They are taken out again when it may be another
   * medicine's (`taken`), and go to another one only when its batch or the reporter says so.
   */
  placed: Record<string, { key: string; rowId: string; taken?: boolean }>;
  /** What the documents say about death and seriousness, in their own words. */
  claims?: Claim[];
  /** Those of them the reporter has settled, by saying what is right. */
  settledClaims?: string[];
}
interface PackOwner {
  shows: string;
  /** Its place among the packs asked about: the saved entries come back in the order of their photos. */
  turn?: number;
  /** A medicine's key, its name as the reporter typed it, or one of the two below. */
  answer?: string;
  /** What that medicine was called in the report then: "Dolo 500", when there is a Dolo 650 too. */
  name?: string;
}
/** The pack is none of the medicines in the report; nobody knows which one it is. */
export const NO_OWNER = "NONE";
export const OWNER_UNKNOWN = "UNKNOWN";
export const namedOwner = (answer: string | undefined) =>
  answer && answer !== NO_OWNER && answer !== OWNER_UNKNOWN ? answer : null;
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
  owners: {},
  placed: {},
});

/** The question which medicine is suspected. */
export const SUSPECT_QUESTION = `${entityKey("medicine", "")}.name`;
/**
 * Kept with the questions put aside: this medicine, or this one of the products on its packs, was said not to be the
 * suspected one, and is not offered again.
 */
export const notSuspected = (medicine: string, product?: string) =>
  `${medicine}.suspected${product ? `:${product}` : ""}`;

/** What the documents say about a medicine that the form has no field for, used to ask with context. */
export interface MedicineHint {
  key: string;
  name: string;
  /** The date written on the prescription that lists the medicine (ISO). */
  prescribed?: string;
  /** The course written on the prescription ("5 days", "2 weeks"). */
  duration?: string;
}
const packSchema = z.object({
  name: z.string().optional(),
  batch: z.string().optional(),
  alternative: z.string().optional(),
  expiry: z.string().optional(),
  otherExpiries: z.array(z.string()).optional(),
  manufacturer: z.string().optional(),
  otherManufacturers: z.array(z.string()).optional(),
  product: z.string().optional(),
  photos: z.array(z.string()),
});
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
      unfilled: z.number().optional().catch(undefined),
      unnamed: z.object({ id: z.string(), text: z.string() }).optional().catch(undefined),
      medicines: z
        .record(
          z.string(),
          z.object({
            name: z.string(),
            edited: z.boolean().optional(),
            typed: z.string().optional(),
            before: z.array(z.string()).optional(),
            held: z.array(z.string()).optional(),
            seen: z
              .object({
                name: z.string(),
                batchLot: z.string(),
                expiryDate: z.string(),
              })
              .optional()
              .catch(undefined),
            prescribed: z.string().optional(),
            brand: z.string().optional(),
            composition: z.string().optional(),
            spellings: z.array(z.string()),
            packs: z.array(packSchema),
            documents: z.array(z.string()),
          }),
        )
        .catch({})
        .default({}),
      unplaced: z.record(z.string(), z.array(packSchema)).optional().catch(undefined),
      pairs: z
        .record(
          z.string(),
          z.object({
            a: z.string(),
            b: z.string(),
            answer: z.enum(["SAME", "DIFFERENT"]).optional().catch(undefined),
            source: z.enum(["PRESCRIPTION", "REPORT", "PAPER"]).optional().catch(undefined),
            taken: z.string().optional().catch(undefined),
            takenBy: z.string().optional().catch(undefined),
            again: z.boolean().optional().catch(undefined),
          }),
        )
        .catch({})
        .default({}),
      owners: z
        .record(
          z.string(),
          z.object({
            shows: z.string(),
            turn: z.number().optional().catch(undefined),
            answer: z.string().optional().catch(undefined),
            name: z.string().optional().catch(undefined),
          }),
        )
        .catch({})
        .default({}),
      placed: z
        .record(z.string(), z.object({ key: z.string(), rowId: z.string(), taken: z.boolean().optional() }))
        .catch({})
        .default({}),
      made: z.array(z.string()).catch([]).default([]),
      setAside: z.array(z.string()).optional().catch(undefined),
      claims: z
        .array(
          z.object({
            id: z.string(),
            field: z.string(),
            value: z.string(),
            quote: z.string(),
            source: z.string(),
          }),
        )
        .optional()
        .catch(undefined),
      settledClaims: z.array(z.string()).optional().catch(undefined),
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
  Object.assign(new RegExp(`(?<=^(?!.*\\b(?:${negation})\\b).*)\\b(?:${pattern})`, "i"), {
    /** The cue wherever it stands, also negated. */
    anywhere: `\\b(?:${pattern})`,
  });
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
  "outcome:FATAL": /\b(?:die[ds]?|death|fatal|expired|passed away)\b/i,
  "seriousAnswer:NO": /\b(?:not serious|non[- ]?serious|mild|minor|no)\b/i,
  "seriousAnswer:YES": unless(
    "not serious|non[- ]?serious|not life",
    "serious|hospital\\w*|admitted|life[- ]threatening|death|died|dead|fatal|expired|passed away|disab\\w*|icu",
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
  "seriousnessCriteria:DEATH": /\b(?:die[ds]?|death|fatal|expired|passed away)\b/i,
  "seriousnessCriteria:LIFE_THREATENING": unless("not", "life[- ]threatening"),
  "seriousnessCriteria:HOSPITALISATION": unless(NEGATED_FINDING, "hospital\\w*|admitted|admission|icu"),
  "seriousnessCriteria:DISABILITY": unless(NEGATED_FINDING, "disab\\w*|incapacit\\w*"),
  "seriousnessCriteria:CONGENITAL_ANOMALY": unless(NEGATED_FINDING, "congenital|birth defect"),
  "seriousnessCriteria:OTHER_MEDICALLY_IMPORTANT": /\b(?:medically important|important medical)\b/i,
};

const NEARLY =
  /\b(?:almost|nearly|mostly|partly|partially)\s+(?:\w+\s+)?(?:gone|recovered|resolved|cleared|subsided|disappeared|healed|fine|well|normal|better)\b/i;
/**
 * The option the reporter's words give when the reading says another one: "he is a bit better" is Recovering, never
 * Recovered. Null when the words fit the reading, no option, or several.
 */
export function optionInWords(field: string, value: string, quote: string): string | null {
  if (!["outcome", "actionTaken"].includes(field) || !ENUM_CUES[`${field}:${value}`]) return null;
  if (field === "outcome" && value === "RECOVERED" && NEARLY.test(quote)) return "RECOVERING";
  return needsEvidenceCheck(field, value, quote) ? optionSaid(field, quote) : null;
}
/** The one option whose words the quote holds without taking them back. */
function optionSaid(field: string, quote: string): string | null {
  const fits = Object.keys(FIELD_OPTIONS[field]).filter((option) => {
    const found = ENUM_CUES[`${field}:${option}`]?.exec(quote);
    return (
      found &&
      !/(?:\b(?:not|never|no)|n['’]t)\s*(?:\w+\s+)?$/i.test(quote.slice(0, found.index)) &&
      !optionDenied(`${field}:${option}`, quote)
    );
  });
  return fits.length === 1 ? fits[0] : null;
}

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
/**
 * Whether a text names this very medicine: "Also took Clopidogrel." does; "Examplex Plus", "Examplex-D" and "Examplex
 * 100" do not name "Examplex" or "Examplex 10".
 */
export function writtenIn(text: string, name: string): boolean {
  const [all, own] = [text.toLowerCase(), name.trim().toLowerCase()];
  for (let at = own ? all.indexOf(own) : -1; at >= 0; at = all.indexOf(own, at + 1)) {
    const after = all.slice(at + own.length);
    if (/[\p{L}\d]$/u.test(all.slice(0, at)) || /^(?:-?[\p{L}\d]|[.,]\d|\s+[a-z]\b)/u.test(after)) continue;
    // "Metformin XR" and "Metformin sustained release" are other products than "Metformin".
    const next = after.match(/^\s+[a-z]+(?:[\s-]+[a-z]+)?/)?.[0] ?? "";
    if (!packDifference(own, { name: own + next, composition: "" })) return true;
  }
  return false;
}
/** A yes/no reading is clear only when the words say it. */
const BOOLEAN_CUES: Record<string, RegExp> = {
  "usedToTreatReaction:true":
    /\b(?:treat(?:ed|ment)?|reliev\w*|to control|managed with|for (?:it|this|that|the (?:reaction|rash|itch\w*|symptoms?|swelling|allergy|hives|urticaria)))\b/i,
  "ongoing:true": /\b(?:still|continu\w*|ongoing|daily|regularly|currently|every day|is on|remains on)\b/i,
  "ongoing:false": /\b(?:stopped|discontinued|withdrawn|withheld|no longer|completed|finished)\b/i,
  "reactionOngoing:true":
    /\b(?:still|ongoing|persist\w*|continu\w*|not (?:yet )?(?:resolved|recovered|better|gone))\b/i,
  "reactionOngoing:false": /\b(?:resolved|recovered|stopped|subsided|disappeared|gone|settled|cleared)\b/i,
};
/** What the quote says of an option it has the words for: "not stopped" and "stop if a rash appears" take it back. */
function saidOfOption(key: string, quote: string): Said {
  const cue: (RegExp & { anywhere?: string }) | undefined = ENUM_CUES[key] ?? BOOLEAN_CUES[key];
  return cue ? optionAt(quote, new RegExp(cue.anywhere ?? cue.source), key.startsWith("actionTaken:")) : "YES";
}
const optionDenied = (key: string, quote: string) => saidOfOption(key, quote) === "NO";
/**
 * A value held to what its own quote says. "Fever" from "no fever" and Drug withdrawn from "not stopped" are left out
 * (null), so that they stay missing and are asked; "Rash, fever" from "rash, no fever" keeps the rash.
 */
export function heldToQuote(field: string, value: string, quote: string): string | null {
  if (!quote.trim()) return value;
  if (STATED.has(field)) return withoutDenied(field, value, quote);
  if (DATE_FIELDS.has(field)) return endSaid(field, quote) === "NO" ? null : value;
  if (ARRAY_FIELDS.has(field)) {
    const items = criteriaIn(value);
    const kept = items.filter((item) => !optionDenied(`${field}:${item}`, quote));
    return kept.length === items.length ? value : kept.length ? JSON.stringify(kept) : null;
  }
  if (!optionDenied(`${field}:${value}`, quote)) return value;
  if (!BOOLEAN_FIELDS.has(field))
    return field === "outcome" || field === "actionTaken" ? optionSaid(field, quote) : null;
  const other = value === "true" ? "false" : "true";
  return BOOLEAN_CUES[`${field}:${other}`]?.test(quote) && !optionDenied(`${field}:${other}`, quote) ? other : null;
}
/** Whether words leave a value open without denying it: "no fever and vomiting", "not recovered until 14/11". */
export const leftOpen = (field: string, value: string, words: string): boolean =>
  doubtfullyDenied(field, value, words) ||
  endSaid(field, words) === "DOUBT" ||
  (ARRAY_FIELDS.has(field) ? criteriaIn(value) : [value]).some((o) => saidOfOption(`${field}:${o}`, words) === "DOUBT");
/** Conservative quote checks flag transformations; they never certify what an image says. */
export function needsEvidenceCheck(field: string, value: string, quote: string): boolean {
  if (!quote.trim()) return true;
  if (heldToQuote(field, value, quote) !== value || overstated(field, value, quote)) return true;
  if (leftOpen(field, value, quote)) return true;
  // Admission that was only advised, or refused.
  if (
    field === "seriousnessCriteria" &&
    value.includes("HOSPITALISATION") &&
    /\b(?:advi[sc]ed?|refus\w*|declin\w*|planned)\b/i.test(quote) &&
    !/\b(?:admitted|hospitali[sz]ed)\b/i.test(quote)
  )
    return true;
  if (dateOfSomethingElse(field, quote) || numberOfSomethingElse(field, value, quote)) return true;
  if (field === "manufacturer" && /\bmarketed\b/i.test(quote) && !/\bm(?:fd|fg|fr|anufactur\w*)\b/i.test(quote))
    return true;
  if (field === "frequency" && sameFrequency(value, quote) && (!foodOf(value) || foodOf(quote))) return false;
  if (field === "dose") quote = plainFractions(quote);
  // "14.10.26" is a date, not 14.1 and 26.
  if (DATE_FIELDS.has(field)) quote = quote.replace(/(?<=\d)\.(?=\d)/g, "/");
  if (field === "weightKg") quote = quote.replace(/(\d),(\d{1,2})(?!\d)/g, "$1.$2");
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
  if (field === "dose" && partOfAmount(value, quote)) return true;
  // A licence number, price or barcode read as the batch number.
  if (
    field === "batchLot" &&
    /\b(?:lic|licen[cs]e|mrp|price|rs|[md]\.?\s*l\.?\s*no|regn?)\b|₹/i.test(quote) &&
    !/\b(?:batch|b\.?\s*no|lot)\b/i.test(quote)
  )
    return true;
  if (field === "weightKg" && /\blbs?\b|\bpounds?\b/i.test(quote.replace(/(\d)([a-z])/gi, "$1 $2"))) return true;
  const canonical = (text: string) =>
    text
      .toLowerCase()
      .replace(/\b(?:cap|caps|capsules)\b/g, "capsule")
      .replace(/\b(?:tab|tabs|tablets)\b/g, "tablet")
      .replace(/(?<=\d\s*)gms?\b/g, "g");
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
  if (STATED.has(field) && sameInOtherWords(value, quote)) return false;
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
    return !BOOLEAN_CUES[`${field}:${value}`]?.test(quote);
  }
  if (field === "ageUnit") {
    return !(Object.hasOwn(AGE_UNIT_WORDS, value) && AGE_UNIT_WORDS[value as AgeUnitName].test(quote));
  }
  if (field === "gender")
    return !(
      {
        MALE: /\b(?:m|male|man|boy|gentleman|mr|he|his|him)\b/i,
        FEMALE: /\b(?:f|fem|female|woman|girl|lady|mrs|ms|miss|she|her)\b/i,
        OTHER: /\bother\b/i,
      } as Record<string, RegExp>
    )[value]?.test(quote);
  return true;
}
type AgeUnitName = "YEARS" | "MONTHS" | "WEEKS" | "DAYS";
/** The units of an age as they are written in English and in Indian languages, in their own script or in Latin letters. */
export const AGE_UNIT_WORDS: Record<AgeUnitName, RegExp> = {
  YEARS:
    /(?<![a-z])(?:y|yo|y\/o|yrs?|years?|saal|varsh\w*|baras)(?![a-z])|साल|वर्ष|बरस|ವರ್ಷ|வயது|வருட|ஆண்டு|సంవత్స|ఏళ్ల|വയസ|വർഷ|বছর|વર્ષ|ਸਾਲ|سال/iu,
  MONTHS:
    /(?<![a-z])(?:mo|mos|mons?|mths?|months?|mahin\w*|maheen\w*)(?![a-z])|महीन|महिन|माह|मास|ತಿಂಗಳ|மாத|నెల|മാസ|মাস|મહિન|ਮਹੀਨ|مہین/iu,
  WEEKS:
    /(?<![a-z])(?:w|wks?|weeks?|haft[aey]\w*|saptah\w*)(?![a-z])|हफ़्त|हफ्त|सप्ताह|आठवड|ವಾರ|வார|వార|ആഴ്ച|সপ্তাহ|અઠવાડ|ਹਫ਼ਤ|ہفت/iu,
  DAYS: /(?<![a-z])(?:d|days?|din|divas\w*)(?![a-z])|दिन|दिवस|ದಿನ|நாள்|நாட்க|రోజ|ദിവസ|দিন|દિવસ|ਦਿਨ|دن/iu,
};
/** A time, not an age: "for 6 days", "6 days ago", "10 days after starting". "6 months of age" is one. */
const TIME_BEFORE = /(?:\b(?:for|since|last|past|after|within|in|x)|×)\s*$/i;
const TIME_AFTER = /^\s*(?:ago|back|after|before|later|earlier|since|post|prior|into|from|of(?!\s+age))\b/i;
/**
 * The unit written straight after this age, whatever the AI made of it. Null when there is none or several, and when
 * the number also stands without one: "She is 6, the rash came 6 days ago".
 */
export function ageUnitIn(text: string, age: string): AgeUnitName | null {
  const digits = [0x966, 0x9e6, 0xa66, 0xae6, 0xbe6, 0xc66, 0xce6, 0xd66];
  const plain = text.replace(/\p{Nd}/gu, (d) => {
    const from = digits.find((start) => d.charCodeAt(0) >= start && d.charCodeAt(0) <= start + 9);
    return from ? String(d.charCodeAt(0) - from) : d;
  });
  const units = new Set<AgeUnitName>();
  for (const m of plain.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)(?:[\s-]*([\p{L}\p{M}/]+))?/gu)) {
    if (Number(m[1]) !== Number(age)) continue;
    const word = m[2] ?? "";
    const rest = plain.slice(m.index + m[0].length);
    // "6m old": otherwise an "m" is a man.
    const written = /^m$/i.test(word) && /^\s*old\b/i.test(rest) ? "months" : word;
    const unit = (Object.keys(AGE_UNIT_WORDS) as AgeUnitName[]).find(
      (u) => written.match(AGE_UNIT_WORDS[u])?.index === 0,
    );
    if (!unit) return null;
    if (!TIME_BEFORE.test(plain.slice(0, m.index)) && !TIME_AFTER.test(rest)) units.add(unit);
  }
  return units.size === 1 ? [...units][0] : null;
}
/** The answer to "6 years or 6 months": "months", "6 years", "he is 6 months old". Null when it does not say one unit. */
export function ageUnitAnswered(text: string): { age?: string; unit: AgeUnitName } | null {
  const [age, ...others] = new Set(text.match(/\d+(?:\.\d+)?/g) ?? []);
  if (others.length) return null;
  if (age) {
    const unit = ageUnitIn(text, age);
    return unit && { age, unit };
  }
  if (/\b(?:not|or|maybe|perhaps|ago)\b|n['’]t\b|\?/i.test(text) || text.trim().split(/\s+/).length > 6) return null;
  const said = (Object.keys(AGE_UNIT_WORDS) as AgeUnitName[]).filter((u) => AGE_UNIT_WORDS[u].test(text));
  return said.length === 1 ? { unit: said[0] } : null;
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
/** Joins a medicine key and a row, for one of several entries of the report that are the same medicine by ingredient. */
export const ENTRY = "#entry:";

/** Words of a name that tell no medicine from another. */
const NAME_FILLERS = new Set("mg tab tabs tablet tablets cap caps capsule capsules ip bp usp".split(" "));
/**
 * Of several entries of one medicine by ingredient, the one a name (with the composition printed beside it) stands
 * for: the only one with that name, else the only one it does not contradict ("Taxim-O 400", composition cefixime 400
 * mg, is the entry "Cefixime 400 mg" and not "Cefixime 200 mg"). Null when it could be several of them, or none.
 */
export function entryNamed<T extends { name: string }>(entries: T[], name: string, composition = ""): T | null {
  const tokens = (text: string) =>
    (
      plainAmounts(text)
        .toLowerCase()
        .match(/\p{L}+|\d+(?:\.\d+)?/gu) ?? []
    )
      .filter((w) => !NAME_FILLERS.has(w))
      .map((w) => (/^\d/.test(w) ? String(Number(w)) : w));
  const whole = (text: string) => tokens(text).join(" ");
  const words = (text: string) =>
    tokens(text)
      .filter((w) => !/^\d/.test(w))
      .join(" ");
  const fits = (entry: T) => productDifference(entry.name, `${name} ${composition}`.trim()) === null;
  const named = entries.filter((e) => words(e.name) === words(name));
  const exact = named.filter((e) => whole(e.name) === whole(name));
  // The same brand in another strength or kind is no sign that the pack is one of the others: "Dolo 650" is not
  // "Paracetamol 650 mg" while "Dolo 500" is in the report.
  const [brand] = words(name).split(" ");
  // A brand that only one of them has: "Ambisome" is "Ambisome (Liposomal Amphotericin B 50 mg)".
  const holding = entries.filter((e) => ` ${whole(e.name)} `.includes(` ${whole(name)} `));
  const others = entries.filter((e) => e !== holding[0]);
  if (brand && !named.length && holding.length === 1)
    if (!others.some((e) => `${words(e.name)} ${medicineKey(e.name)}`.includes(brand))) return holding[0];
  if (!named.length && entries.some((e) => words(e.name).split(" ")[0] === brand && !fits(e))) return null;
  const possible = (exact.length ? exact : named.length ? named : entries).filter(fits);
  return possible.length === 1 ? possible[0] : null;
}

type NamedRow = { id?: string; name: string };
/** The entries of the report that are this medicine by ingredient, itself included. */
const alikeIn = (values: CaseFormValues, row: NamedRow): NamedRow[] =>
  [...values.suspectedMedicines, ...values.concomitantProducts].filter(
    (m) => m.name && entityKey("medicine", m.name) === entityKey("medicine", row.name),
  );
/** Whether a name stands for this entry, and not for another one of the same ingredient (two strengths, two forms). */
export function namesEntry(values: CaseFormValues, row: NamedRow, name: string) {
  const alike = alikeIn(values, row);
  if (alike.length < 2) return sameMedicine(name, row.name);
  return Boolean(row.id) && entryNamed(alike, name)?.id === row.id;
}
/**
 * The key a question about this entry goes by: that of its medicine, or its own when the report has another entry of
 * the same ingredient, so that an answer or a skip counts for one of them only.
 */
export function entryKeyOf(values: CaseFormValues, state: ChatState, row: NamedRow) {
  const key = entityKey("medicine", row.name);
  const linked = state.entities[key]?.rowId;
  if (row.id && linked === row.id) return key;
  const own = Object.keys(state.entities).find((k) => k.includes("#") && state.entities[k].rowId === row.id);
  if (alikeIn(values, row).length > 1) return own ?? `${key}${ENTRY}${row.id}`;
  // One brand on packs with other ingredients: its key names one of them, and the entry may be the other.
  const ofBrand = Object.keys(state.entities).find(
    (k) => !k.includes("#") && row.id && state.entities[k].rowId === row.id && state.medicines[k]?.name === row.name,
  );
  if (!linked && ofBrand) return ofBrand;
  // The only one left, while the medicine's key is still that of an entry since removed, or renamed to another
  // medicine: what was answered or skipped for that one does not count for this one.
  return (linked || state.roles[key] === "SKIP") && own?.startsWith(`${key}#`) ? own : key;
}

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
  // One of several entries of a medicine: its key says which row it is, or was before it moved to the other list.
  const entryOf = fact.entityKey.split(ENTRY)[1];
  if (entryOf)
    for (const list of ["suspectedMedicines", "concomitantProducts"] as const) {
      const index = values[list].findIndex((r) => r.id === entryOf || r.id?.endsWith(`:${fact.entityKey}`));
      if (index >= 0) return { list, index };
    }
  // A line of a prescription that shares its ingredient with another line, or a pack of another type or salt, has
  // only the entry made for it, and that entry is no other's.
  const special = (key: string) => [LINE, PRODUCT, ENTRY].some((own) => key.includes(own));
  if (special(fact.entityKey)) return null;
  const taken = new Set(
    Object.entries(state.entities).flatMap(([key, e]) =>
      key.includes(LINE) || key.includes(PRODUCT) ? [e.rowId] : [],
    ),
  );
  for (const list of fact.entity === "medicine"
    ? (["suspectedMedicines", "concomitantProducts"] as const)
    : (["investigations"] as const)) {
    const index = values[list].findIndex(
      (row) =>
        !taken.has(row.id ?? "") && entityKey(fact.entity, "name" in row ? row.name : row.testName) === fact.entityKey,
    );
    if (index >= 0) return { list, index };
  }
  // A one-letter spelling difference in a long medicine name ("cetrizine") is the same medicine.
  if (fact.entity === "medicine" && fact.entityName)
    for (const list of ["suspectedMedicines", "concomitantProducts"] as const) {
      const index = values[list].findIndex(
        (row) => row.name && !taken.has(row.id ?? "") && sameMedicine(row.name, fact.entityName),
      );
      if (index >= 0) return { list, index };
    }
  return null;
}

/**
 * Medicines that were among the others, and that the reporter has entered as suspected in the form since: their place
 * now. The report form has more fields there (batch, expiry), which their packs may show.
 */
export function suspectedInForm(values: CaseFormValues, state: ChatState): { key: string; index: number }[] {
  return Object.entries(state.entities).flatMap(([key, { rowId, list }]) => {
    if (list !== "concomitantProducts" || values.concomitantProducts.some((r) => r.id === rowId)) return [];
    const now = rowFor(values, state, { entity: "medicine", entityKey: key, entityName: "" });
    return now?.list === "suspectedMedicines" ? [{ key, index: now.index }] : [];
  });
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
const ROW_SHAPES: Record<ChatFact["entity"], Record<string, z.ZodType>> = {
  case: caseFormSchema.shape,
  medicine: { ...concomitantProductSchema.shape, ...suspectedMedicineSchema.shape },
  investigation: investigationSchema.shape,
};
/** Whether the form takes this value: a photo may show a longer text than the field has room for. */
export function fitsForm(fact: Pick<ChatFact, "entity" | "field" | "value">): boolean {
  try {
    return ROW_SHAPES[fact.entity][fact.field]?.safeParse(parsedFactValue(fact.field, fact.value)).success ?? true;
  } catch {
    return false;
  }
}
/**
 * Whitelist first, validate the complete form afterwards. No protected properties can be written. A value that the
 * form refuses leaves everything as it was: left in the entry, it would keep all other values out too.
 */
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
        if (values[list].length >= MAX_ROWS[list]) throw new NoRoomError(list);
        values[list].push({
          ...(list === "suspectedMedicines"
            ? emptySuspectedMedicine()
            : { ...emptyConcomitantProduct(), usedToTreatReaction: role === "TREATMENT" }),
          name: nameForForm(medicineDisplayName(fact.entityName)),
          id: `chat-new:${fact.entityKey}`,
        } as never);
        location = { list, index: values[list].length - 1 };
      } else {
        if (values.investigations.length >= MAX_ROWS.investigations) throw new NoRoomError("investigations");
        values.investigations.push({
          ...emptyInvestigation(),
          testName: nameForForm(fact.entityName),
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
  const before = { row: { ...row }, deferred: state.deferred, attempts: { ...state.attempts } };
  // Stopped after all: it is not still taken, and when it was stopped was not asked before.
  if (fact.field === "actionTaken" && parsedValue === "DRUG_WITHDRAWN" && "ongoing" in row) {
    const key = entryKeyOf(values, state, row as unknown as NamedRow);
    if ((row.ongoing || MEDICINE_CONTINUED.has(String(row.actionTaken))) && !state.deferred.includes(stoppedLater(key)))
      state.deferred = [...state.deferred, stoppedLater(key)];
    row.ongoing = false;
  }
  // Keep the most informative name for the same medicine ("Amoxicillin 500 mg capsule" over "amoxicillin").
  row[fact.field] =
    fact.entity === "medicine" && fact.field === "name"
      ? medicineDisplayName(bestMedicineName([typeof row.name === "string" ? row.name : "", String(parsedValue)]))
      : fact.field === "route" && typeof parsedValue === "string"
        ? normalizeRoute(parsedValue)
        : parsedValue;
  if (fact.field === "stopDate" && (parsedValue as { value?: string }).value) row.ongoing = false;
  if (fact.field === "reactionStopDate" && (parsedValue as { value?: string }).value) row.reactionOngoing = false;
  if (fact.field === "ongoing" && parsedValue === true) {
    row.stopDate = { value: "", approx: false };
    // "Sorry, it is still taken" after "stopped": it was not withdrawn either, so what was done is asked again.
    if (row.actionTaken === "DRUG_WITHDRAWN") {
      row.actionTaken = "";
      const asked = `${entryKeyOf(values, state, row as unknown as NamedRow)}.actionTaken`;
      state.deferred = state.deferred.filter((key) => key !== asked);
      delete state.attempts[asked];
    }
  }
  // Recovered after all: the reaction is not going on any more.
  if (fact.field === "outcome" && ENDED_OUTCOMES.has(String(parsedValue))) row.reactionOngoing = false;
  if (fact.field === "reactionOngoing" && parsedValue === true) row.reactionStopDate = { value: "", approx: false };
  if (Array.isArray(row.unknownFields)) row.unknownFields = row.unknownFields.filter((f) => f !== fact.field);
  const parsed = caseFormSchema.safeParse(values);
  if (!parsed.success) {
    Object.assign(row, before.row);
    state.deferred = before.deferred;
    state.attempts = before.attempts;
    throw new Error(parsed.error.issues[0].message);
  }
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
   * pair: whether two names are one medicine, or (field "taken") which of two products was taken; pack: which of two packs was taken; confirm: whether hard-to-read print
   * was read right; which: which medicine the last answer was about; owner: which medicine a pack without a name is;
   * course: which of two doses and frequencies was taken.
   */
  kind?: "role" | "suspect" | "group" | "pair" | "pack" | "confirm" | "which" | "owner" | "course";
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
  /** The photos of the packs to choose from. Kept with the answer, which says nothing about a pack seen later. */
  packPhotos?: string[];
}

/** What the photos say about the medicine in this row of the report. */
export function recordOf(state: ChatState, row: { id?: string; name: string }): MedicineRecord | undefined {
  const key = Object.keys(state.medicines).find((k) => row.id && state.entities[k]?.rowId === row.id);
  return (key && state.medicines[key]) || Object.values(state.medicines).find((m) => m.name === row.name);
}

/**
 * Whether a name only says what is in the medicine. "Zorvix 10 mg (Amitriptyline 10 mg)" does not, also when the app has
 * no Zorvix on its list; neither does a name with the first word of one of these brands.
 */
export function onlyContents(name: string, ...brands: string[]): boolean {
  const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (brandsOf(name).length || !isRecognised(name.split("(")[0].trim() || name)) return false;
  return !brands.some((brand) => words(name).includes(words(brand)[0]));
}

/** The brand on the front of its pack, for a medicine called by a side that only says what is in it. */
export function frontName(state: ChatState, key: string, name: string): string {
  const brand = state.medicines[key]?.brand;
  return brand && !onlyContents(brand) && onlyContents(name, brand) ? medicineDisplayName(brand) : name;
}

/** Medicine entities read from documents or answers that are not in the report yet and have no role. */
export function unplacedMedicines(values: CaseFormValues, state: ChatState, facts: ChatFact[]) {
  const seen = new Map<string, string>();
  for (const f of facts) {
    if (f.entity !== "medicine" || state.decisions[f.id] || seen.has(f.entityKey)) continue;
    if (state.roles[f.entityKey] || rowFor(values, state, f)) continue;
    // The name on the prescription, also when its pack was photographed first.
    const name = frontName(state, f.entityKey, medicineDisplayName(f.entityName));
    const prescribed = state.medicines[f.entityKey]?.prescribed;
    seen.set(f.entityKey, prescribed && !name.toLowerCase().includes(prescribed.toLowerCase()) ? prescribed : name);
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

/**
 * What a medicine is offered as: every product on its packs when the photos show several ("Velpran 40" and "Zorvix 40",
 * with the same contents) and nobody has said which was taken. One tap then says the medicine and the pack.
 */
export function productsOffered(state: ChatState, key: string, every = false): string[] {
  const record = state.medicines[key];
  const packs = (record?.packs ?? []).filter((p) => p.product);
  // Asked again, the entry has the name of the product that was chosen before: that one is not the only choice.
  const said = every ? [] : [record?.typed, record?.prescribed].filter((name) => name !== undefined);
  const names = packsNamed(packs, said).map((p) => medicineDisplayName(p.product!));
  return new Set(names).size > 1 ? [...new Set(names)] : [];
}

/**
 * Moves an existing medicine row to the list its new role needs, keeping the shared details. False when that list is
 * full: the row stays where it is.
 */
export function moveMedicine(
  values: CaseFormValues,
  state: ChatState,
  key: string,
  name: string,
  role: MedicineRole,
): boolean {
  const location = rowFor(values, state, { entity: "medicine", entityKey: key, entityName: name });
  if (!location || role === "SKIP") return true;
  const target = role === "SUSPECTED" ? "suspectedMedicines" : "concomitantProducts";
  if (location.list === target) {
    if (target === "concomitantProducts")
      values.concomitantProducts[location.index].usedToTreatReaction = role === "TREATMENT";
    return true;
  }
  if (location.list === "investigations") return true;
  if (values[target].length >= MAX_ROWS[target]) return false;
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
  // The entry stays linked to what was read for it: a pack of another form must not become the prescribed medicine by
  // its ingredient alone.
  const moved = { rowId: base.id as string, list: target } as const;
  for (const [k, entity] of Object.entries(state.entities))
    if (old.id && entity.rowId === old.id) state.entities[k] = { ...moved };
  state.entities[key] = { ...moved };
  return true;
}

/** After a save, rows added or moved to the other list have new ids: what points to them follows. */
export function relinkRows(
  values: CaseFormValues,
  state: ChatState,
  ids: Record<"suspectedMedicines" | "concomitantProducts" | "investigations", string[]>,
) {
  for (const list of ["suspectedMedicines", "concomitantProducts", "investigations"] as const)
    values[list].forEach((row, i) => {
      if (!row.id || row.id === ids[list][i]) return;
      for (const [key, entity] of Object.entries(state.entities))
        if (entity.rowId === row.id) state.entities[key] = { rowId: ids[list][i], list };
    });
  // Rows the assistant added, so they are never taken for the reporter's own (see mergeDuplicateRows).
  const kept = new Set([...ids.suspectedMedicines, ...ids.concomitantProducts]);
  const added = (["suspectedMedicines", "concomitantProducts"] as const).flatMap((list) =>
    values[list].flatMap((row, i) => (row.id?.startsWith("chat-new:") ? [ids[list][i]] : [])),
  );
  state.made = [...new Set([...(state.made ?? []).filter((id) => kept.has(id)), ...added])];
}

const UNKNOWN_ANSWER =
  /^(?:(?:i|we)\s+)?(?:unknown|unk|not known|(?:don'?t|dnt|do not) (?:know?|knw|no)|no idea|no clue|not aware|unkn?o?wn|not knw?o?wn|not sure|unsure|not certain|not clear|unclear|hard to say|can'?t tell|cannot tell|n\/?a|not available|not applicable|can'?t say|cannot say|can'?t remember|cannot remember|don'?t remember|not recorded|not mentioned|not documented|not given on the (?:document|prescription)|skip|pass|-+|\?+)(?:\s+(?:this|that|it))?[.!]*$/i;
/** "Which one", "which of them it was", "which medicine caused it" after "don't know". */
const WHICH_ONE =
  /\s+which\b(?:\s+(?:one|medicines?|drugs?|tablets?|of|them|these|those|the|two|three|it|this|that|is|was|did|exactly|caus(?:ed|es)|reaction|rash))*[.!]*$/i;
/** True when an answer means "I do not know this" in any common phrasing. */
export function isUnknownAnswer(text: string) {
  return UNKNOWN_ANSWER.test(text.trim().toLowerCase().replace(/[‘’`]/g, "'").replace(WHICH_ONE, ""));
}
/**
 * An answer to one question that means "I do not know", also in letters: "dk", "idk", "nk". Where the patient's
 * initials are asked for, those letters are initials.
 */
export const isUnknownReply = (text: string, field: string) =>
  isUnknownAnswer(text) ||
  (field !== "patient" &&
    field !== "patientInitials" &&
    /^(?:i\s?dk|dk|nk|d\/k|n\/k|dunno)[.!]*$/i.test(text.trim().replace(WHICH_ONE, "")));
/** The weight in kilograms, when the words give it in pounds: "110" from "110 lbs" is 49.9. */
export function kilograms(value: string, quote: string): string {
  const said = quote.match(/(?<![\d.,])(\d{1,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/i);
  return said && Number(said[1]) === Number(value) ? String(Math.round(Number(value) * 4.5359237) / 10) : value;
}
const ANY_OF_THEM =
  /^(?:(?:it\s+)?(?:can|could|may|might)\s+(?:have\s+been|be)\s+)?(?:(?:any|either)(?:\s+one)?|(?:any|either|one)\s+of\s+(?:them|these|those|the\s+(?:two|three)))[.!]*$/i;
/** The answer to which medicine is suspected says that nobody knows: "not sure", "could be any of them". */
export const suspectNotKnown = (text: string) => isUnknownReply(text, "name") || ANY_OF_THEM.test(text.trim());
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
      if (/^(?:f|fem|female|woman|girl|lady)$/i.test(v)) return "FEMALE";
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
  // "52,5 kg" is 52.5.
  const kilos = field === "weightKg" && v.match(/^(\d{1,3})(?:[.,](\d{1,2}))?\s*(?:kgs?|kilos?|kilograms?)?\.?$/i);
  if (kilos) return [kilos[1], kilos[2]].filter(Boolean).join(".");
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
    .replace(/\s+/g, " ")
    // Two numbers stay two: "1 500 mg" is not "1500 mg".
    .replace(/(?<!\d)\s+|\s+(?!\d)/g, "")
    .replace(/[.,;]+$/, "");
/** "1-0-0 A/F" and "once a day", but not "once a day before food". */
function sameFrequency(a: string, b: string): boolean {
  const [x, y] = [foodOf(a), foodOf(b)];
  return frequencyCode(a) !== null && frequencyCode(a) === frequencyCode(b) && !(x && y && x !== y);
}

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
  if (field === "dose" && /[½¼¾]/.test(a + b)) return equivalentValues(field, plainFractions(x), plainFractions(y));
  if (FIELD_OPTIONS[field] || BOOLEAN_FIELDS.has(field) || DATE_FIELDS.has(field) || ARRAY_FIELDS.has(field))
    return false;
  if (field === "name") return sameMedicine(x, y);
  if (field === "route") return normalizeRoute(x).toLowerCase() === normalizeRoute(y).toLowerCase();
  if (field === "frequency" && sameFrequency(x, y)) return true;
  if (canonicalText(x) === canonicalText(y)) return true;
  // A code is one only when every character is, in order: "A-100" is not "100-A".
  const code = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (field === "batchLot") return code(x) === code(y);
  // Numbers are compared whole and in order: "0.5 mg" is not "5.0 mg", nor "1-0-1" "0-1-0".
  const numbers = (text: string) => (plainAmounts(text).match(/\d+(?:\.\d+)?/g) ?? []).map(Number).join();
  if (numbers(x) !== numbers(y)) return false;
  // Each number keeps its unit: "10 mg/5 ml" is not "10 ml/5 mg".
  const unit = (w: string) => (/^caps?(?:ules)?$/.test(w) ? "capsule" : /^tab(?:s|lets)?$/.test(w) ? "tablet" : w);
  const measured = (text: string) =>
    [
      ...plainAmounts(text)
        .toLowerCase()
        .matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+|%)/g),
    ]
      .map((m) => `${Number(m[1])} ${unit(m[2])}`)
      .join();
  if (measured(x) !== measured(y)) return false;
  // How much and how often are read in order, with the signs between the numbers: "1 mg morning 2 mg night" is not
  // "1 mg night 2 mg morning", nor "1/2 tablet" "1-2 tablets".
  const inOrder = (text: string) =>
    (
      plainAmounts(text)
        .toLowerCase()
        .replace(/[–—]/g, "-")
        .match(/[a-z]+|\d+(?:\.\d+)?|(?<=\d\s*)[-/x×:](?=\s*\d)|[+<>≤≥]/g) ?? []
    )
      .map((w) => (/^\d/.test(w) ? String(Number(w)) : unit(w)))
      .filter((w) => !EQUIVALENT_FILLERS.has(w))
      .join(" ");
  if (field === "dose" || field === "frequency") return inOrder(x) !== "" && inOrder(x) === inOrder(y);
  // The same words apart from fillers: "for fever" and "fever", "Dx: Acute sinusitis" and "acute sinusitis".
  const meaningful = (text: string) =>
    new Set(
      (
        plainAmounts(text)
          .toLowerCase()
          .match(/[a-z]+|\d+(?:\.\d+)?/g) ?? []
      )
        .map((w) => (/^\d/.test(w) ? String(Number(w)) : w))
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

export const ENDED_OUTCOMES = new Set(["RECOVERED", "RECOVERED_WITH_SEQUELAE"]);
/** Kept with the questions already asked: the medicine was recorded as still taken before it was stopped. */
const stoppedLater = (key: string) => `${key}.stoppedLater`;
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
/**
 * The question an answer was typed for, when a photo or another tab has filled it in the meantime: as it was asked, for
 * these fields. Null when it is not one that can be answered late (which medicine is suspected, are two names one).
 */
export function lateQuestion(
  key: string,
  fields: string[],
  values: CaseFormValues,
  state: ChatState,
  facts: ChatFact[],
  hints: MedicineHint[] = [],
): ChatQuestion | null {
  const field = key.slice(key.lastIndexOf(".") + 1);
  const owner = key.slice(0, -field.length - 1);
  const asked = structuredClone(values);
  const rows = [...asked.suspectedMedicines, ...asked.concomitantProducts].filter(
    (row) => row.name && entryKeyOf(values, state, row) === owner,
  );
  if (owner !== entityKey("case", "") && rows.length !== 1) return null;
  const target = (rows[0] ?? asked) as unknown as Record<string, unknown> & { unknownFields: string[] };
  for (const name of fields.length ? fields : [field]) {
    const value = target[name];
    if (typeof value === "string") target[name] = "";
    else if (value && typeof value === "object" && "value" in value) target[name] = { value: "", approx: false };
    target.unknownFields = target.unknownFields.filter((f) => f !== name);
  }
  const before = { ...state, deferred: state.deferred.filter((d) => d !== key), skipOptional: false };
  const question = openQuestions(asked, before, facts, undefined, hints).find((q) => q.key === key);
  if (!question || (question.kind && question.kind !== "group")) return null;
  return fields.length ? { ...question, fields: question.fields?.filter((f) => fields.includes(f)) } : question;
}

/** What the prescription says of this entry, and not of another strength of the same medicine. */
export function hintFor(values: CaseFormValues, state: ChatState, hints: MedicineHint[], row: NamedRow) {
  const key = entryKeyOf(values, state, row);
  const instead = prescribedInstead(state, row)?.key;
  return (
    hints.find((h) => namesEntry(values, row, h.name)) ??
    hints.find((h) => h.key === key) ??
    hints.find((h) => h.key === instead)
  );
}

/** The prescribed product in whose place the one of this entry was taken. */
function prescribedInstead(state: ChatState, row: NamedRow): { key: string; name: string } | undefined {
  for (const [pair, { a, source, taken }] of Object.entries(state.pairs)) {
    const [key] = pair.split("|");
    if (source === "PRESCRIPTION" && taken && taken !== key && row.id && state.entities[taken]?.rowId === row.id)
      return { key, name: a };
  }
}
/**
 * "1 tablet, twice a day (as prescribed for Metformin 500 mg)": how the product was prescribed in whose place this one
 * was taken. Offered as a button and never filled in unasked. An amount in mg is that of the other product.
 */
function asPrescribed(state: ChatState, facts: ChatFact[], row: NamedRow, missing: string[]) {
  const other = prescribedInstead(state, row);
  if (!other) return [];
  const said = ["dose", "frequency"].flatMap((field) => {
    if (!missing.includes(field)) return [];
    const written = new Set(
      facts
        .filter((f) => f.entityKey === other.key && f.field === field && f.documentId && !f.onPack && !f.uncertain)
        .map((f) => f.value.trim()),
    );
    const [only, ...more] = written;
    return only && !more.length && !(field === "dose" && /\d\s*(?:mg|mcg|µg|μg|gm?|iu)\b/i.test(only)) ? [only] : [];
  });
  return said.length
    ? [{ label: `${said.join(", ")} (as prescribed for ${other.name})`, text: said.join(" "), add: true }]
    : [];
}

/**
 * Another dose of this medicine in a prescription or summary, which was not used because the report had one: "10 mg"
 * beside "5 mg". Not the strength printed on a pack, and not "1 tablet" beside "10 mg", which can be the same.
 */
function otherDose(values: CaseFormValues, state: ChatState, facts: ChatFact[], row: NamedRow & { dose: string }) {
  const amount = (dose: string) => {
    const [, number, unit] =
      plainAmounts(plainFractions(dose))
        .toLowerCase()
        .match(/^\s*(\d+(?:\.\d+)?)\s*([a-zµμ]+)\.?\s*$/) ?? [];
    return number ? { number: Number(number), unit: unit.replace(/^(tab|cap)\w*$/, "$1").replace(/s$/, "") } : null;
  };
  const own = amount(row.dose);
  if (!own) return null;
  return (
    facts.find((f) => {
      if (f.entity !== "medicine" || f.field !== "dose" || !f.documentId || f.onPack || f.uncertain) return false;
      if (state.decisions[f.id] !== "SKIPPED") return false;
      const place = rowFor(values, state, f);
      if (!place || place.list === "investigations" || values[place.list][place.index] !== row) return false;
      const read = amount(f.value);
      return Boolean(read && read.unit === own.unit && read.number !== own.number);
    }) ?? null
  );
}

const documentPlace = (f: ChatFact) =>
  `${f.documentName ?? "a document"}${f.sourcePage ? `, page ${f.sourcePage}` : ""}`;
/**
 * Another frequency of this medicine in a prescription or summary, with the dose that paper gives: "2 tab, twice daily"
 * beside "1 tab, once daily". The two belong together: taking only one of them would tell what no paper says.
 */
function otherCourse(
  values: CaseFormValues,
  state: ChatState,
  facts: ChatFact[],
  row: NamedRow & { dose: string; frequency: string },
) {
  const own = frequencyCode(row.frequency);
  const here = facts.filter((f) => {
    if (f.entity !== "medicine" || !["dose", "frequency"].includes(f.field)) return false;
    const place = rowFor(values, state, f);
    return place && place.list !== "investigations" && values[place.list][place.index] === row;
  });
  // What the reporter has said is not asked again.
  if (!own || here.some((f) => f.messageId)) return null;
  const other = here.find((f) => {
    const code = frequencyCode(f.value);
    return f.field === "frequency" && f.documentId && !f.uncertain && code && code !== own;
  });
  if (!other || state.decisions[other.id] !== "SKIPPED") return null;
  const dose = here.find(
    (f) => f.field === "dose" && f.documentId === other.documentId && f.sourcePage === other.sourcePage && !f.uncertain,
  );
  const now = { ...(row.dose ? { dose: row.dose } : {}), frequency: row.frequency };
  const fills = { ...(dose ? { dose: dose.value } : {}), frequency: other.value };
  const told = (course: { dose?: string; frequency: string }) =>
    [course.dose, course.frequency].filter(Boolean).join(", ");
  return { own: told(now), other: told(fills), now, fills, place: documentPlace(other) };
}

/** Every expiry date that the photos of one pack show: more than one when a photo of its batch shows another. */
export const expiriesOf = (p: { expiry?: string; otherExpiries?: string[] }): string[] =>
  p.expiry ? [p.expiry, ...(p.otherExpiries ?? [])] : [];
export const expiriesShown = (p: { expiry?: string; otherExpiries?: string[] }): string =>
  p.expiry
    ? `expiry ${expiriesOf(p)
        .map((v) => displayValue("expiryDate", v))
        .join(" or ")}`
    : "";

/**
 * The choices of "Which one did the patient take?": how each pack is called, and what choosing it fills in. A pack is
 * answered with its batch number, or with its name when the photos of two products show one batch.
 */
export function packChoices(packs: MedicinePack[]): Required<Pick<ChatQuestion, "options" | "fills">> {
  const brands = new Set(packs.flatMap((p) => (p.name ? [medicineDisplayName(p.name).toLowerCase()] : [])));
  const nameOf = (p: MedicinePack) => p.product ?? (brands.size > 1 ? p.name : undefined);
  const labels = packs.map((p) =>
    [nameOf(p) ? medicineDisplayName(nameOf(p)!) : "", p.batch ? `batch ${p.batch}` : "", expiriesShown(p)]
      .filter(Boolean)
      .join(", ")
      .replace(/^./, (c) => c.toUpperCase()),
  );
  const tellApart = (keys: (string | undefined)[]): keys is string[] =>
    keys.every(Boolean) && new Set(keys).size === keys.length;
  const products = packs.map((p) => p.product && medicineDisplayName(p.product));
  const keys = [packs.map((p) => p.batch ?? p.expiry), products].find(tellApart) ?? labels;
  // The batch alone does not tell them apart: the answer has the name too.
  const byBatch = tellApart(packs.map((p) => p.batch));
  const fills = packs.map((p, i) =>
    Object.fromEntries(
      [
        ["name", byBatch ? undefined : products[i]],
        ["batchLot", p.batch],
        ["expiryDate", p.expiry],
        ["manufacturer", p.manufacturer],
      ].filter((f): f is [string, string] => Boolean(f[1])),
    ),
  );
  return {
    options: Object.fromEntries(keys.map((key, i) => [key, labels[i]])),
    fills: Object.fromEntries(keys.map((key, i) => [key, fills[i]])),
  };
}

/** One question about what was written and every pack that does not match it. */
export interface TakenChoice {
  /** The open pairs that this question settles. */
  pairs: string[];
  /** The one written first, then the packs, each by a name of its own. */
  offered: {
    key: string;
    name: string;
    /** One of several products on the packs of this medicine: choosing it says which pack was taken too. */
    product?: string;
  }[];
}
export function takenChoice(state: ChatState, pair: string): TakenChoice | null {
  const source = state.pairs[pair]?.source;
  if (!source) return null;
  const [written] = pair.split("|");
  const pairs = Object.keys(state.pairs).filter((key) => {
    const other = state.pairs[key];
    return !other.answer && other.source === source && key.split("|")[0] === written;
  });
  const offered: TakenChoice["offered"] = [
    { key: written, name: state.pairs[pair].a },
    ...pairs.flatMap((id) => {
      const key = id.slice(written.length + 1);
      const products = productsOffered(state, key, state.pairs[id].again);
      return products.length
        ? products.map((product) => ({ key, name: product, product }))
        : [{ key, name: state.pairs[id].b }];
    }),
  ];
  const alike = (name: string) => offered.filter((o) => o.name.toLowerCase() === name.toLowerCase()).length > 1;
  return {
    pairs,
    offered: offered.map(({ key, name, product }, i) => {
      const batch = packsOffered(state, { key, product })[0]?.batch;
      return {
        key,
        ...(product ? { product } : {}),
        name: !alike(name) ? name : `${name} (${i && batch ? `batch ${batch}` : i ? `pack ${i}` : "as written"})`,
      };
    }),
  };
}
/** The packs on the photos that a choice stands for. */
export const packsOffered = (state: ChatState, { key, product }: { key: string; product?: string }): MedicinePack[] =>
  (state.medicines[key]?.packs ?? []).filter(
    (p) => !product || (p.product !== undefined && medicineDisplayName(p.product) === product),
  );
/** "The prescription says "A", the pack "B". Which one did the patient take?" */
function takenQuestion(state: ChatState, { pairs, offered }: TakenChoice): ChatQuestion {
  const quoted = (names: { name: string }[]) =>
    names.map(({ name }, i) => `${i ? (i === names.length - 1 ? " and " : ", ") : ""}"${name}"`).join("");
  const [written, ...packs] = offered;
  const pair = pairs.find((p) => !state.deferred.includes(`${p}.taken`)) ?? pairs[0];
  const from = SAYING[state.pairs[pair].source ?? "PRESCRIPTION"];
  // A pack of the one written was photographed too.
  const ofOthers = new Set(packs.flatMap((o) => packsOffered(state, o)).flatMap((p) => p.photos));
  const shown = state.medicines[written.key]?.packs.some((p) => p.photos.some((photo) => !ofOthers.has(photo)))
    ? `, and the photos show packs of ${quoted(offered)}`
    : `, the pack${packs.length > 1 ? "s" : ""} ${quoted(packs)}`;
  return {
    key: `${pair}.taken`,
    text: `${from} says "${written.name}"${shown}. Which one did the patient take?`,
    entity: "medicine",
    entityKey: pair,
    entityName: written.name,
    field: "taken",
    kind: "pair",
    check: true,
    required: false,
    options: {
      ...Object.fromEntries(offered.map(({ name }) => [name, name])),
      ...(packs.length > 1 ? { [ALL_TAKEN]: "All of them" } : { [BOTH_TAKEN]: "Both" }),
    },
  };
}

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

  // 0. "It was stopped on 25/11/2026", with several medicines in the report: one tap says which one.
  const medicineNames = [...values.suspectedMedicines, ...values.concomitantProducts].flatMap(
    (m) => m.name.trim() || [],
  );
  if (state.unnamed && medicineNames.length > 1) {
    const { id, text } = state.unnamed;
    questions.push(
      ask(
        "case",
        "",
        "which",
        `Which medicine is this about: “${text.length > 90 ? `${text.slice(0, 88).trim()}…` : text}”?`,
        {
          key: `case.which.${id}`,
          kind: "which",
          options: Object.fromEntries([...new Set(medicineNames)].map((name) => [name, name])),
        },
      ),
    );
  }

  // Two statements about death or seriousness that cannot both be true: before anything else, for it can be urgent.
  const [apart] = openContradictions(values, state);
  if (apart) questions.push(contradictionQuestion(apart, values, state));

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
  // "6" can be six years or six months. From 18 on a number alone is in years.
  const age = Number(values.ageValue);
  if (values.ageValue && !values.ageUnit && age < YEARS_FROM_AGE)
    questions.push(
      ask(
        "case",
        "",
        "ageUnit",
        age < 2
          ? "Is that age in years, months, weeks or days?"
          : `Is the patient ${values.ageValue} years or ${values.ageValue} months old?`,
        { required: true },
      ),
    );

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
  const offeredTogether = new Set<string>();
  for (const [pair, { a, b, answer }] of Object.entries(state.pairs)) {
    if (answer || offeredTogether.has(pair)) continue;
    const choice = takenChoice(state, pair);
    if (choice) {
      choice.pairs.forEach((p) => offeredTogether.add(p));
      questions.push(takenQuestion(state, choice));
    } else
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
  }

  // 3. The suspected medicine: one question, with the medicines already named as buttons. A single medicine is
  // recorded as suspected without asking (see applyFacts); the question returns only when there is a real choice,
  // including when more medicines turn up after one was taken as suspected for being the only one.
  const named = <T extends { name: string }>(rows: T[]) => rows.filter((r) => r.name.trim());
  const offeredAs = (key: string | undefined, name: string) => {
    const products = key ? productsOffered(state, key).filter((product) => !asked(notSuspected(key, product))) : [];
    return products.length ? products : [name];
  };
  const open = unplacedMedicines(values, state, facts).flatMap((m) => offeredAs(m.key, m.name));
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
  const ruledOut = (row: { id?: string; name: string }) => keysOf(row).some((key) => asked(notSuspected(key)));
  if (!statedSuspects.length && (!inferredName || open.length)) {
    // Medicines whose role is still open; if none, the other medicines already in the report.
    const candidates = [
      ...(inferredName ? offeredAs(state.inferredSuspect, inferredName) : []),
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
  if (values.seriousnessCriteria.includes("DEATH") && empty("deathDate") && apart?.topic !== "died")
    questions.push(ask("case", "", "deathDate", "What was the date of death?"));

  const askAbout = (m: NamedRow, question: ChatQuestion) => {
    const key = entryKeyOf(values, state, m);
    questions.push({ ...question, entityKey: key, key: `${key}.${question.field}` });
  };
  // Each suspected medicine brings three or four questions. When more than two were entered only because it is not known
  // which one it was, they are not asked one by one: what is missing stays visible in the report.
  const askedAbout = named(values.suspectedMedicines).filter(
    (m) => state.undecided.length < 3 || !keysOf(m).some((key) => state.undecided.includes(key)),
  );
  const factsAbout = (m: NamedRow, field: string) => {
    const key = entryKeyOf(values, state, m);
    return facts.filter(
      (f) =>
        f.entity === "medicine" && f.field === field && (f.entityKey === key || namesEntry(values, m, f.entityName)),
    );
  };
  // Photos of two packs of one medicine: only the reporter knows which one the patient took from.
  type Suspected = CaseFormValues["suspectedMedicines"][number];
  type OtherMedicine = CaseFormValues["concomitantProducts"][number];
  const packsToChoose = (m: Suspected | OtherMedicine) => {
    const record = recordOf(state, m);
    // The form has no batch and no expiry date for another medicine.
    const { batchLot, expiryDate } = "batchLot" in m ? m : { batchLot: "", expiryDate: { value: "" } };
    const held = (p: MedicinePack) =>
      batchLot
        ? [p.batch, p.alternative].includes(batchLot)
        : !expiryDate.value || expiriesOf(p).some((d) => sameExpiry(d, expiryDate.value));
    const answered = (field: string) =>
      factsAbout(m, field)
        .flatMap((f) => (f.messageId && !record?.before?.includes(f.messageId) ? [f.value] : []))
        .reverse();
    // The product may be told already: by an answer, or by the name as the reporter typed it in the form.
    const shown = (record?.packs ?? []).filter((p) => p.batch || p.expiry || p.product);
    const called = record?.edited ? packsCalled(shown, m.name) : [];
    const left = packsLeft(called.length ? called : shown, {
      names: answered("name"),
      batch: answered("batchLot")[0],
      expiry: answered("expiryDate")[0],
    });
    const typed = packsNamed(left, [(record?.edited ? m.name : record?.typed) ?? ""]);
    const packs = (typed.some(held) ? typed : left).slice(0, 5);
    return packs.length > 1 && packs.some(held) ? packs : [];
  };
  const choosesPack = (m: Suspected) => packsToChoose(m).length > 1;
  const namesProducts = (m: Suspected | OtherMedicine) => packsToChoose(m).some((p) => p.product);
  const askWhichPack = (m: Suspected | OtherMedicine) => {
    const packs = packsToChoose(m);
    const { options, fills } = packChoices(packs);
    askAbout(
      m,
      ask(
        "medicine",
        m.name,
        "pack",
        `${m.name}: the photos show ${packs.length} packs. Which one did the patient take?`,
        { kind: "pack", check: true, fills, options, packPhotos: packs.flatMap((p) => p.photos) },
      ),
    );
  };
  // Packs of two products ("Dolo 500", "Dolo 650"): the other questions call the medicine by its name.
  for (const m of askedAbout) if (namesProducts(m)) askWhichPack(m);
  // Of another medicine only its name is at stake: two packs of one product are not asked about.
  for (const m of named(values.concomitantProducts)) if (namesProducts(m)) askWhichPack(m);

  // 4a. A pack photographed without its name, which nothing links to a medicine. Asked before the details, which it gives.
  const inReport = [...named(values.suspectedMedicines), ...named(values.concomitantProducts)].map((m) => m.name);
  if (!state.skipOptional)
    for (const [pack, { shows, answer }] of Object.entries(state.owners).sort(
      ([, a], [, b]) => (a.turn ?? 0) - (b.turn ?? 0),
    )) {
      if (answer) continue;
      const names = [...new Set([...inReport, ...open])];
      questions.push({
        key: `${pack}.owner`,
        text: `A pack photo shows ${shows}, but no medicine name. Which medicine is it? ${names.length ? "Choose it, type" : "Type"} its name, or add a photo of the side with the name.`,
        entity: "medicine",
        entityKey: pack,
        entityName: "",
        field: "owner",
        kind: "owner",
        check: true,
        required: false,
        options: names.length
          ? { ...Object.fromEntries(names.map((name) => [name, name])), [NO_OWNER]: "None of these" }
          : undefined,
      });
    }

  // 5. Each suspected medicine: what was done with it (one tap, and it settles whether there is a stop date), then
  // its missing details in one question. Two strengths of one medicine are two entries, each with its own questions.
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
  for (const m of askedAbout) {
    // An answer finds its entry by the name: not possible for two entries that no name tells apart.
    if (!namesEntry(values, m, m.name)) continue;
    if (!m.actionTaken && !m.unknownFields.includes("actionTaken"))
      askAbout(m, ask("medicine", m.name, "actionTaken", `What was done with ${m.name} after the reaction?`));
    const missing = ["dose", "route", "frequency", "startDate", "stopDate", "indication"].filter(
      (field) =>
        !filledIn(m, field) &&
        !m.unknownFields.includes(field) &&
        !(field === "stopDate" && (m.ongoing || MEDICINE_CONTINUED.has(m.actionTaken))),
    );
    // What the prescription already says, so the reporter can answer "same day" or "finished the course".
    const hint = hintFor(values, state, hints, m);
    const context = [
      hint?.prescribed && missing.includes("startDate") ? `prescribed ${formatForDisplay(hint.prescribed)}` : "",
      hint?.duration && (missing.includes("stopDate") || missing.includes("startDate"))
        ? `for ${hint.duration.replace(/^\s*(?:(?:for|x|×)\s*)+(?=\d|[a-z])/i, "")}`
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    const quick = [
      ...asPrescribed(state, facts, m, missing),
      ...(likelyDates(missing, hint?.prescribed, m.actionTaken) ?? []),
    ];
    if (missing.length)
      askAbout(
        m,
        group(
          "medicine",
          m.name,
          "details",
          `${m.name}${context ? ` (${context})` : ""}: ${listOf(missing.map((f) => detailWords[f]))}?`,
          missing,
          { quick: quick.length ? quick : undefined },
        ),
      );
    const key = entryKeyOf(values, state, m);
    // "5", "1.000 mg" or "5 mg/ml" can mean two amounts: which one is asked once, and is never decided here.
    const unclear = m.dose && !asked(`${key}.dose`) ? unclearDose(m.dose, m.name) : null;
    if (unclear)
      askAbout(
        m,
        ask("medicine", m.name, "dose", `${m.name}: ${unclear.text}`, {
          check: true,
          options: unclear.options.length ? Object.fromEntries(unclear.options.map((o) => [o, o])) : undefined,
        }),
      );
    // Two papers with another dose and another frequency: one tap says which of them was followed.
    const course = asked(`${key}.course`) || asked(`${key}.dose`) ? null : otherCourse(values, state, facts, m);
    if (course)
      askAbout(
        m,
        ask(
          "medicine",
          m.name,
          "course",
          `${m.name}: the report has “${course.own}”, but ${course.place} says “${course.other}”. Which was taken?`,
          {
            kind: "course",
            check: true,
            fields: Object.keys(course.fills),
            options: { [course.own]: course.own, [course.other]: course.other },
            fills: { [course.own]: course.now, [course.other]: course.fills },
          },
        ),
      );
    const other =
      m.dose && !unclear && !course && !["dose", "course"].some((f) => asked(`${key}.${f}`))
        ? otherDose(values, state, facts, m)
        : null;
    if (other)
      askAbout(
        m,
        ask(
          "medicine",
          m.name,
          "dose",
          `${m.name}: the report has “${m.dose}”, but ${documentPlace(other)} says “${other.value}”. Which dose was taken?`,
          { check: true, options: { [m.dose]: m.dose, [other.value]: other.value } },
        ),
      );
    if (missing.includes("stopDate") && asked(`${key}.details`) && asked(stoppedLater(key)))
      askAbout(
        m,
        ask("medicine", m.name, "stopDate", `When was ${m.name} stopped?`, {
          quick: likelyDates(["stopDate"], undefined, m.actionTaken),
        }),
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
    const about = (field: string) => factsAbout(m, field);
    const choosing = choosesPack(m);
    if (choosing && !namesProducts(m)) askWhichPack(m);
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
      askAbout(
        m,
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
      askAbout(
        m,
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
  // Photos of one batch with two expiry dates, or with two companies: only the pack tells which date is printed on it,
  // and which of the two made it.
  for (const m of askedAbout)
    for (const field of ["expiryDate", "manufacturer"] as const) {
      const value = field === "expiryDate" ? m.expiryDate.value : m.manufacturer;
      const packs = recordOf(state, m)?.packs ?? [];
      const pack = packs.find((p) => (m.batchLot ? [p.batch, p.alternative].includes(m.batchLot) : packs.length === 1));
      const here = factsAbout(m, field);
      // The answer to which pack was taken tells its batch, not which of its dates is right. A date entered in the form
      // since is the reporter's, and the note on the photos is not about it.
      const open =
        !here.some((f) => f.messageId && !f.withPack) &&
        (here.some((f) => f.withPack && f.value === value) ||
          state.notes.some(
            (n) => n.kind === "CONFLICT" && n.key === `suspectedMedicines.${m.id}.${field}` && n.value === value,
          ));
      if (!pack || !open) continue;
      const shown =
        field === "expiryDate"
          ? expiriesOf(pack).sort()
          : [pack.manufacturer ?? "", ...(pack.otherManufacturers ?? [])].filter(Boolean).sort();
      // "Marketed by" is an unclear reading of the maker, and settled by a clear one.
      const clear = shown.filter((v) =>
        here.some((f) => f.documentId && !f.uncertain && equivalentValues(field, f.value, v)),
      );
      const read = (clear.length ? clear : shown).slice(0, 5);
      if (read.length < 2) continue;
      const photos = `${m.name}: the photos of ${pack.batch ? `batch ${pack.batch}` : "the pack"}`;
      askAbout(
        m,
        ask(
          "medicine",
          m.name,
          field,
          field === "expiryDate"
            ? `${photos} show ${read.length} expiry dates. Which is printed on it?`
            : `${photos} name ${read.length} companies. Which one made it? Look for “Mfd. by” on the pack.`,
          {
            check: true,
            fills: Object.fromEntries(read.map((v) => [v, { [field]: v }])),
            options: Object.fromEntries(read.map((v) => [v, displayValue(field, v)])),
          },
        ),
      );
    }
  // Print two readings disagree on ("NND0361A" or "HND0361A"): one tap settles what only the pack can tell.
  for (const m of askedAbout)
    for (const field of ["batchLot", "expiryDate"] as const) {
      const here = factsAbout(m, field);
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
      // Asked above, with every date that the photos show.
      if (!alternative || settled || questions.some((q) => q.entityName === m.name && q.field === field)) continue;
      askAbout(
        m,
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
        askAbout(
          m,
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
        askAbout(
          m,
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
  const left = questions.filter((question) => !state.deferred.includes(question.key) || isContradiction(question));
  // A mandatory question that two answers did not settle waits until the others are done; the optional ones come last.
  // Two statements that cannot both be true stay to be settled, after everything else when nobody could say.
  const place = (q: ChatQuestion) =>
    isContradiction(q) && (state.deferred.includes(q.key) || unsettled(state, q))
      ? 3
      : q.optional
        ? 2
        : unsettled(state, q)
          ? 1
          : 0;
  return left.sort((a, b) => place(a) - place(b));
}
/** A mandatory question answered twice with nothing usable. */
export const unsettled = (state: ChatState, question: ChatQuestion) =>
  question.required && (state.attempts[question.key] ?? 0) >= 2;

/** Which of two statements about death or seriousness is right. */
export const isContradiction = (question: Pick<ChatQuestion, "entity" | "field">) =>
  question.entity === "case" && (question.field === "died" || question.field === "seriousCheck");
/** One tap says which statement is right, and fills in what follows from it. */
function contradictionQuestion(apart: Contradiction, values: CaseFormValues, state: ChatState): ChatQuestion {
  const claimed = claimsAbout(apart.topic, state.claims ?? []).flatMap((c) =>
    c.field === "seriousnessCriteria" ? criteriaIn(c.value) : [],
  );
  const criteria = [...new Set<string>([...values.seriousnessCriteria, ...claimed])].filter((c) =>
    Object.hasOwn(FIELD_OPTIONS.seriousnessCriteria, c),
  );
  if (apart.topic === "died")
    return ask("case", "", "died", `${apart.message} Did the patient die?`, {
      required: true,
      check: true,
      options: { YES: "Yes, the patient died", NO: "No, the patient did not die" },
      fills: {
        YES: {
          outcome: "FATAL",
          seriousAnswer: "YES",
          seriousnessCriteria: JSON.stringify([...new Set([...values.seriousnessCriteria, "DEATH"])]),
        },
        NO: {},
      },
    });
  const reasons = criteria.filter((c) => c !== "DEATH");
  return ask("case", "", "seriousCheck", `${apart.message} Which is right?`, {
    required: true,
    check: true,
    options: {
      SERIOUS: reasons.length
        ? `Serious: ${reasons.map((c) => FIELD_OPTIONS.seriousnessCriteria[c]).join(", ")}`
        : "Serious",
      NOT_SERIOUS: "Not serious",
    },
    fills: {
      SERIOUS: {
        seriousAnswer: "YES",
        ...(reasons.length ? { seriousnessCriteria: JSON.stringify(reasons) } : {}),
      },
      NOT_SERIOUS: { seriousAnswer: "NO" },
    },
  });
}

/**
 * The reporter has said which statement is right. What the documents say is kept, and opens the question no more; what
 * the answer rules out leaves the report.
 */
export function settleContradiction(values: CaseFormValues, state: ChatState, question: ChatQuestion, answer: string) {
  const topic = question.field as Contradiction["topic"];
  state.settledClaims = [
    ...new Set([...(state.settledClaims ?? []), ...claimsAbout(topic, state.claims ?? []).map((c) => c.id)]),
  ];
  const askAgain = (...fields: string[]) => {
    const keys = new Set([question.key, ...fields.map((f) => `${entityKey("case", "")}.${f}`)]);
    state.deferred = state.deferred.filter((key) => !keys.has(key));
    for (const key of keys) delete state.attempts[key];
  };
  askAgain();
  if (topic === "seriousCheck") {
    if (answer === "NOT_SERIOUS") values.seriousnessCriteria = [];
    return;
  }
  if (answer !== "NO") return;
  if (values.outcome === "FATAL") {
    values.outcome = "";
    askAgain("outcome");
  }
  values.deathDate = { value: "", approx: false };
  if (values.seriousnessCriteria.includes("DEATH")) {
    values.seriousnessCriteria = values.seriousnessCriteria.filter((c) => c !== "DEATH");
    // Death was the only reason given: whether it was serious is open again.
    if (!values.seriousnessCriteria.length && values.seriousAnswer === "YES") {
      values.seriousAnswer = "";
      askAgain("seriousness", "seriousnessCriteria");
    }
  }
}

/** Leaves a question that no answer settled: not asked again, and nothing is said to be unknown, for nobody said so. */
export function leaveQuestion(state: ChatState, question: ChatQuestion) {
  const parts =
    question.kind === "group"
      ? (question.fields ?? []).map((f) => `${question.entityKey}.${f}`)
      : question.field === "taken"
        ? (takenChoice(state, question.entityKey)?.pairs ?? []).map((pair) => `${pair}.taken`)
        : [];
  for (const key of [question.key, ...parts]) if (!state.deferred.includes(key)) state.deferred.push(key);
}

/** Records "not known" for a question: never asked again, and marked Unknown on the form where the form allows it. */
export function deferQuestion(values: CaseFormValues, state: ChatState, question: ChatQuestion) {
  if (question.field === "taken") {
    // Nobody knows which product it was: so not which of the packs with several products either.
    for (const { key, product } of takenChoice(state, question.entityKey)?.offered ?? [])
      if (product && !state.deferred.includes(`${key}.pack`)) state.deferred.push(`${key}.pack`);
    return leaveQuestion(state, question);
  }
  if (!state.deferred.includes(question.key)) state.deferred.push(question.key);
  if (question.kind === "owner") {
    if (state.owners[question.entityKey]) state.owners[question.entityKey].answer = OWNER_UNKNOWN;
    return;
  }
  // Nobody knows which of the packs was taken: the batch and expiry of one of them would be a guess.
  if (question.kind === "pack") {
    const r = rowFor(values, state, question);
    if (r?.list !== "suspectedMedicines") return;
    const row = values.suspectedMedicines[r.index];
    // What all of them show is true of the one that was taken.
    const differs = (field: string) =>
      new Set(Object.values(question.fills ?? {}).map((f) => (f[field] ?? "").toLowerCase())).size > 1;
    if (differs("batchLot")) row.batchLot = "";
    if (differs("expiryDate")) row.expiryDate = { value: "", approx: false };
    if (differs("manufacturer")) row.manufacturer = "";
    for (const field of ["batchLot", "expiryDate", "manufacturer"])
      if (differs(field) && !row.unknownFields.includes(field)) row.unknownFields.push(field);
    return;
  }
  // Photos of one pack disagree on its date or maker, and nobody knows which is right: either would be a guess.
  if (question.fills && (question.field === "expiryDate" || question.field === "manufacturer")) {
    const r = rowFor(values, state, question);
    if (r?.list !== "suspectedMedicines") return;
    const row = values.suspectedMedicines[r.index];
    if (question.field === "expiryDate") row.expiryDate = { value: "", approx: false };
    else row.manufacturer = "";
    if (!row.unknownFields.includes(question.field)) row.unknownFields.push(question.field);
    return;
  }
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
