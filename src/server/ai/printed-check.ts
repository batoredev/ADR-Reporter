/**
 * The independent check of a photo reading. The vision model reads a photo twice but makes the same slip both times
 * (batch "NND0361A" read as "HND0361A" in four readings out of four), so a text-recognition engine in the helper
 * (ml/detector/serve.py, /read-text) reads the photo too, and this code compares the two. It never decides alone: a
 * value both read is certain, a value they read one character apart is asked about, and a labelled value only the
 * engine read is filled in and flagged. The engine cannot read handwriting, so a value it lacks proves nothing.
 */
import { plainAmounts } from "@/lib/domain/medicines";

export interface TextLine {
  text: string;
  score: number;
}
/** The text of the whole photo, then of its batch/date block close up, each way up. */
export type TextViews = TextLine[][];

export const codeOf = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const textOf = (views: TextViews) => views.map((v) => v.map((l) => l.text).join("\n")).join("\n");

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
// "B.No.", "BATCH NO.", "Lot:", and the slips the engine makes on dotted print ("B.MO.", "BATCHNo.").
const BATCH_LABEL = /(?:\bBATCH|\bLOT|\bB)\s*[.,]?\s*(?:[NM][O0]\s*[.,:]*)?\s*[:.]*\s*/i;
// What follows a batch on the same line.
const AFTER_BATCH = /\s*(?:(?<![A-Z])(?:M\W?R\W?P|MF[GD]|EXP|Rs)|\bPER\b|\bINCL|\bDATE\b|₹).*$/i;

/** Whether two codes differ by one character read differently, added or lost. */
export function oneSlip(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return Math.max(a.length, b.length) - start - end === 1;
}

/** A line's words, and up to three neighbours joined ("CPZD 3001E"), without the batch label and what follows it. */
function codesIn(line: string): { written: string; next: string; first: boolean; last: boolean }[] {
  const words = line.replace(BATCH_LABEL, " ").replace(AFTER_BATCH, "").trim().split(/\s+/).filter(Boolean);
  return words.flatMap((_, i) =>
    [1, 2, 3]
      .filter((n) => i + n <= words.length)
      .map((n) => ({
        written: words.slice(i, i + n).join(" "),
        next: words[i + n] ?? "",
        first: i === 0,
        last: i + n === words.length,
      })),
  );
}

export type Check =
  { found: "SAME" } | { found: "OTHER"; value: string; score: number; line: string } | { found: "ABSENT" };

/** Below this the engine itself is unsure of a line, so the line is no reason to doubt the model. */
const CLEAR = 0.9;
/** A batch as printed: without closing punctuation, and without the next label's first letter stuck to its end. */
const tidyCode = (text: string) =>
  text
    .trim()
    .replace(/[.,:;]+$/, "")
    .replace(/(\d)[MN]$/, "$1");

/** Compares a batch number with the printed text: the same, one character apart, or not there. */
export function checkBatch(batch: string, views: TextViews): Check {
  const code = codeOf(batch);
  if (code.length < 4 || !/\d/.test(code)) return { found: "ABSENT" };
  const others = new Map<string, { value: string; score: number; line: string; seen: number }>();
  const other = (value: string, line: TextLine) => {
    if (line.score < CLEAR) return;
    const known = others.get(codeOf(value));
    const best = known && known.score >= line.score ? known : { value, score: line.score, line: line.text };
    others.set(codeOf(value), { ...best, seen: (known?.seen ?? 0) + 1 });
  };
  let same = false;
  let longer = false;
  for (const line of views.flat()) {
    for (const part of codesIn(line.text)) {
      const read = codeOf(part.written);
      // "ACZ-22201 MFG." printed close together: the next label's first letter sticks to the batch.
      if (read === code || (read.slice(0, -1) === code && /\d[MN]$/.test(read))) {
        // "BT-197 J" read as "BT-197": the end of the batch was left out.
        if (/^[A-Z]$/.test(part.next) && line.score >= CLEAR) {
          longer = true;
          other(`${part.written} ${part.next}`, line);
        } else same = true;
      } else if (read.length >= 5 && /\d/.test(read) && oneSlip(read, code)) {
        // A block cut off at its edge loses a first or last character; that is not another reading.
        const cut = (part.first && code.endsWith(read)) || (part.last && code.startsWith(read));
        if (!cut) other(tidyCode(part.written), line);
      }
    }
    // Print with no space between a value and the next label.
    if (new RegExp(`(?:^|BATCH|LOT|N[O0]|MO)${code}(?:MRP|MF|EXP|RS|PER)`).test(codeOf(line.text))) same = true;
  }
  // The engine reads the photo up to three times; one slip of its own does not outweigh one exact match.
  if (same && !longer) return { found: "SAME" };
  const best = [...others.values()].sort((a, b) => b.seen - a.seen || b.score - a.score)[0];
  return best ? { found: "OTHER", value: best.value, score: best.score, line: best.line } : { found: "ABSENT" };
}

/** The batch printed after its label, on the same line or the next ("Batch No.:" / "NND0361A"). */
export function labelledBatch(views: TextViews): { value: string; line: string } | null {
  for (const view of views)
    for (const [i, line] of view.entries()) {
      if (line.score < CLEAR) continue;
      const label = /(?:\bBATCH\s*\.?\s*N[O0]|\bLOT\s*\.?\s*N[O0]|\bB\s*\.\s*N[O0])\s*[.:]*\s*/i.exec(line.text);
      if (!label) continue;
      const rest = line.text.slice(label.index + label[0].length);
      const next = view[i + 1];
      const after = rest.trim() ? rest : next && next.score >= CLEAR ? next.text : "";
      const value = tidyCode(after.replace(AFTER_BATCH, ""));
      const code = codeOf(value);
      if (
        code.length >= 4 &&
        code.length <= 14 &&
        (code.match(/\d/g)?.length ?? 0) >= 3 &&
        value.split(/\s+/).length <= 2 &&
        !/^\d+[./-]\d+$/.test(value)
      )
        return { value, line: rest.trim() ? line.text : `${line.text} ${after}` };
    }
  return null;
}

/** Month-and-year dates in a line, as "2027-10", with what is printed before each. */
export function monthsIn(line: string): { iso: string; before: string; written: string }[] {
  const found: { iso: string; before: string; written: string }[] = [];
  const pattern = new RegExp(
    `(${MONTHS.join("|")})[A-Z]{0,6}[\\s.,/'-]*(20\\d{2}|\\d{2})(?!\\d)|(?<!\\d)(0?[1-9]|1[0-2])\\s*[/.-]\\s*(20\\d{2}|\\d{2})(?![\\d/.-]\\d|\\d)`,
    "gi",
  );
  for (const m of line.matchAll(pattern)) {
    const month = m[1] ? MONTHS.indexOf(m[1].toUpperCase()) + 1 : Number(m[3]);
    const year = Number(m[2] ?? m[4]);
    const full = year < 100 ? 2000 + year : year;
    if (full < 2010 || full > 2045) continue;
    found.push({ iso: `${full}-${String(month).padStart(2, "0")}`, before: line.slice(0, m.index), written: m[0] });
  }
  return found;
}
const EXPIRY_WORD = /(?:(?<![A-Z])EXP|USE\s*BEFORE|BEST\s*BEFORE)[A-Z.\s:]*$/i;
const monthsBetween = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));

/**
 * The expiry printed after its own label on the same line. The engine misreads years on worn print ("2020" for 2025),
 * so the date counts only when the manufacturing date was read too and is up to five years earlier, the longest shelf
 * life a medicine is given. Null when two such dates differ.
 */
export function labelledExpiry(views: TextViews): { value: string; line: string } | null {
  const dates = views
    .flat()
    .filter((l) => l.score >= CLEAR)
    .flatMap((l) => monthsIn(l.text).map((d) => ({ ...d, line: l.text })));
  const expiries = dates.filter(
    (e) =>
      EXPIRY_WORD.test(e.before) &&
      dates.some(
        (d) => !EXPIRY_WORD.test(d.before) && monthsBetween(d.iso, e.iso) >= 5 && monthsBetween(d.iso, e.iso) <= 61,
      ),
  );
  return new Set(expiries.map((e) => e.iso)).size === 1 ? { value: expiries[0].iso, line: expiries[0].line } : null;
}

/** Compares an expiry date with the printed dates. */
export function checkExpiry(expiry: string, views: TextViews): Check {
  const month = expiry.slice(0, 7);
  const labelled = labelledExpiry(views);
  if (labelled?.value === month) return { found: "SAME" };
  const dates = [...new Set(views.flat().flatMap((l) => monthsIn(l.text).map((d) => d.iso)))].sort();
  if (labelled) return { found: "OTHER", ...labelled, score: 1 };
  // Labels printed in their own column: of two dates on a pack the later one is the expiry.
  if (dates.length >= 2 && dates.at(-1) === month) return { found: "SAME" };
  return { found: "ABSENT" };
}

/** Letters two words differ by, for a brand read twice on one photo ("VISERALGINE" and "VISCERALGINE"). */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

const letters = (word: string) =>
  word
    .normalize("NFD")
    .replace(/[^A-Za-z]/g, "")
    .toLowerCase();
/** The words the engine read clearly, with how sure it was. */
function clearWords(views: TextViews): { word: string; key: string; score: number }[] {
  return views
    .flat()
    .filter((l) => l.score >= CLEAR)
    .flatMap((l) =>
      // A strength stuck to the word before it ("Augmentin1g") is not part of the word.
      l.text
        .split(/[\s/,;:+()®™*]+|(?<=[A-Za-z]{3})(?=\d)/)
        .map((word) => ({ word, key: letters(word), score: l.score })),
    )
    .filter((w) => w.key.length >= 3);
}
/** The engine's word that is a letter or two away from this one and is not simply another word on the pack. */
function nearWord(word: string, transcript: string, views: TextViews) {
  const key = letters(word);
  const others = new Set(transcript.split(/[\s/,;:+()®™*]+/).map(letters));
  return (
    clearWords(views)
      // A word that only lost letters ("elease" of "release") was cut off: it corrects nothing.
      .filter((w) => w.key !== key && !others.has(w.key) && w.key.length >= 5 && !key.includes(w.key))
      .map((w) => ({ ...w, slips: editDistance(w.key, key) }))
      .filter((w) => w.slips <= (Math.min(key.length, w.key.length) >= 7 ? 2 : 1))
      .sort((a, b) => a.slips - b.slips || b.score - a.score)[0]
  );
}

export type NameCheck =
  | { found: "SAME"; value?: string; score: number }
  | { found: "OTHER"; value: string; score: number }
  | { found: "ABSENT" };

/**
 * Compares a medicine's name with the printed text, by its first word of four letters or more (the brand). A brand the
 * model broke in two ("Ciprodi azole") is joined as the engine read it.
 */
export function checkName(name: string, transcript: string, views: TextViews): NameCheck {
  const words = name.split(/\s+/);
  const at = words.findIndex((w) => letters(w).length >= 4);
  if (at < 0) return { found: "ABSENT" };
  const brand = letters(words[at]);
  const printed = clearWords(views);
  const same = printed.filter((w) => w.key === brand).sort((a, b) => b.score - a.score)[0];
  if (same) return { found: "SAME", score: same.score };
  const whole = /^[A-Za-z]{3,}$/.test(words[at + 1] ?? "")
    ? printed.find((w) => w.key === brand + letters(words[at + 1]))
    : undefined;
  if (whole)
    return {
      found: "SAME",
      value: [...words.slice(0, at), whole.word, ...words.slice(at + 2)].join(" "),
      score: whole.score,
    };
  if (brand.length < 5) return { found: "ABSENT" };
  const near = nearWord(words[at], transcript, views);
  return near
    ? {
        found: "OTHER",
        value: [...words.slice(0, at), near.word, ...words.slice(at + 1)].join(" "),
        score: near.score,
      }
    : { found: "ABSENT" };
}

/**
 * A composition in the engine's spelling where the model's word is not an ingredient the app knows and the engine
 * clearly read it a letter or two differently: "Acephyllyne piperazine" is "Acephylline piperazine". When the engine's
 * word is an ingredient the app knows, it is right even if the model wrote it elsewhere on the same pack: "Glimipride"
 * beside "Glimepiride". So is the pack's own spelling of the same ingredient (`same`): "Amoxycillin" where the app lists
 * amoxicillin.
 */
export function printedSpelling(
  text: string,
  transcript: string,
  views: TextViews,
  known: Set<string>,
  same: (printed: string, read: string) => boolean = () => false,
): string {
  const clear = clearWords(views);
  const printed = new Set(clear.map((w) => w.key));
  return text.replace(/[A-Za-z]{7,}/g, (word) => {
    const key = word.toLowerCase();
    if (known.has(key) || printed.has(key)) return word;
    const ingredient = clear
      .filter((w) => w.score >= 0.95 && /^[A-Za-z]{7,}$/.test(w.word))
      .map((w) => ({ ...w, listed: known.has(w.key), slips: editDistance(w.key, key) }))
      .filter((w) => w.slips <= 2 && (w.listed || same(w.word, word)))
      .sort((a, b) => Number(b.listed) - Number(a.listed) || a.slips - b.slips)[0];
    if (ingredient) return ingredient.word;
    const near = nearWord(word, transcript, views);
    return near && near.score >= 0.95 && /^[A-Za-z]+$/.test(near.word) ? near.word : word;
  });
}

/** "PARACIP-500" on a line of its own, with no more than its form or a mark after it. */
const ALONE =
  /^\W*([A-Za-z]{4,20})-(\d{2,4})(?:\s*(?:mg|mcg|tabs?|tablets?|caps?|capsules?|ip|bp|usp|tm|[®™.,]))*\s*$/i;
/** Words printed with a number the same way: labels, parts of an address, and the cities most makers are in. */
const NOT_A_BRAND =
  /^(?:batch|code|tabs?|tablets?|caps?|capsules?|sector|plot|unit|phase|hyderabad|secunderabad|mumbai|thane|pune|ahmedabad|vadodara|bengaluru|bangalore|chennai|madurai|delhi|gurugram|gurgaon|noida|kolkata|meerut|mohali|chandigarh|panchkula|patna|solan|baddi|haridwar|dehradun|indore|goa)$/i;
/**
 * The brand of a pack the model found none on, when the engine clearly read a word joined to the composition's strength:
 * "PARACIP-500" on a strip of paracetamol 500 mg. It must stand alone on its line, since a city and its PIN code look
 * the same ("Hyderabad-500 034"). Null when there is none, or more than one.
 */
export function brandWithStrength(
  composition: string,
  views: TextViews,
  ingredient: (word: string) => boolean,
): { value: string; line: string } | null {
  const strengths = new Set([...composition.matchAll(/(?<![\d.])(\d{2,4})\s*(?:mg|mcg)\b/gi)].map((m) => m[1]));
  const found = views
    .flat()
    .filter((l) => l.score >= 0.95)
    .flatMap((l) => {
      const [, word, number] = ALONE.exec(l.text) ?? [];
      return word && strengths.has(number) && !NOT_A_BRAND.test(word) && !ingredient(word.toLowerCase())
        ? [{ value: `${word}-${number}`, line: l.text }]
        : [];
    });
  return new Set(found.map((f) => f.value.toLowerCase())).size === 1 ? found[0] : null;
}

/** Words of a composition that say nothing about which medicine it is: salts, forms and filler. */
const NOT_TELLING =
  /^(?:sodium|potassium|calcium|magnesium|aluminium|phosphate|hydrochloride|chloride|bromide|sulphate|sulfate|maleate|fumarate|tartrate|citrate|acetate|succinate|mesylate|besylate|tablets?|capsules?|syrup|cream|ointment|lotion|solution|injection|suspension|inhaler|equivalent|vitamin|extract|release|coated|metered|contains?|micronized|micronised|anhydrous|monohydrate|dihydrate|trihydrate|excipients?)$/;
/** How much of a word the engine may have read differently and still support it. */
const CLOSE = 0.25;
/**
 * The telling words of a composition that the engine's text does not support. Where glare covers print, the model
 * fills the gap with an ingredient that fits ("Hydrocortisone Sodium Phosphate" on a prednisolone box, in both its
 * readings); the engine leaves the gap ("isolone"). A word is supported by the same letters, by a good part of it, or
 * by a word close to it, but never by a word that is itself a different ingredient (`another`): prednisone is a letter
 * or two from prednisolone. An engine that read nothing proves nothing.
 */
export function unprintedWords(
  composition: string,
  views: TextViews,
  another: (printed: string, read: string) => boolean,
): string[] {
  const lines = views.flat().map((l) => l.text);
  const printed = [...new Set(lines.flatMap((t) => t.split(/[^\p{L}-]+/u).map(letters)))].filter((w) => w.length >= 4);
  if (!printed.length) return [];
  // A word broken over a line, or run together with its neighbours.
  const joined = [...lines.map(letters), ...views.map((v) => letters(v.map((l) => l.text).join("")))];
  return composition.split(/[^\p{L}-]+/u).filter((written) => {
    const word = letters(written);
    if (word.length < 6 || NOT_TELLING.test(word) || printed.includes(word)) return false;
    const around = printed.filter((w) => w.includes(word));
    if (around.length ? around.some((w) => !another(w, word)) : joined.some((j) => j.includes(word))) return false;
    return !printed.some(
      (w) =>
        ((w.length >= 5 && word.includes(w)) ||
          (Math.abs(w.length - word.length) <= word.length * CLOSE && editDistance(w, word) <= word.length * CLOSE)) &&
        !another(w, word),
    );
  });
}

/** The strengths of a composition whose number the engine read nowhere on the pack: hidden by glare, or misread. */
export function unprintedStrengths(composition: string, views: TextViews): string[] {
  const numbers = (text: string) =>
    // "0,125 mg" is 0.125 mg, and "2,800 IU" is 2800.
    (plainAmounts(text).match(/\d{1,9}(?:[.,]\d{1,4})?/g) ?? []).map((n) => Number(n.replace(",", ".")));
  const printed = new Set(views.flat().flatMap((l) => numbers(l.text)));
  if (!printed.size) return [];
  return (composition.match(/\d[\d.,]{0,12}\s*(?:mg|mcg|µg|gm?|ml|i\.?u|%)/gi) ?? []).filter((s) =>
    numbers(s).some((n) => !printed.has(n)),
  );
}
