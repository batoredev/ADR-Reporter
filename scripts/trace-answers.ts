// Lists every value of a finished report that the reporter never typed: an invented date, reason, dose or history. The
// score of scripts/evaluate-chat-answers.ts counts only the fields it expects, so an invented extra value does not show
// there. Words and dates are read here on their own, not by the app's rules, so that a fault in those rules shows too.
//   npm run ai:trace-answers [-- <folder or file> ...]   (test-results/chat-answers when none is given)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

type Row = Record<string, unknown>;
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH = `(${MONTHS.join("|")})[a-z]*`;
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

/** Every date the typed text can mean on the day of the run. */
function datesTyped(text: string, today: Date): Set<string> {
  const t = text.toLowerCase();
  const found = new Set<string>();
  const back = (days: number) => dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - days));
  const years = (year?: string) =>
    year ? [Number(year) < 100 ? 2000 + Number(year) : Number(year)] : [today.getFullYear(), today.getFullYear() - 1];
  for (const [, d, m, y] of t.matchAll(/(?<!\d)(\d{1,2})\s*[/.-]\s*(\d{1,2})(?:\s*[/.-]\s*(\d{4}|\d{2}))?(?!\d)/g))
    for (const year of years(y)) found.add(`${year}-${two(Number(m))}-${two(Number(d))}`);
  for (const [, m, y] of t.matchAll(/(?<![\d/])(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/g))
    found.add(`${years(y)[0]}-${two(Number(m))}`);
  for (const [, d, m, y] of t.matchAll(
    new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s)?${MONTH}\\.?,?\\s*(\\d{4})?`, "g"),
  ))
    for (const year of years(y)) found.add(`${year}-${two(MONTHS.indexOf(m) + 1)}-${two(Number(d))}`);
  for (const [, m, y] of t.matchAll(new RegExp(`\\b${MONTH}\\.?,?\\s*(\\d{4}|\\d{2}(?!\\d))?`, "g")))
    for (const year of years(y)) found.add(`${year}-${two(MONTHS.indexOf(m) + 1)}`);
  if (/\b(?:today|now|this morning|tonight)\b/.test(t)) found.add(back(0));
  if (/\b(?:yesterday|last night)\b/.test(t)) found.add(back(1));
  if (/\bday before yesterday\b/.test(t)) found.add(back(2));
  for (const [, n, unit] of t.matchAll(/\b(\d+|[a-z]+)\s*(day|week|month|hour|hr)s?\b/g)) {
    const count = Number(n) || NUMBERS[n];
    if (!count) continue;
    const days = { day: 1, week: 7, month: 30, hour: 0, hr: 0 }[unit]! * count;
    for (const near of [-1, 0, 1]) found.add(back(days + near));
    if (unit === "month") found.add(dayOf(new Date(today.getFullYear(), today.getMonth() - count, 1)).slice(0, 7));
  }
  return found;
}

const PLAIN = new Set(
  "the a an of and with for on in to was were is are by at from patient reaction her his she he they no not none".split(
    " ",
  ),
);
/** The words that say the same as one the app writes. */
const SAME: Record<string, string> = {
  od: "daily day morning night",
  bd: "twice",
  tds: "thrice three tid",
  qid: "four",
  hs: "night bedtime",
  sos: "needed required",
  stat: "once single",
  once: "single stat one",
  intravenous: "iv",
  intramuscular: "im",
  subcutaneous: "sc",
  oral: "orally mouth tab tablet tablets cap caps capsule t syp syrup po",
  nasal: "nose nostril",
  topical: "cream ointment gel skin",
  inhalation: "inhaler puffs nebulised nebulisation",
  ophthalmic: "eye",
};
const wordsOf = (text: string): string[] => text.toLowerCase().match(/[a-z]+|\d+(?:\.\d+)?/g) ?? [];
const missing = (value: string, typed: string[]) =>
  wordsOf(value).filter(
    (word) =>
      !PLAIN.has(word) &&
      !typed.includes(word) &&
      !(SAME[word] ?? "").split(" ").some((same) => same && typed.includes(same)) &&
      !(word.length > 4 && typed.some((t) => t.startsWith(word.slice(0, 5)))),
  );

/** What a finished report holds that was never typed. */
function untraced(values: Row, typedText: string, today: Date): string[] {
  const typed = wordsOf(typedText);
  const dates = datesTyped(typedText, today);
  const found: string[] = [];
  const date = (label: string, value: unknown) => {
    const day = (value as { value?: string } | undefined)?.value;
    if (day && ![...dates].some((d) => d.startsWith(day))) found.push(`${label}: ${day}, no such date was typed`);
  };
  const text = (label: string, value: unknown) => {
    const left = typeof value === "string" ? missing(value, typed) : [];
    if (left.length) found.push(`${label}: "${value}", not typed: ${left.join(" ")}`);
  };
  for (const field of ["reactionStartDate", "reactionStopDate", "deathDate", "dateOfBirth"]) date(field, values[field]);
  text("reactionTerms", values.reactionTerms);
  if (/\b(?:after|since|yesterday|today|ago|(?:from|on)\s+\d)/i.test(String(values.reactionTerms)))
    found.push(`reactionTerms: "${values.reactionTerms}" holds more than the reaction`);
  // "NKDA" is written out.
  if (!(values.medicalHistory === "No known allergies" && /\bnkd?a\b/i.test(typedText)))
    text("medicalHistory", values.medicalHistory);
  // "Amoxicillin stopped" is written from the action taken.
  const management = String(values.reactionManagement ?? "");
  text(
    "reactionManagement",
    management.replace(/\b(?:stopped|dose reduced|no (?:other )?treatment given|given)\b/gi, " "),
  );
  if (/(\b\d+(?:\.\d+)?\s*(?:mg|ml|g|mcg)\b)\s+\1/i.test(management))
    found.push(`reactionManagement: "${management}" gives a dose twice`);
  for (const list of ["suspectedMedicines", "concomitantProducts"])
    for (const medicine of (values[list] as Row[] | undefined) ?? []) {
      const name = String(medicine.name ?? "");
      text("medicine", name);
      for (const field of ["dose", "route", "frequency", "indication", "manufacturer", "batchLot"])
        text(`${name}, ${field}`, medicine[field]);
      for (const field of ["startDate", "stopDate", "expiryDate"]) date(`${name}, ${field}`, medicine[field]);
      for (const field of ["dose", "route", "frequency"])
        if (wordsOf(String(medicine[field] ?? "")).length > 6)
          found.push(`${name}, ${field}: "${medicine[field]}" holds a whole sentence`);
    }
  return found;
}

const places = process.argv.slice(2);
const files = (places.length ? places : ["test-results/chat-answers"]).flatMap((place) =>
  statSync(place).isDirectory()
    ? readdirSync(place)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => join(place, name))
    : [place],
);
let total = 0;
for (const file of files) {
  const saved = JSON.parse(readFileSync(file, "utf8")) as { turns?: { answer: string }[]; values?: Row };
  if (!saved.turns || !saved.values) continue;
  // "Yesterday" is counted from the day of the run, when the file was written.
  const found = untraced(saved.values, saved.turns.map((t) => t.answer).join(" . "), statSync(file).mtime);
  total += found.length;
  console.log(`${found.length ? "FAIL" : "PASS"} ${basename(file, ".json")}`);
  for (const line of found) console.log(`     ${line}`);
}
console.log(`== ${total} values nobody typed, in ${files.length} reports`);
if (total) process.exitCode = 1;
