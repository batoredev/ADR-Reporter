import { dosageForm, strengthDifference } from "./medicines";
import { sameWording } from "./pack-groups";

// How much of a medicine is taken, as people write it. A part of an amount is another dose ("1 / 2 tablet" is no
// "2 tablet", "one and a half" no "half"), so an amount is matched from its first sign to its last or not at all.

// "10 1/2" may be ten and a half or a strength and a half, so it is not read; the 650 of "650 1/2 tablet" is a strength.
const DIGITS = String.raw`(?:\d\s+\d\s*\/\s*\d|(?<!(?<!\d)\d{1,2}\s+)\d\s*\/\s*\d|(?:\d\s*|(?<!(?<!\d)\d{1,2}\s+))[½¼¾]|\d{1,3}(?:,\d{2,3})*,\d{3}|\d+(?:\.\d+)?)(?!\d)`;
const COUNT = "one|two|three|four|five|six|seven|eight|nine|ten";
const WORDS = String.raw`(?:(?:${COUNT}|\d)\s+and\s+(?:an?\s+)?half|(?<!\band\s+(?:an?\s+)?)half(?:\s+an?)?|${COUNT})\b`;
const AMOUNT = `(?:${WORDS}|${DIGITS})`;
/** "1", "1 1/2", "1 / 2", "1½", "5,000", "one and a half", "1-2", "1 to 2": the source of a pattern, for the unit after it. */
export const WHOLE_AMOUNT =
  String.raw`(?<![\w½¼¾/.–—-]|\d,|(?:[\d½¼¾]|\b(?:${COUNT}|half))\s*(?:[-–—/×x*+]|to\b|or\b)\s*)` +
  String.raw`${AMOUNT}(?:\s*(?:[-–—]|\bto\b|\bor\b)\s*${AMOUNT})?`;

/** "1 / 2 tablet" as "1/2 tablet". */
export const closeFractions = (amount: string) => amount.replace(/(\d)\s*\/\s*(\d)/g, "$1/$2");

const SIGNS: Record<string, string> = { "½": "1/2", "¼": "1/4", "¾": "3/4" };
/** "1½ tablet" as "1 1/2 tablet". */
export const plainFractions = (amount: string) =>
  closeFractions(amount)
    .replace(/(\d?)\s*([½¼¾])/g, (_, whole: string, sign: string) => `${whole} ${SIGNS[sign]}`)
    .trim();

const COUNTED = new RegExp(
  String.raw`(${WHOLE_AMOUNT})\s*(mg|mcg|gm?|ml|units?|iu|tab(?:let)?s?|cap(?:sule)?s?|sprays?|puffs?|drops?|amp(?:oule)?s?|vials?|sachets?)\b`,
  "gi",
);
/** The amounts a text gives, written one way: "1 / 2 tab" is "1/2" of "tab", "1 to 2 tablets" is "1-2" of "tab". */
const amountsWithUnit = (text: string) =>
  [...text.matchAll(COUNTED)].map((m) => ({
    text: closeFractions(m[0]),
    unit: m[2].toLowerCase().replace(/^(tab|cap|amp).*$|s$|(?<=^g)m$/, "$1"),
    amount: plainFractions(m[1].toLowerCase())
      .replace(/\s*(?:[-–—]|\bto\b|\bor\b)\s*/g, "-")
      .replace(/\s+/g, " "),
  }));
/** The amounts in the words a dose was read from that the dose is only a part of. */
function wholeAmounts(dose: string, quote: string) {
  const [given] = amountsWithUnit(dose);
  const written = given ? amountsWithUnit(quote).filter((w) => w.unit === given.unit) : [];
  return written.some((w) => w.amount === given.amount) ? [] : written.filter((w) => /[/-]|\bhalf\b/.test(w.amount));
}
/** Whether a dose is only a part of the one in the words it was read from: "2 tablet" from "1 / 2 tablet". */
export const partOfAmount = (dose: string, quote: string) => wholeAmounts(dose, quote).length > 0;
/** "O.5 mg" as "0.5 mg", "5 m g" as "5 mg": slips of the hand that can mean nothing else. ".5 mg" stays as typed. */
const tidyAmount = (dose: string) =>
  dose.replace(/(?<![\w.])[oO]\.(?=\d)/g, "0.").replace(/(?<=\d\s*)m\s+(g|l|cg)\b/gi, (_, end: string) => `m${end}`);
/** The dose as it is written, when only a part of it was read and the words give no other: "1/2 tablet". */
export function wholeDose(dose: string, quote: string): string {
  const whole = wholeAmounts(dose, quote);
  return tidyAmount(whole.length === 1 ? whole[0].text : dose);
}

// The forms a bare number can be counted in, most likely first. More than 20 tablets are no dose.
const UNITS_OF: [RegExp, (n: number) => string[]][] = [
  [/^(?:tablet|capsule)$/, (n) => (n > 20 ? ["mg", "mcg"] : ["mg"])],
  [/^syrup$/, () => ["ml", "mg"]],
  [/^injection$/, () => ["mg", "ml", "units"]],
  [/drops/, () => ["drops", "ml"]],
  [/^$/, (n) => (n > 20 ? ["mg", "mcg", "ml"] : ["mg", "ml", "tablets"])],
];
/**
 * What must be asked about a dose that can mean two amounts: a number without its unit, "1.000 mg" (1 mg or a
 * thousand), "05 mg" (0.5 mg or 5 mg), or a strength ("5 mg/ml") in place of an amount. Null when it is clear: also
 * "1" or "half" of a tablet, and a number that is the strength in the name.
 */
export function unclearDose(dose: string, name: string): { text: string; options: string[] } | null {
  const said = tidyAmount(dose.trim())
    .replace(/^\.(?=\d)/, "0.")
    .replace(/[.\s]+$/, "");
  const either = (options: string[]) => ({
    text: `was the dose ${options.slice(0, -1).join(", ")} or ${options.at(-1)}?`,
    options,
  });
  if (/^\d[\d.,]*\s*(?:mg|mcg|gm?|iu|units?)\s*\/\s*(?:\d+(?:\.\d+)?\s*)?ml$/i.test(said))
    return { text: `“${dose.trim()}” is the strength. How much was given each time?`, options: [] };
  const amount = said.match(/^(\d+(?:\.\d+)?)(?:\s*(mg|mcg|gm?|ml|iu|units?))?$/i);
  if (!amount) return null;
  const [, number, unit] = amount;
  if (unit) {
    // A decimal does not end in 0, and "3.375 g" is one.
    if (/^[1-9]\d{0,2}\.\d{2}0$/.test(number))
      return either([`${Number(number)} ${unit}`, `${number.replace(".", "")} ${unit}`]);
    if (/^0\d+$/.test(number) && Number(number))
      return either([`0.${number.slice(1)} ${unit}`, `${Number(number)} ${unit}`]);
    return null;
  }
  const n = Number(number);
  if (!n || (name.match(/\d+(?:\.\d+)?/g) ?? []).some((own) => Number(own) === n)) return null;
  const form =
    dosageForm(name) ?? (/^\s*t(?:\.|\s)/i.test(name) ? "tablet" : /^\s*c(?:\.|\s)/i.test(name) ? "capsule" : "");
  const units = UNITS_OF.find(([of]) => of.test(form))?.[1](n);
  const counted = /^(?:tablet|capsule)$/.test(form);
  // "1" and "2" of a tablet.
  if (!units || ((counted || !form) && Number.isInteger(n) && n <= 2)) return null;
  if (counted && n <= 20) units.push(n < 1 ? form : `${form}s`);
  return either(units.map((u) => `${n} ${u}`));
}
/** The amount chosen of those offered, however it is typed: "mg", "5mg", "it was 5 mg". Null when it is none. */
export function doseChosen(answer: string, options: string[]): string | null {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/\s+|[.!]+$/g, "")
      .replace(/(?<=\d|^)(?:tabs?|tablets?)$/, "tablet")
      .replace(/(?<=\d|^)(?:caps?|capsules?)$/, "capsule")
      .replace(/(?<=\d|^)units$/, "unit");
  const said = plain(
    answer.trim().replace(/^(?:(?:yes|no|sorry)\b[\s,]*|(?:it|that)(?:\s+(?:is|was)|['’]?s)\s+)+/i, ""),
  );
  const fits = options.filter((o) => [plain(o), plain(o).replace(/^[\d.]+/, "")].includes(said));
  return said && fits.length === 1 ? fits[0] : null;
}

const UNIT = String.raw`(?:mg|mcg|[µμ]g|gm?|iu|units?|%(?:\s*w\/[wv])?)`;
const PER = String.raw`(?:\s*\/\s*(?:\d+(?:\.\d+)?\s*)?(?:ml|gm?|dose|puff|spray|actuation|vial)(?![a-z]))?`;
/** A strength with its unit: "650 mg", "125 mg/5 ml", "0.3% w/v", "100 mcg/dose". */
const STRENGTHS = new RegExp(String.raw`(?<![\d.,/])\d+(?:,\d{3})*(?:\.\d+)?\s*${UNIT}(?![a-z])${PER}`, "gi");
/** A brand's bare strength: the number its name ends with ("Dolo 650", "DOLO-650", "Augmentin 625 Duo"). */
const BARE =
  /(?<=[a-z][\s-])\d{1,4}(?:\.\d+)?(?=$|\s+(?!(?:ml|tab|cap|strip|sachet|vial|amp|piece|dose|x|s)[a-z]*\b)[a-z])/i;
/** The strengths of a combination in one: "50 mg/1000 mg", "80/12.5", "500 mg + 125 mg", but not "125 mg/5 ml". */
const COMBINED = new RegExp(
  String.raw`(?<![\d.,/a-z])\d+(?:\.\d+)?\s*(?:${UNIT})?(?:\s*[/+]\s*\d+(?:\.\d+)?\s*(?:${UNIT})?(?![\d.]|\s*(?:ml|dose|puff|spray|vial)))+`,
  "i",
);
/** Any number that stands alone in a name: it has its strength, or something that could be taken for one. */
const NUMBER = /(?<![a-z\d.])\d+(?:\.\d+)?(?=$|[\s)/%])/i;
const tidyStrength = (text: string) =>
  text
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .replace(/\s+%/, "%")
    .trim();
const FORM_WORDS =
  /^(?:t|tabs?|tablets?|c|caps?|capsules?|syp|syr|syrup|susp|suspension|inj|injections?|drops?|eye|ear|nasal|spray|cream|gel|ointment|lotion|oral|ip|bp|usp)$/;
const wordsIn = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? [];

/**
 * A medicine's name with the strength printed on its pack, when the name gives none: "T. Dolo" with a strip that says
 * "Dolo 650" is "T. Dolo 650". Only what is printed, and only when the pack prints one strength.
 */
export function withPrintedStrength(name: string, printed: string[]): string {
  if (name.match(STRENGTHS) || NUMBER.test(name)) return name;
  const bracket = name.search(/\s*\([^()]*\)$/);
  const base = bracket > 0 ? name.slice(0, bracket) : name;
  const own = wordsIn(base).find((w) => !FORM_WORDS.test(w));
  const found: string[] = [];
  let several = "";
  for (const text of printed) {
    // The strength of another name, or of an ingredient this name does not say, is not given to it.
    if (!own || !wordsIn(text).some((word) => sameWording(word, own))) continue;
    const combined = text.match(COMBINED)?.[0];
    const strengths = (text.match(STRENGTHS) ?? []).map(tidyStrength);
    const each = text.match(/\beach\s+(\d*(?:\.\d+)?\s*ml)\b/i)?.[1].trim();
    if (combined) found.push(tidyStrength(combined));
    // Several ingredients, each with its own strength: the text is given as it is printed, unless another differs.
    else if (strengths.length > 1) {
      if (several && strengthDifference(several, text)) return name;
      several ||= text;
    } else if (strengths.length)
      found.push(each && !strengths[0].includes("/") ? `${strengths[0]}/${each}` : strengths[0]);
    else found.push(...(text.match(BARE) ?? []));
  }
  if (several) return `${base} (${several.trim()})${name.slice(base.length)}`;
  // "Zorvix 125" on the front and "125 mg/5 ml" on the back are one strength; the fuller one is given.
  const [strength, ...others] = found.sort((a, b) => b.length - a.length);
  if (!strength || others.some((o) => strengthDifference(`x ${strength}`, `x ${o}`))) return name;
  return `${base} ${strength}${name.slice(base.length)}`;
}

const COLOURS = /[\s,;(]*\b(?:(?:approved|permitted)\s+)?colou?rs?\b(?:[^.;]|\.(?=\S)|(?<=\b[a-z])\.)*[.;]?/gi;
/**
 * A composition without the colours printed with it: "Colours: Iron Oxide Yellow, Sunset Yellow" are no ingredients.
 * Words with a strength among them stay as they are, so no ingredient is lost.
 */
export const withoutColours = (composition: string) =>
  composition
    .replace(COLOURS, (words) => (/\d\s*(?:mg|mcg|µg|μg|g|ml|iu|units?|%)(?![a-z])/i.test(words) ? words : "\0"))
    .replace(/[\s\0]+$/, "")
    .replace(/\.?\s*\0[\s\0]*/g, ". ")
    .replace(/^[\s.]+/, "");

/** The longest name the form takes. */
export const NAME_LENGTH = 200;
/** The start of a text, up to a whole word, with a sign that more is printed. */
function startOf(text: string, room: number): string {
  if (text.length <= room) return text;
  let cut = text
    .slice(0, room)
    .replace(/\s+\S*$/, "")
    // "47.5" without its unit says less than nothing.
    .replace(/(?:\s+[\d.,/]+)?[\s,;:.(-]*$/, "");
  // A bracket that is not closed any more.
  const at = cut.lastIndexOf("(");
  if (at > cut.lastIndexOf(")")) cut = cut.slice(0, at) + cut.slice(at + 1);
  return `${cut}…`;
}
/**
 * A pack that has the prescription's name, named by its label: "Metoprolol 50 mg tablet (Metoprolol Extended Release
 * Tablets)". A label too long for the form is shortened: first the colours and excipients go, and the words that tell
 * the two medicines apart (`tells`) stay, also when they are printed at the end.
 */
export function namedByLabel(name: string, label: string, tells: (part: string) => boolean): string {
  const room = NAME_LENGTH - name.length - 3;
  if (label.length <= room) return `${name} (${label})`;
  // No place for a label at all.
  if (room < 30) return name.slice(0, NAME_LENGTH);
  const contents =
    label.replace(/[\s,;.]*\b(?:excipients?|(?:approved\s+)?colou?rs?|preservatives?)\b[^]*$/i, "") || label;
  const short = startOf(contents, room);
  if (tells(short) || !tells(label)) return `${name} (${short})`;
  const words = label.split(/\s+/);
  let end = 1;
  while (end < words.length && !tells(words.slice(0, end).join(" "))) end++;
  let start = end - 1;
  while (start > 0 && !tells(words.slice(start, end).join(" "))) start--;
  const telling = words
    .slice(start, end)
    .join(" ")
    .replace(/[\s,;:.]+$/, "");
  const left = room - telling.length - 2;
  if (left < 0) return `${name} (${short})`;
  return `${name} (${left > 20 ? `${telling}; ${startOf(contents, left)}` : telling})`;
}
