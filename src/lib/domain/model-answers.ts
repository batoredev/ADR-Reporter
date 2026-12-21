// Holds what the AI read from a typed answer to the words of that answer. The AI often quotes the whole message, so
// finding its quote there proves little. Every value must be made of the reporter's own words and dates: if it is not,
// those words are used instead, or the value is left out and stays visible as missing. An invented value ("Clopidogrel
// (for anticoagulation)", stopped today) is worse than a missing one.
import { dateAtEnd, datesWritten, FREQUENCY, medicinesNamed, REASON, ROUTE } from "./chat-answers";
import { monthYearOnly, parseIndianDate, resolveRelativeDate, type DateAnchors } from "./clinical-dates";
import { findMedicineMentions, frequencyCode, inferRoute } from "./medicines";
import { noneAnswer } from "./report-chat";

export interface ReadValue {
  entity: string;
  entityName: string;
  field: string;
  value: string;
  sourceText: string;
  approximate: boolean;
  uncertain: boolean;
}

// ---------------------------------------------------------------------------
// Words

const PLAIN = new Set(
  (
    "a an the and or of in on at to by with from for as is are was were be been being has have had it its this that he " +
    "she they his her their him them patient pt also"
  ).split(" "),
);
/** Words that say how much or in what form: alone they do not tell which part of a message a text is about. */
const MEASURES = new Set("mg mcg ml g gm iu od bd tds qid hs tablet capsule injection syrup".split(" "));
const SAME_WORD: Record<string, string> = {
  gave: "given",
  give: "given",
  took: "taken",
  take: "taken",
  taking: "taken",
  tab: "tablet",
  tabs: "tablet",
  cap: "capsule",
  caps: "capsule",
  inj: "injection",
  syp: "syrup",
  im: "intramuscular",
  iv: "intravenous",
  sc: "subcutaneous",
};
const wordsOf = (text: string) =>
  (text.toLowerCase().match(/[a-z]+|\d+(?:\.\d+)?/g) ?? []).map((w) => SAME_WORD[w] ?? w);
/** "Diabetic" and "diabetes", "stop" and "stopped", "Amox" and "amoxicillin"; never two different numbers. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (/^\d/.test(a) || /^\d/.test(b)) return Number(a) === Number(b);
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let shared = 0;
  while (shared < short.length && short[shared] === long[shared]) shared++;
  return (shared === short.length && shared >= 4) || (shared >= 5 && shared / long.length >= 0.6);
}
const NO = /\b(?:no|not|never|without|den(?:y|ies|ied)|nil|none|nor)\b|n['’]t\b/i;

interface Part {
  start: number;
  end: number;
  text: string;
  /** What stands between this part and the one before it. */
  gap: string;
}
const AFTER_ABBREVIATION = "(?<!\\b(?:t|tab|cap|caps|c|inj|syp|oint|dr|no|mr|mrs))";
const PARTS = `${AFTER_ABBREVIATION}\\.(?:\\s+|$)|[;,\\n]\\s*|\\s+\\+\\s+|\\s+(?:and|but|then)\\s+`;
/** In a date range each end is its own part: "from 8/11 | to 11/11", "8/11/2026 | - 11/11/2026". */
const DATE_PARTS = `${PARTS}|\\s+(?=(?:to|till|until|up\\s?to)\\s)|\\s*[–—-]\\s*(?=\\d{1,2}[/.]\\d{1,2}[/.])`;
function partsOf(message: string, breaks = PARTS): Part[] {
  const parts: Part[] = [];
  let start = 0,
    gap = "";
  for (const m of [...message.matchAll(new RegExp(breaks, "gi")), null]) {
    const end = m ? m.index : message.length;
    const text = message.slice(start, end);
    if (text.trim()) parts.push({ start, end, text, gap });
    if (!m) break;
    start = end + m[0].length;
    gap = m[0];
  }
  return parts;
}

/** The words of a text that tell which part of a message it is about. */
const tellingWords = (text: string) => wordsOf(text).filter((w) => !PLAIN.has(w) && !MEASURES.has(w));
const sharedWords = (telling: string[], own: string[]) => telling.filter((w) => own.some((o) => sameWord(o, w))).length;
/** How many telling words of a part a text also holds. */
const shared = (part: string, text: string) => sharedWords(tellingWords(part), wordsOf(text));

/** Whether a text is made of the message's own words, and denies what the message denies. */
function madeOf(text: string, message: string): boolean {
  const own = wordsOf(message);
  if (!wordsOf(text).every((w) => PLAIN.has(w) || own.some((o) => sameWord(o, w)))) return false;
  const distinct = (whole: string) => [...new Set(partsOf(whole).map((part) => part.text))];
  const parts = distinct(message).map((part) => ({ telling: tellingWords(part), denied: NO.test(part) }));
  return distinct(text).every((piece) => {
    const words = wordsOf(piece);
    let most = 0,
      denied = false;
    for (const part of parts) {
      const count = sharedWords(part.telling, words);
      if (count > most) [most, denied] = [count, part.denied];
    }
    return !most || denied === NO.test(piece);
  });
}

/** Where the quote stands, or null when it is the whole message or is not found: then it points at nothing. */
function placeOf(quote: string, message: string): { start: number; end: number } | null {
  const bare = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const start = message.toLowerCase().indexOf(quote.trim().toLowerCase());
  if (start < 0 || !quote.trim() || bare(quote) === bare(message)) return null;
  return { start, end: start + quote.trim().length };
}
const overlaps = (part: Part, place: { start: number; end: number }) =>
  part.start < place.end && part.end > place.start;

// ---------------------------------------------------------------------------
// Treatment and history

const HISTORY =
  /\b(?:known|kco|history|h\/o|nkd?a|allerg\w*|past|chronic|diabet\w*|hypertensi\w*|htn|asthma\w*|epilep\w*|pregnan\w*|lactating|breast-?feeding|ckd|cad|copd|\w*thyroid\w*|illness\w*|disease|smok\w*|alcohol\w*|comorbid\w*|(?:also|already|is|was)\s+on|takes|was\s+taking|regularly|long[-\s]term)\b|k\/c\/o/i;
const TREATED =
  /\b(?:given|gave|treat\w*|managed?|applied|advised|prescribed|refused|declined|stopped|withdrawn|withheld|inj\w*|iv|im|stat|fluids?|oxygen|nebuli\w*|cream|lotion|ointment|admitted|observ\w*|supportive|symptomatic)\b/i;

/** The chosen parts as they were written; parts that stand side by side stay one text. */
function asWritten(message: string, parts: Part[], chosen: (part: Part, at: number) => boolean): string {
  const runs: string[] = [];
  let from = -1;
  parts.forEach((part, at) => {
    if (!chosen(part, at)) return;
    if (from < 0) from = part.start;
    if (at + 1 < parts.length && chosen(parts[at + 1], at + 1)) return;
    runs.push(message.slice(from, part.end));
    from = -1;
  });
  return runs
    .join("; ")
    .replace(/^(?:yes|yeah|yep|ok|okay)\b[\s,.:]*/i, "")
    .replace(/^[\s.,;]+|[\s.,;]+$/g, "");
}

const SUBJECTS = ["reactionManagement", "medicalHistory"] as const;
/**
 * The treatment and the history in the reporter's words, each from the parts of the message that tell it. When the
 * question asked for them every part belongs to one of the two.
 */
function treatmentAndHistory(message: string, updates: ReadValue[], asked: string[]): ReadValue[] {
  const read = (field: string) => updates.find((u) => u.entity === "case" && u.field === field)?.value;
  const [management, history] = SUBJECTS.map(read);
  if (management === undefined && history === undefined) return updates;
  const isAsked = SUBJECTS.some((field) => asked.includes(field));
  const parts = partsOf(message);
  const quoteOf = (field: string) => {
    const quote = updates.find((u) => u.entity === "case" && u.field === field)?.sourceText;
    return quote === undefined ? null : placeOf(quote, message);
  };
  const [treatmentQuote, historyQuote, reactionQuote] = [...SUBJECTS, "reactionTerms"].map(quoteOf);
  const inside = (part: Part, place: ReturnType<typeof placeOf>) => place !== null && overlaps(part, place);
  // "Swelling of lips with ibuprofen" is the reaction, though it names a medicine.
  const tellsReaction = (part: Part) =>
    inside(part, reactionQuote) && !inside(part, treatmentQuote) && !TREATED.test(part.text);
  const subjects = parts.map((part): string | null => {
    const { text } = part;
    const treated = management === undefined ? 0 : shared(text, management);
    const known = history === undefined ? 0 : shared(text, history);
    if (treated !== known) return treated > known ? "reactionManagement" : "medicalHistory";
    if ((isAsked || history !== undefined) && HISTORY.test(text)) return "medicalHistory";
    if (treated || TREATED.test(text)) return "reactionManagement";
    // The AI's own words for what it quotes ("diabetic" for "a sugar patient"): the part belongs where it was quoted.
    if (inside(part, historyQuote) !== inside(part, treatmentQuote))
      return inside(part, historyQuote) ? "medicalHistory" : "reactionManagement";
    return medicinesNamed(text).length && !tellsReaction(part) ? "reactionManagement" : null;
  });
  if (isAsked) {
    // What nothing points to is the history the AI put in its own words ("sugar patient"), or goes with the part before.
    const untold = history !== undefined && !NO.test(history) && !subjects.includes("medicalHistory");
    subjects.forEach((subject, at) => {
      if (tellsReaction(parts[at])) return;
      subjects[at] ??= untold ? "medicalHistory" : (subjects[at - 1] ?? "reactionManagement");
    });
  }
  return updates.flatMap((u) => {
    if (u.entity !== "case" || !SUBJECTS.some((field) => field === u.field)) return [u];
    if (!isAsked && madeOf(u.value, message)) return [u];
    const own = asWritten(message, parts, (_, at) => subjects[at] === u.field);
    const place = placeOf(u.sourceText, message);
    const value = own || (place ? message.slice(place.start, place.end) : "");
    return value ? [{ ...u, value: noneAnswer(u.field, value) ?? value, sourceText: value }] : [];
  });
}

// ---------------------------------------------------------------------------
// The reaction

const TIME_BEFORE =
  "(?:(?:immediately|soon|just|within|about|around|in)\\s+)*(?:(?:\\d+(?:\\s*(?:-|to)\\s*\\d+)?|an?|one|two|three|half(?:\\s+an)?|(?:a\\s+)?few)\\s*(?:min(?:ute)?s?|hours?|hrs?|days?|weeks?)\\s+)?";
/** The medicine or the dose a reaction followed: "after metronidazole", "20 minutes of the injection". */
const FOLLOWED = new RegExp(
  `[\\s,;]*\\b(?:${TIME_BEFORE}(after|following|post|due\\s+to|because\\s+of|caused\\s+by|secondary\\s+to)|within\\s+${TIME_BEFORE}(of)|with|on|from|to)\\s+(?:(?:the|an?|his|her|first|second|third|last|1st|2nd|3rd|single|\\d+)\\s+)*`,
  "gi",
);
const GIVING =
  /^(?:vaccin\w*|immuni[sz]ation|injections?|inj|infusion|doses?|tablets?|capsules?|syrup|drip|medicines?|drugs?|antibiotics?|treatment|taking|having|starting|intake)\b/i;

/** "Vomiting after metronidazole, from 21/11/2026": the reaction without the medicine and the date. */
function reactionOnly(text: string, anchors?: DateAnchors): string {
  let out = text;
  for (const m of text.matchAll(FOLLOWED)) {
    const tail = text.slice(m.index + m[0].length);
    const medicine = findMedicineMentions(tail)[0]?.quote;
    if (!(medicine && tail.startsWith(medicine)) && !((m[1] || m[2]) && GIVING.test(tail))) continue;
    out = text.slice(0, m.index);
    break;
  }
  out = out.slice(0, dateAtEnd(out, anchors)?.at);
  out = out.replace(/(?<![\s,;:.-])[\s,;:.-]+$/, "");
  return /[a-z]{3}/i.test(out) ? out : text;
}

// ---------------------------------------------------------------------------
// A medicine's details

const AMOUNT = /\d|\b(?:half|quarter|one|two|three|four|five|single|an?)\b/i;
const NUMBERS: Record<string, number> = {
  half: 0.5,
  a: 1,
  an: 1,
  one: 1,
  single: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};
const numbersIn = (text: string) => wordsOf(text).map((w) => NUMBERS[w] ?? Number(w));
/** "2 sprays in each nostril at night since 15/11/2026": the dose ends where the frequency, route or date begins. */
function doseOnly(value: string, said: string): string | null {
  const ends = [ROUTE, /\b(?:since|from|for|start\w*|till|until|x)\b/i, FREQUENCY].map((p) => value.search(p));
  const upTo = (places: number[]) =>
    value.slice(0, Math.min(value.length, ...places.filter((at) => at >= 0))).replace(/(?<![\s,;(])[\s,;(]+$/, "");
  // "1 tablet in the morning and 2 | at night": the second amount needs its time.
  const cut = /(?:\band|[,+&])\s*(?:\d+(?:\.\d+)?|half|one|two|three)$/i.test(upTo(ends))
    ? upTo(ends.slice(0, 2))
    : upTo(ends);
  const dose = /\d\s*[a-z]|[a-z]{3}/i.test(cut) ? cut : ends.includes(0) ? "" : value;
  const known = numbersIn(said);
  return AMOUNT.test(dose) && numbersIn(dose).every((n) => Number.isNaN(n) || known.includes(n)) ? dose : null;
}

const EVERY_DAY =
  /\b(?:od|qd|daily|day|every|each|morning|noon|evening|night|bedtime|hs|breakfast|lunch|dinner|meals?|24)\b|\b[01]\s*-\s*[01]\s*-\s*[01]\b/i;
const HOW_OFTEN =
  /\b(?:once|single|one\s+(?:time|dose)|times|hourly|hours|twice|thrice|weekly|week|alternate|needed|required|sos|prn|stat)\b|\d\s*-\s*\d/i;
/** "400 mg once today" is one dose, not one every day. */
function frequencyOnly(value: string, message: string): string | null {
  const daily = EVERY_DAY.test(message);
  if (frequencyCode(value) === "1/day" && !daily)
    return /\b(?:once|single|stat|one\s+(?:time|dose)|1\s+dose)\b/i.test(message) ? "once" : null;
  return daily || HOW_OFTEN.test(message) || FREQUENCY.test(message) ? value : null;
}

/** A value for one of the medicine's details, in the reporter's words, or null when they say nothing about it. */
function detailOnly({ field, value, entityName }: ReadValue, message: string): string | null {
  const made = madeOf(value, message);
  if (field === "dose") return doseOnly(value, `${message} ${entityName}`);
  if (field === "frequency") return frequencyOnly(value, message);
  if (field === "route") return made || ROUTE.test(message) || inferRoute([message, entityName]) ? value : null;
  if (field === "indication")
    return made ? value : (message.match(REASON)?.[1] ?? (shared(message, value) ? value : null));
  return shared(message, value) ? value : null;
}
const DETAILS = new Set(["dose", "frequency", "route", "indication", "manufacturer", "batchLot"]);

// ---------------------------------------------------------------------------
// Dates

const NOT_ENDED =
  /(?:\b(?:not|never|yet\s+to)|n['’]?t)\s+(?:(?:yet|been|be|fully|completely|totally|entirely|quite)\s+)*(?:stop\w*|resol\w*|recover\w*|gone|go|subsid\w*|disappear\w*|settl\w*|clear\w*|cured|heal\w*|end\w*|better|well|normal|over|finish\w*|complet\w*|discontinu\w*)\b|\b(?:till|until|up\s?to)\s+(?:now|today|date)\b/gi;
const STILL = /\b(?:still|on-?going|persist\w*|continu(?:es|ed|ing))\b/i;
// Said of what was asked about, these mean it is not over either.
const PARTLY =
  /\b(?:slight(?:ly)?|mild(?:ly)?|present|remain(?:s|ing)?|partial(?:ly)?|partly|little|improving|reducing|decreasing|fading|resolving|subsiding|settling|recovering|healing)\b|\bon\s+and\s+off\b/i;
const ENDED =
  /\b(?:stop(?:ped|s)?|discontinued|withdr\w+|withheld|completed|finished|ended|last\s+dose|resolved|recovered|gone|went|subsided|disappeared|settled|clear(?:ed)?|cured|healed|fine|ok(?:ay)?|normal|well|better|relieved|over|no\s+(?:more|longer)|not\s+(?:continued|taken|given)|died|death|expired|passed\s+away)\b|^(?:to|till|until|up\s?to)\b/i;
const BEGAN = /\b(?:start\w*|beg[au]n|since|from|onset|notic\w*|develop\w*|appear\w*|came)\b/i;
const MEDICINE_ENDED = /\b(?:stop(?:ped|s)?|discontinued|withdr\w+|withheld|completed|finished|last\s+dose)\b/gi;
/** One dose begins and ends on its day: "given only on 24/11/2026", "once orally today"; not "once daily". */
const ONE_DOSE =
  /\bonly\s+on\b|\b(?:single|one)\s+(?:dose|shot|time)\b|\bstat\b|\bonce\b(?!\s+(?:an?|per|every|daily|nightly|weekly|monthly|in|at)\b)/i;
/** An end told by another date: "stopped after the first dose", "stopped the same day". */
const BY_ANOTHER = /\b(?:after|same|next|that|first|immediately|at\s+once|right\s+away|soon)\b/i;
const DIED = /\b(?:died|death|expired|passed\s+away)\b/i;
const COURSE = /\b(?:for|x)\s*\d+\s*(?:days?|d|weeks?|wks?)\b/i;
/** Words for a day that no fixed rule can read ("Diwali", "a few days back"). */
const DAY_HINT =
  /\b(?:ago|back|since|last|previous|past|earlier|weeks?|months?|years?|(?:sun|mon|tues|wednes|thurs|fri|satur)day|jan\w*|feb\w*|mar(?:ch)?|apr\w*|june?|july?|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|\d{1,2}(?:st|nd|rd|th)|diwali|holi|eid|christmas|onam|pongal|new\s+year)\b|\b(?:before|after)\s+(?!food|meals?|breakfast|lunch|dinner|milk|eating)|\b(?:start\w*|began|notic\w*|appear\w*)\s+(?:on|in|during)\s+[a-z]/i;

interface SaidDate {
  date: string;
  approximate: boolean;
  part: Part;
  /** The words that give it, inside the part. */
  words: string;
}
function dateOf(words: string, anchors?: DateAnchors): { date: string; approximate: boolean } | null {
  // "May" and "sat" alone are rarely dates.
  if (/^(?:\d+|may|march|sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)$/i.test(words)) return null;
  const written = /[/.]|[a-z]{3}/i.test(words) ? (parseIndianDate(words) ?? monthYearOnly(words)) : null;
  if (written) return { date: written, approximate: false };
  const counted = anchors ? resolveRelativeDate(words, anchors) : null;
  return counted && { date: counted.date, approximate: counted.approximate };
}
/** Every date the message gives, with the part that gives it. */
function datesSaid(message: string, anchors?: DateAnchors): SaidDate[] {
  return partsOf(message, DATE_PARTS).flatMap((part): SaidDate[] => {
    const full = datesWritten(part.text);
    if (full.length) return full.map((date) => ({ date, approximate: false, part, words: part.text.trim() }));
    const words = part.text.trim().split(/\s+/);
    const runs = (size: number) =>
      Array.from({ length: words.length - size + 1 }, (_, at) => words.slice(at, at + size).join(" "));
    for (let size = Math.min(words.length, 12); size > 0; size--)
      for (const run of runs(size)) {
        const found = dateOf(run, anchors);
        if (!found) continue;
        // The fewest words that give the same date: the others may say something else.
        for (let fewer = 1; fewer < size; fewer++) {
          const inner = runs(fewer).find((r) => run.includes(r) && dateOf(r, anchors)?.date === found.date);
          if (inner) return [{ ...found, part, words: inner }];
        }
        return [{ ...found, part, words: run }];
      }
    return [];
  });
}

const ENDS: Record<string, string> = { reactionStopDate: "reactionOngoing", stopDate: "ongoing" };
/** The dates held to the reporter's words here. A date of birth, a test and a pack have their own readers. */
export const HELD_DATES = new Set(["startDate", "stopDate", "reactionStartDate", "reactionStopDate", "deathDate"]);

/** The reading of one date, held to the dates in the message: changed, turned into "still going on", or left out. */
function heldDate(u: ReadValue, message: string, said: SaidDate[], asked: string[]): ReadValue | null {
  const ongoing = ENDS[u.field];
  const isAsked = asked.length === 1 && asked[0] === u.field;
  const place = placeOf(u.sourceText, message);
  const quoted = place ? said.filter((d) => overlaps(d.part, place)) : [];
  const near = quoted.length ? quoted : said;
  const ended = ({ text, gap }: Part) => {
    let words = text.replace(NOT_ENDED, " ");
    // "Amoxicillin stopped on 12/12" is not the end of the reaction.
    if (u.field === "reactionStopDate" && medicinesNamed(text).length) words = words.replace(MEDICINE_ENDED, " ");
    return ENDED.test(words.trim()) || /[–—-]/.test(gap);
  };
  const fits = ({ part }: SaidDate) =>
    u.field === "deathDate"
      ? DIED.test(message)
      : ongoing
        ? ended(part) || (u.field === "stopDate" && ONE_DOSE.test(message))
        : BEGAN.test(part.text) || !ended(part);
  const fitting = near.filter(fits);
  const taken = fitting.find((d) => d.date === u.value) ?? (fitting.length === 1 ? fitting[0] : null);
  const rest = said.reduce((text, d) => text.replace(d.words, " "), message);
  if (taken && (taken.date === u.value || quoted.length || !DAY_HINT.test(rest)))
    return { ...u, value: taken.date, sourceText: taken.words, approximate: u.approximate || taken.approximate };
  if (ongoing) {
    const parts = partsOf(message).filter((part) => !place || overlaps(part, place));
    const going = parts.find(
      (part) =>
        !ended({ ...part, gap: "" }) &&
        (STILL.test(part.text) || part.text.match(NOT_ENDED) || (isAsked && PARTLY.test(part.text))),
    );
    if (going) return { ...u, field: ongoing, value: "true", sourceText: going.text.trim(), approximate: false };
    const ends = partsOf(message, DATE_PARTS).filter(ended);
    if (!isAsked && !COURSE.test(message) && !ends.length) return null;
    if (ends.some((end) => BY_ANOTHER.test(end.text) && !said.some((d) => d.part.start === end.start)))
      return { ...u, uncertain: true };
  }
  // A date of something else: only an answer to the question about this one date can still mean it.
  if (near.some((d) => d.date === u.value)) return isAsked && near.length === 1 ? u : null;
  return DAY_HINT.test(rest) || (ongoing && COURSE.test(message)) ? u : null;
}

// ---------------------------------------------------------------------------

/** The AI's reading of one message, held to its words. `asked`: the fields the question on the screen asked for. */
export function heldToWords<T extends ReadValue>(
  message: string,
  updates: T[],
  { anchors, asked = [] }: { anchors?: DateAnchors; asked?: string[] } = {},
): T[] {
  // One space for many: long runs of them are slow to search.
  message = message.replace(/[^\S\n]{2,}/g, " ");
  updates = updates.map((u) => ({ ...u, sourceText: u.sourceText.replace(/[^\S\n]{2,}/g, " ") }));
  const said = updates.some((u) => HELD_DATES.has(u.field)) ? datesSaid(message, anchors) : [];
  const held = (treatmentAndHistory(message, updates, asked) as T[]).flatMap((u): T[] => {
    if (HELD_DATES.has(u.field)) {
      const date = heldDate(u, message, said, asked);
      return date ? [date as T] : [];
    }
    if (u.entity === "case" && u.field === "reactionTerms") return [{ ...u, value: reactionOnly(u.value, anchors) }];
    if (u.entity !== "medicine" || !DETAILS.has(u.field)) return [u];
    const value = detailOnly(u, message);
    return value === null ? [] : [{ ...u, value }];
  });
  // "Still going on" once, also when the AI said so itself.
  return held.filter(
    (u, at) =>
      !Object.values(ENDS).includes(u.field) ||
      held.findIndex((o) => o.entity === u.entity && o.entityName === u.entityName && o.field === u.field) === at,
  );
}
