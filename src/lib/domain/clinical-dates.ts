// Dates as hospital staff in India write them: day first ("14/10/26", "14 Oct 2026"), in words ("yesterday",
// "3 days ago", "on the 3rd day of amoxicillin") and as stamped on a pack ("DEC 28"). Read by fixed rules, never by
// the AI: text that is not clearly one date gives null.
import { sameMedicine, slipDistance } from "./medicines";
import { isValidPartialDate } from "./partial-date";

const MONTHS = "january february march april may june july august september october november december".split(" ");
const pad = (n: number) => String(n).padStart(2, "0");

/** 1 to 12 for "Oct", "October" or a typing slip such as "Ocotber"; 0 for any other word. */
function monthOf(word: string): number {
  const w = word.toLowerCase();
  if (w === "sept") return 9;
  const exact = MONTHS.findIndex((m) => w === m || w === m.slice(0, 3)) + 1;
  if (exact || w.length < 5) return exact;
  return MONTHS.findIndex((m) => w[0] === m[0] && slipDistance(w, m) <= (m.length > 6 ? 1.5 : 1)) + 1;
}

/** "28" is 2028 (an expiry date) and "98" is 1998: never more than six years ahead. */
function fullYear(y: string, today: Date): number {
  if (y.length === 4) return Number(y);
  const year = 2000 + Number(y);
  return year > today.getFullYear() + 6 ? year - 100 : year;
}

/** Small letters, single spaces, no commas or "14th", and no spaces round the separators of a numeric date. */
const tidy = (text: string) =>
  text
    .toLowerCase()
    .replace(/[‘’`]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/,/g, " ")
    .replace(/(\d)(?:st|nd|rd|th)\b/g, "$1")
    .replace(/(\d)\s*([/.-])\s*(?=\d)/g, "$1$2")
    .replace(/(\d)\s+of\s+(?=[a-z])/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.$/, "");

/** The most recent such day that is not in the future: "28 Dec" said on 19 December is last year's. */
export function latestDay(day: number, month: number, today: string): string | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year, year - 1]) {
    const iso = `${y}-${pad(month)}-${pad(day)}`;
    if (iso <= today && isValidPartialDate(iso)) return iso;
  }
  return null;
}

/**
 * "Oct 26": the 26th of October, or October 2026. Where both fall in the same month, only the month is kept, which is
 * right either way. Where they differ it is the day, marked for a look if the year is one the event could also be in.
 */
function monthAndNumber(month: number, n: number, today: string): { date: string; uncertain?: true } | null {
  const day = latestDay(n, month, today);
  if (!day) return null;
  const asYear = `${2000 + n}-${pad(month)}`;
  if (day.startsWith(asYear)) return { date: asYear };
  const thisYear = Number(today.slice(2, 4));
  return n >= thisYear - 2 && asYear <= today ? { date: day, uncertain: true } : { date: day };
}

/**
 * A date written the Indian way, as an ISO partial date ("2026-10-14", "2026-10" or "2026"), or null when the text is
 * not just a date. Numeric dates are day first: 10/11/26 is 10 November 2026. "Dec 28" gives null: in an answer it is
 * a day (see resolveRelativeDate), on a pack a year (see parsePackDate).
 */
export function parseIndianDate(text: string, today = new Date()): string | null {
  const v = tidy(text).replace(/^(?:(?:on|in|from|since|by) )?(?:the )?/, "");
  const iso = (year: number, month?: number, day?: number) => {
    const date = [String(year), ...(month === undefined ? [] : [pad(month)]), ...(day === undefined ? [] : [pad(day)])];
    return isValidPartialDate(date.join("-")) ? date.join("-") : null;
  };
  const number = (s: string | undefined) => (s === undefined ? undefined : Number(s));
  let m: RegExpMatchArray | null;
  if ((m = v.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/)))
    return iso(Number(m[1]), number(m[2]), number(m[3]));
  if ((m = v.match(/^(\d{1,2})[\s/.-](\d{1,2})[\s/.-](\d{4}|\d{2})$/)))
    return iso(fullYear(m[3], today), Number(m[2]), Number(m[1]));
  if ((m = v.match(/^(\d{1,2})[\s/.-](\d{4})$/))) return iso(Number(m[2]), Number(m[1]));
  // "10/26": there is no 26th month, so it is October 2026.
  if ((m = v.match(/^(\d{1,2})[/.-](\d{2})$/)) && Number(m[2]) > 12) return iso(fullYear(m[2], today), Number(m[1]));
  if ((m = v.match(/^(\d{1,2})[\s/.'-]*([a-z]{3,9})[\s/.'-]*(\d{4}|\d{2})$/)) && monthOf(m[2]))
    return iso(fullYear(m[3], today), monthOf(m[2]), Number(m[1]));
  if ((m = v.match(/^([a-z]{3,9})[\s.-]*(\d{1,2})[\s-]+(\d{4})$/)) && monthOf(m[1]))
    return iso(Number(m[3]), monthOf(m[1]), Number(m[2]));
  if ((m = v.match(/^([a-z]{3,9})[\s/.-]*('?) ?(\d{4}|\d{2})$/)) && monthOf(m[1])) {
    const month = monthOf(m[1]);
    if (m[2] || m[3].length === 4 || Number(m[3]) > 31) return iso(fullYear(m[3], today), month);
    const read = monthAndNumber(month, Number(m[3]), today.toISOString().slice(0, 10));
    return read?.date.length === 7 ? read.date : null;
  }
  return null;
}

const PACK_LABEL =
  /^(?:exp(?:iry|ires?)?|use (?:before|by)|best before|e\.?d|mfg|mfd|manufactur\w*|pkd)\b[\s.:]*(?:(?:date|dt|on)\b)?[\s.:-]*/;

/**
 * The manufacturing or expiry date stamped on a pack. A number after the month is always the year here: "DEC 28" is
 * December 2028. Null when it is not one date, or not one a pack in use today could carry.
 */
export function parsePackDate(text: string, today = new Date()): string | null {
  const v = tidy(text)
    .replace(PACK_LABEL, "")
    // A zero stamped or read for the letter O.
    .replace(/\b0ct/, "oct")
    .replace(/\bn0v/, "nov");
  const named = v.match(/^([a-z]{3,9})[\s/.'-]*(\d{4}|\d{2})$/);
  const numeric = v.match(/^(\d{1,2})[/.-](\d{2})$/);
  const year = (y: string) => (y.length === 4 ? y : `20${y}`);
  const iso = named
    ? `${year(named[2])}-${pad(monthOf(named[1]))}`
    : numeric
      ? `${year(numeric[2])}-${pad(Number(numeric[1]))}`
      : parseIndianDate(v, today);
  if (!iso || !isValidPartialDate(iso)) return null;
  const ahead = Number(iso.slice(0, 4)) - today.getFullYear();
  return ahead >= -15 && ahead <= 10 ? iso : null;
}

/**
 * The month ("2026-10") when a quote dates something by month and year only ("in October 2026", "from Sept 2026",
 * "since 09/2026"), or null when it also gives a day or no such date.
 */
export function monthYearOnly(quote: string): string | null {
  const named = quote.match(/\b([a-z]{3,9})\.?,?[\s-]+(\d{4})\b/i);
  if (named && monthOf(named[1]) && !/\d{1,2}(?:st|nd|rd|th)?[\s-]+(?:of\s+)?$/i.test(quote.slice(0, named.index)))
    return `${named[2]}-${pad(monthOf(named[1]))}`;
  const numeric = quote.match(/(?<![\d/.-])(\d{1,2})[/.-](\d{4})\b/);
  if (numeric && Number(numeric[1]) >= 1 && Number(numeric[1]) <= 12) return `${numeric[2]}-${pad(Number(numeric[1]))}`;
  return null;
}

// ---------------------------------------------------------------------------
// Dates written relative to today or to another event: "yesterday", "3 days ago", "since 2 days", "last Monday",
// "2 days after the prescription", "on day 3 of amoxicillin". The arithmetic is done here, never by the AI. Anything
// ambiguous (two different prescription dates, "a few days") gives null and is left to the AI reading, which is then
// marked for a look.

/** Dates the words can be counted from. All are ISO YYYY-MM-DD. */
export interface DateAnchors {
  /** The day the words were written (India time). */
  today: string;
  /** The time they were written (India time, "15:30"): ten hours ago is today or yesterday depending on it. */
  now?: string;
  /** Dates written on the uploaded prescriptions or notes. */
  prescriptions?: string[];
  /** Start dates of medicines already in the report. */
  medicineStarts?: { name: string; date: string }[];
  /** The reaction's start date, if known. */
  reactionStart?: string;
}
export interface ResolvedDate {
  date: string;
  approximate: boolean;
  /** What it was counted from, for the note shown to the reporter. */
  basis: string;
  /** The words also have another likely meaning ("Oct 25"), so the date needs a look. */
  uncertain?: true;
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  couple: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
};
const ORDINALS = "first second third fourth fifth sixth seventh eighth ninth tenth".split(" ");
const NUMBER = `(?:\\d{1,3}(?:\\.\\d)?|half(?: an?)?|couple of|few|several|some|${Object.keys(NUMBER_WORDS).join("|")})`;
const UNIT = "(minutes?|mins?|hours?|hrs?|h|days?|d|weeks?|wks?|fortnights?|months?|mths?|mons?|years?|yrs?)(?![a-z])";
/** "3 days", "2-3 days", "two or three weeks": the lower end of a range, the count, the unit. */
const COUNT = `(?<![\\d.])(?:\\b(${NUMBER}) ?(?:-|to|or) ?)?\\b(${NUMBER}) ?${UNIT}`;

const isFullDate = (d: string | undefined): d is string => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d));
const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);
function shift(iso: string, days: number) {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
}
function shiftMonths(iso: string, months: number) {
  const d = toDate(iso);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  return toIso(d).slice(0, 7);
}

type Counted = { date: string; approximate: boolean };
/**
 * So many hours, days, weeks, months or years before (-1) or after (1) a day, or null when the count is not clear
 * ("a few days") or the day depends on the time ("10 hours ago").
 */
function counted(from: string, word: string, unit: string, sign: 1 | -1, now?: string): Counted | null {
  const short = /^(?:mi|h)/.test(unit);
  const vague = /^(?:few|several|some)$/.test(word);
  if (vague && !short) return null;
  const n = vague ? 3 : /^half/.test(word) ? 0.5 : /^\d/.test(word) ? Number(word) : NUMBER_WORDS[word.split(" ")[0]];
  if (short) {
    const hours = /^mi/.test(unit) ? n / 60 : n;
    if (hours >= 24) return { date: shift(from, sign * Math.round(hours / 24)), approximate: hours % 24 !== 0 };
    // After an event whose time is not known, a few hours later is the same day; many hours later may not be.
    if (sign > 0) return { date: from, approximate: hours >= 6 };
    if (now) {
      const [h, m] = now.split(":").map(Number);
      return { date: h + m / 60 < hours ? shift(from, -1) : from, approximate: false };
    }
    return hours <= 6 ? { date: from, approximate: false } : null;
  }
  if (/^(?:mo|mt)/.test(unit))
    return Number.isInteger(n)
      ? { date: shiftMonths(from, sign * n), approximate: true }
      : { date: shift(from, sign * Math.round(n * 30.4)).slice(0, 7), approximate: true };
  if (/^y/.test(unit))
    return Number.isInteger(n)
      ? { date: String(Number(from.slice(0, 4)) + sign * n), approximate: true }
      : { date: shiftMonths(from, sign * Math.round(n * 12)), approximate: true };
  if (n < 1) return null;
  const days = n * (/^w/.test(unit) ? 7 : /^f/.test(unit) ? 14 : 1);
  return { date: shift(from, sign * Math.round(days)), approximate: !/^d/.test(unit) || !Number.isInteger(days) };
}

/** The anchor a phrase refers to ("the prescription", "starting amoxicillin", "the rash"), or null if unclear. */
function anchorFor(phrase: string, anchors: DateAnchors): { date: string; basis: string } | null {
  const p = phrase.toLowerCase();
  const written = p.match(/\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)? [a-z]{3,9} \d{4}/)?.[0];
  const date = written ? parseIndianDate(written, toDate(anchors.today)) : null;
  if (written && isFullDate(date ?? undefined)) return { date: date!, basis: written };
  if (/prescri|\brx\b|visit|consult|opd|the doctor/.test(p)) {
    const dates = [...new Set((anchors.prescriptions ?? []).filter(isFullDate))];
    return dates.length === 1 ? { date: dates[0], basis: "the prescription date" } : null;
  }
  // Counted from when something ended, or from a later dose: only the start dates are known.
  if (/\b(?:stop|finish|complet|discontinu|withdr|end|last|final|subsid|resol|disappear|clear|went|recover)/.test(p))
    return null;
  if (/\b(?:second|third|fourth|fifth|2nd|3rd|[4-9]th|next|repeat)\b/.test(p)) return null;
  if (/rash|reaction|symptom|onset|itch|swelling|it (?:started|began|appeared)/.test(p))
    return isFullDate(anchors.reactionStart) ? { date: anchors.reactionStart, basis: "the reaction start date" } : null;
  const starts = (anchors.medicineStarts ?? []).filter((m) => isFullDate(m.date));
  const said = p.split(/[^a-z]+/).filter((w) => w.length >= 5);
  const named = starts.filter(
    (m) =>
      m.name
        .toLowerCase()
        .split(/[^a-z]+/)
        .some((w) => w.length >= 4 && p.includes(w)) || said.some((w) => sameMedicine(w, m.name)),
  );
  if (named.length === 1) return { date: named[0].date, basis: `the start of ${named[0].name}` };
  if (
    /start|first dose|began|taking|treatment|therapy|course|medicine|drug|tablet|injection|capsule|syrup|dose/.test(p)
  ) {
    const dates = [...new Set(starts.map((m) => m.date))];
    if (dates.length === 1) return { date: dates[0], basis: `the start of ${starts[0].name}` };
  }
  return null;
}

// Day words as they are typed on a phone: "2 dys bck", "day b4 yest", "since mrng", "x 3 days".
const TYPED_SHORT: [RegExp, string][] = [
  [/\b(?:yest\w*day|yday|yest|yst(?:r?dy|day|rday)?|yesterdy)\b/gi, "yesterday"],
  [/\b(?:tdy|tday|2day(?!\s*(?:ago|earlier|ba?ck|bk|before|b4)\b))\b/gi, "today"],
  [/\b(?:mrn?g|mrning|morng)\b/gi, "morning"],
  [/\b(?:evn?g|eveng)\b/gi, "evening"],
  [/\b(?:nyt|nite)\b/gi, "night"],
  [/(?<![a-z])dys\b/gi, "days"],
  [/\b(?:bck|bk)\b/gi, "back"],
  [/\bb4\b/gi, "before"],
  [/\b(?:snce|sinc|snc)\b/gi, "since"],
  [/(?<![\w.])[x×]\s*(?=\d{1,3}\s*(?:h|d|hrs?|hours?|days?|wks?|weeks?|mths?|months?)\b)/gi, "for "],
];
/** The day words of a text spelt out; everything else stays as it is. */
export const plainDateWords = (text: string) =>
  TYPED_SHORT.reduce((words, [short, full]) => words.replace(short, full), text);

const PART_OF_DAY = "(?:morning|afternoon|evening|night|midnight|noon)";
const AT = "(?:\\b(?:at|by)\\s+)?(?:\\b(?:around|about|approx\\w*)\\s+)?";
/** The words that give the day. The time of day ("at around 5 pm", "in the evening") says nothing about the date. */
function dayWords(text: string): { words: string; timeDropped: boolean } {
  const plain = plainDateWords(text.toLowerCase())
    .replace(/[‘’`]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\blast (?:night|evening)\b/g, "yesterday")
    .replace(new RegExp(`\\byesterday ${PART_OF_DAY}\\b`, "g"), "yesterday")
    .replace(new RegExp(`\\b(?:today|this) ${PART_OF_DAY}\\b`, "g"), "today")
    .replace(/\btonight\b|\b(?:since|from) (?:the )?morning\b/g, "today")
    .replace(new RegExp(`\\b(${ORDINALS.join("|")})(?= day\\b)`, "g"), (w) => `${ORDINALS.indexOf(w) + 1}th`);
  const dayOnly = plain
    .replace(new RegExp(`${AT}\\b\\d{1,2}(?:[:.]\\d{2})?\\s*(?:[ap]\\.?\\s?m\\b\\.?|o'?clock\\b)`, "g"), " ")
    .replace(new RegExp(`${AT}\\b(?:\\d{1,2}:\\d{2}(?:\\s*(?:hrs?|hours?)\\b)?|\\d{4}\\s*hrs?\\b)`, "g"), " ")
    .replace(new RegExp(`\\b(?:in the |early |late )?${PART_OF_DAY}\\b`, "g"), " ");
  const words = dayOnly
    .replace(/[,;!?()"]/g, " ")
    .replace(/\.(?!\d)|(?<!\d)\./g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { words: ` ${words} `, timeDropped: dayOnly !== plain };
}

const APPROXIMATE = /~|\b(?:about|around|approx\w*|roughly|nearly|almost)\b/g;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const WEEKDAY = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const SHORT_WEEKDAY = "(sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)";
const WHICH = "(last|on|this past|past|since|from|this)";
const PART_OF_MONTH =
  "early|mid|middle|late|start|beginning|end|(?:first|second|third|fourth|last|1st|2nd|3rd|4th) (?:week|half)";

/**
 * A date written in words, resolved against today and the known dates, or null when it is not a relative date
 * or the reference is unclear. Partial results (a month, a year) are returned as YYYY-MM or YYYY.
 */
export function resolveRelativeDate(text: string, anchors: DateAnchors): ResolvedDate | null {
  if (!isFullDate(anchors.today)) return null;
  const today = anchors.today;
  const { words, timeDropped } = dayWords(text);
  const v = words.replace(APPROXIMATE, " ").replace(/\s+/g, " ");
  const approx = v !== words;
  const result = (c: Counted | null, basis: string, vague = false): ResolvedDate | null =>
    c && { date: c.date, approximate: c.approximate || approx || vague, basis };
  const on = (date: string, basis = "today", vague = false) =>
    ({ date, approximate: approx || vague, basis }) satisfies ResolvedDate;
  const match = (...patterns: string[]) => {
    for (const p of patterns) {
      const m = v.match(new RegExp(p));
      if (m) return m;
    }
    return null;
  };
  let m: RegExpMatchArray | null;

  // Counted from another event: "within an hour of the first dose", "after 3 days of amoxicillin", "2 days after the
  // prescription", "a week before the rash".
  if ((m = match(`\\bwithin (?:the )?${COUNT} (?:of|after|from) (.+)$`))) {
    const anchor = anchorFor(m[4], anchors);
    return anchor && result(counted(anchor.date, m[2], m[3], 1), anchor.basis, !/^(?:mi|h)/.test(m[3]));
  }
  if ((m = match(`\\bafter ${COUNT} (?:of|on|from) (.+)$`))) {
    const anchor = anchorFor(m[4], anchors);
    return anchor && result(counted(anchor.date, m[2], m[3], 1), anchor.basis, Boolean(m[1]));
  }
  if ((m = match(`${COUNT} (after|from|post|following|later than|since|before|prior to) (.+)$`))) {
    const anchor = anchorFor(m[5], anchors);
    const sign = /before|prior/.test(m[4]) ? -1 : 1;
    if (anchor) return result(counted(anchor.date, m[2], m[3], sign), anchor.basis, Boolean(m[1]));
    if (!/\b(?:ago|back)\b/.test(v)) return null;
  }
  // "On day 3 of amoxicillin", "the 3rd day of amoxicillin": day 1 is the start day.
  if (
    (m = match("\\bday (\\d{1,3}) (?:of|after starting|on) (.+)$", "\\b(\\d{1,3})(?:st|nd|rd|th) day (?:of|on) (.+)$"))
  ) {
    const anchor = anchorFor(m[2], anchors);
    return anchor && on(shift(anchor.date, Number(m[1]) - 1), anchor.basis);
  }
  if ((m = match("\\b(?:immediately|soon|just|right|shortly|minutes) after (.+)$"))) {
    const anchor = anchorFor(m[1], anchors);
    return anchor && on(anchor.date, anchor.basis);
  }
  // "The same day as the prescription", "the next day after starting it".
  if ((m = match("\\b(same day|next day|following day|day after|day before)\\b(?: (?:as|after|of|the))* ?(.*)$"))) {
    const anchor = m[2].trim() ? anchorFor(m[2], anchors) : null;
    if (anchor) return on(shift(anchor.date, m[1] === "same day" ? 0 : m[1] === "day before" ? -1 : 1), anchor.basis);
    if (m[1] !== "day before" && m[1] !== "day after") return null;
  }

  // A day and month with no year ("on 14/10", "12 Nov", "Nov 12"): the last such day.
  const bare = tidy(v)
    .replace(/^(?:on|from|since|by) /, "")
    .replace(/^the /, "");
  if ((m = bare.match(/^(\d{1,2})[/.-](\d{1,2})$/)) || (m = bare.match(/^(\d{1,2})[\s.-]*([a-z]{3,9})$/))) {
    const month = /^\d/.test(m[2]) ? Number(m[2]) : monthOf(m[2]);
    const day = month ? latestDay(Number(m[1]), month, today) : null;
    if (day) return on(day, "this year");
  }
  if ((m = bare.match(/^([a-z]{3,9})[\s.-]*(\d{1,2})$/)) && monthOf(m[1])) {
    const read = monthAndNumber(monthOf(m[1]), Number(m[2]), today);
    return read && { ...on(read.date, "this year"), ...(read.uncertain ? { uncertain: true } : {}) };
  }
  // "Around 14/10/2026", "14/10/2026 at 5 pm". A date with nothing else is left to parseIndianDate.
  const exact = parseIndianDate(bare, toDate(today));
  if (exact) return approx || timeDropped ? on(exact, "the date written") : null;

  // Counted back from today. This comes before "today": "came today with rash since 3 days" is about 3 days ago.
  if (
    (m = match(
      `${COUNT} (?:ago|back|before now)\\b`,
      `\\bsince (?:the )?(?:last |past )?${COUNT}`,
      `\\b(?:for|from|over|during) (?:the )?(?:last|past) ${COUNT}`,
      `^ (?:the )?(?:last|past|from) ${COUNT} $`,
    ))
  )
    return result(counted(today, m[2], m[3], -1, anchors.now), "today", Boolean(m[1]));

  const weekday = (name: string) => WEEKDAYS.indexOf(name.slice(0, 3));
  const dow = toDate(today).getUTCDay();
  if (match(`\\b(?:next|coming) ${WEEKDAY}\\b`)) return null;
  if ((m = match(`\\blast week (?:on )?${WEEKDAY}\\b`, `\\b${WEEKDAY} (?:of )?last week\\b`)))
    return on(shift(today, ((weekday(m[1]) + 6) % 7) - ((dow + 6) % 7) - 7));
  if (
    (m = match(
      `\\b${WHICH} ${WEEKDAY}\\b`,
      `\\b${WHICH} ${SHORT_WEEKDAY} $`,
      `^( )${WEEKDAY} $`,
      `^( )${SHORT_WEEKDAY} $`,
    ))
  ) {
    // "Last mon" may be last month.
    if (m[2] === "mon" && /last|past|this/.test(m[1])) return null;
    const back = (dow - weekday(m[2]) + 7) % 7;
    // Said on the same weekday: "last Saturday" is a week ago, but "Saturday" alone could be today.
    if (!back && !/last|on|past/.test(m[1])) return null;
    return on(shift(today, -(back || 7)));
  }

  if (/\bday before yesterday\b/.test(v)) return on(shift(today, -2));
  if (/\byesterday\b/.test(v)) return on(shift(today, -1));
  if (/\btoday\b|\bjust now\b|^ (?:right )?now $/.test(v)) return on(today);
  // "October", "first week of October": only the month is known.
  m = match(
    `^ (?:(?:in|since|from|during|by) )?(?:the )?(?:(${PART_OF_MONTH})[ -](?:of |in )?)?([a-z]{3,9})(?: (\\d{4}))? $`,
  );
  const month = m ? pad(monthOf(m[2])) : "00";
  if (m && month !== "00") {
    const year = m[3] ?? String(Number(today.slice(0, 4)) - (month > today.slice(5, 7) ? 1 : 0));
    return on(`${year}-${month}`, "today", Boolean(m[1]));
  }
  if (/\blast week\b/.test(v)) return on(shift(today, -7), "today", true);
  if (/\blast month\b/.test(v)) return on(shiftMonths(today, -1));
  if (/\bthis month\b/.test(v)) return on(today.slice(0, 7));
  if (/\blast year\b/.test(v)) return on(String(Number(today.slice(0, 4)) - 1));
  return null;
}
