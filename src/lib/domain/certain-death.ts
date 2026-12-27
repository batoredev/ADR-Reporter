import { todayInAppZone } from "@/lib/format";

/**
 * The only texts that record a death without asking "Did the patient die?". The whole message, from its first to its
 * last character, has to be one of these forms, or several of them one after the other:
 *
 * 1. "The patient died", and then at most a day, a time, a place and an illness: "He expired on 22/10/2026 at 5 pm in
 *    the ICU due to septic shock."
 * 2. A line of a record with a plain value: "Outcome: fatal", "Date of death: 22/10/2026", "Cause of death: sepsis".
 *
 * Whatever else names a death asks: a story, a bracket, a second sentence, a word nobody thought of. That costs one
 * press of a button. So do not make this list longer to spare a press: each new form has to be certain by itself.
 */

/**
 * What a patient can die of, each as a whole: "osmosis" only looks like an illness, and "heart bite" or "the the stroke"
 * is made of words that do belong to one. Whatever is not here asks "Did the patient die?".
 */
const CAUSES = new Set(
  [
    "anaphylaxis, anaphylactic shock, anaphylactic reaction, anaphylactoid reaction, allergic reaction, drug reaction",
    "adverse reaction, adverse drug reaction, shock, sepsis, septic shock, septicaemia, septicemia, toxic shock syndrome",
    "cardiogenic shock, hypovolaemic shock, hypovolemic shock, haemorrhagic shock, hemorrhagic shock, dengue shock syndrome",
    "infarction, myocardial infarction, mi, heart attack, stroke, cva, brain stroke, cardiac arrest, respiratory arrest",
    "cardiorespiratory arrest, cardio respiratory arrest, cardiopulmonary arrest, cardio pulmonary arrest, heart failure",
    "cardiac failure, congestive heart failure, congestive cardiac failure, respiratory failure, liver failure",
    "hepatic failure, fulminant hepatic failure, kidney failure, renal failure, organ failure, multi organ failure",
    "multiorgan failure, multiple organ failure, multi organ dysfunction, multi organ dysfunction syndrome",
    "multiple organ dysfunction syndrome, respiratory distress, respiratory distress syndrome, ards, mods, dic, aki, arf",
    "ckd, esrd, ccf, acs, sah, dka, uti, heart disease, coronary artery disease, ischaemic heart disease",
    "ischemic heart disease, kidney disease, renal disease, liver disease, lung disease, end stage renal disease",
    "end stage kidney disease, end stage liver disease, liver injury, kidney injury, lung injury, head injury, brain injury",
    "stevens johnson syndrome, sjs, ten, toxic epidermal necrolysis, dress, dress syndrome, agep, necrolysis, vasculitis",
    "dermatitis, agranulocytosis, rhabdomyolysis, drug toxicity, drug overdose, overdose, poisoning, covid, covid 19",
    "covid19, covid pneumonia, aids, hiv, pneumonia, bronchopneumonia, aspiration pneumonia, viral pneumonia",
    "bacterial pneumonia, pneumonitis, malaria, cerebral malaria, dengue, dengue fever, typhoid, typhoid fever, tuberculosis",
    "tb, rabies, tetanus, cholera, fever, viral fever, viral infection, bacterial infection, fungal infection",
    "chest infection, lung infection, respiratory infection, urinary infection, urinary tract infection, blood infection",
    "meningitis, encephalitis, hepatitis, viral hepatitis, pancreatitis, peritonitis, myocarditis, endocarditis, nephritis",
    "gastroenteritis, appendicitis, asthma, copd, cancer, blood cancer, lung cancer, liver cancer, brain cancer",
    "kidney cancer, malignancy, carcinoma, sarcoma, lymphoma, leukaemia, leukemia, melanoma, glioma, myeloma, tumour, tumor",
    "brain tumour, brain tumor, bleeding, gi bleeding, gastrointestinal bleeding, internal bleeding, haemorrhage, hemorrhage",
    "brain haemorrhage, brain hemorrhage, cerebral haemorrhage, cerebral hemorrhage, intracranial haemorrhage",
    "intracranial hemorrhage, embolism, pulmonary embolism, thrombosis, trauma, accident, road accident",
    "road traffic accident, burns, seizure, seizures, epilepsy, status epilepticus, arrhythmia, cardiac arrhythmia",
    "ventricular fibrillation, ventricular tachycardia, bradycardia, asystole, hypotension, hypoxia, oedema, edema",
    "pulmonary oedema, pulmonary edema, cerebral oedema, cerebral edema, dehydration, diarrhoea, diarrhea, jaundice, suicide",
    "drowning, asphyxia, choking, electrocution, snakebite, snake bite, gangrene, encephalopathy, hepatic encephalopathy",
    "cardiomyopathy, anaemia, anemia, hyperkalaemia, hyperkalemia, hypokalaemia, hypokalemia, hypoglycaemia, hypoglycemia",
    "hyponatraemia, hyponatremia, uraemia, uremia, acidosis, metabolic acidosis, lactic acidosis, ketoacidosis",
    "diabetic ketoacidosis, cirrhosis, liver cirrhosis, old age, natural causes",
  ]
    .join(", ")
    .split(", "),
);
const WORDS_OF_A_CAUSE = 9;
/** One known illness, or two or three different ones: "acute liver failure", "a heart attack", "sepsis and shock". */
function isCause(words: string[]): boolean {
  const said = words.join(" ").replace(/-/g, " ");
  if (/^(?:the|this)\s+(?:(?:adverse|drug|allergic)\s+)?reaction$/.test(said)) return true;
  const each = said
    .replace(/^an?\s+/, "")
    .split(" and ")
    .map((one) => one.replace(/^(?:acute|chronic|severe|massive|sudden)\s+/, ""));
  return each.length <= 3 && new Set(each).size === each.length && each.every((one) => CAUSES.has(one));
}

export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH =
  "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** The day exists and has been: not 99/99/9999, 31/02/2025, or a day of next year. */
export function exists(day: number, month: number, year?: number): boolean {
  // Without a year the 29th of February may be right.
  const date = new Date(Date.UTC(year ?? 2024, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false;
  return year === undefined || (year >= 2000 && date.toISOString().slice(0, 10) <= todayInAppZone());
}
export const wholeYear = (year: string) => Number(year) + (year.length === 2 ? 2000 : 0);
const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3)) + 1;
/** A day, as [pattern, whether it can be]. Day first, as in India; "10/22/2026" can only be the other way round. */
const DAYS: [RegExp, (m: RegExpExecArray) => boolean][] = [
  [
    /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?![\d/-]|\.\d)/,
    (m) => exists(+m[1], +m[3], wholeYear(m[4])) || exists(+m[3], +m[1], wholeYear(m[4])),
  ],
  [/^(\d{4})-(\d{2})-(\d{2})(?![\d/-])/, (m) => exists(+m[3], +m[2], +m[1])],
  [/^(\d{1,2})[/-](\d{1,2})(?![\d/-]|\.\d)/, (m) => exists(+m[1], +m[2])],
  [
    new RegExp(String.raw`^(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?[\s-]+(${MONTH})\b(?:[\s,-]+(\d{4})\b)?`),
    (m) => exists(+m[1], monthOf(m[2]), m[3] ? +m[3] : undefined),
  ],
  [
    new RegExp(String.raw`^(${MONTH})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?![:.]\d)(?:[\s,]+(\d{4})\b)?`),
    (m) => exists(+m[2], monthOf(m[1]), m[3] ? +m[3] : undefined),
  ],
  [/^(?:sun|mon|tues|wednes|thurs|fri|satur)day\b/, () => true],
];
const day = (text: string): string | null => {
  for (const [pattern, canBe] of DAYS) {
    const m = pattern.exec(text);
    if (m) return canBe(m) ? m[0] : null;
  }
  return null;
};
const COUNT = "(?:[1-9]\\d?|an?|one|two|three|four|five|six|seven|eight|nine|ten)";
const DAY_IN_WORDS = new RegExp(
  String.raw`^(?:yesterday|today|tonight|(?:yesterday|today|this)\s+(?:morning|afternoon|evening|night)|last\s+(?:night|week|(?:sun|mon|tues|wednes|thurs|fri|satur)day)|${COUNT}\s+(?:hours?|days?|weeks?)\s+(?:ago|back))\b`,
);
const CLOCK =
  /^(?:at\s+)?(?:(?:0?[1-9]|1[0-2])(?:[:.][0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3])[:.][0-5]\d(?:\s*(?:hrs|hours|h))?)(?![\w/])/;
const PLACE =
  /^(?:in|at)\s+(?:the\s+|our\s+)?(?:hospital|n?icu|picu|ccu|ward|casualty|ambulance|clinic|home|emergency(?:\s+(?:room|department|ward))?)\b/;

/** What one form says: the day as it is written, and which kinds of details it gives. */
interface Told {
  day: string | null;
  kinds: string[];
}
/**
 * A day, a time, a place and an illness, each at most once, to the end of the text. Null when anything else stands
 * there.
 */
function details(text: string): Told | null {
  let rest = text;
  let told: string | null = null;
  const seen = new Set<string>();
  while (rest) {
    const gap = /^,?\s+/.exec(rest)?.[0];
    if (!gap) return null;
    rest = rest.slice(gap.length);
    const on = /^on\s+(?:the\s+)?/.exec(rest)?.[0] ?? "";
    const date = day(rest.slice(on.length));
    // "Died 1/2" may be a mark: a day without a year needs its "on".
    const dated = date && (on || !/^\d{1,2}[/-]\d{1,2}$/.test(date)) ? date : null;
    const inWords = on ? null : DAY_IN_WORDS.exec(rest)?.[0];
    const clock = CLOCK.exec(rest)?.[0];
    const place = PLACE.exec(rest)?.[0];
    const [kind, taken] = dated
      ? ["day", on + dated]
      : inWords
        ? ["day", inWords]
        : clock
          ? ["time", clock]
          : place
            ? ["place", place]
            : ["cause", cause(rest)];
    if (!taken || seen.has(kind)) return null;
    seen.add(kind);
    if (kind === "day") told = dated ?? inWords ?? null;
    rest = rest.slice(taken.length);
  }
  return { day: told, kinds: [...seen] };
}
function cause(text: string): string | null {
  const said = /^(?:due\s+to|because\s+of|of|from)\s+/.exec(text)?.[0];
  return said ? named(text.slice(said.length), said) : null;
}
/** The longest run of words that is a cause, with what stands before it. */
function named(text: string, before = ""): string | null {
  const run = /^[a-z][a-z\d-]*(?:\s+[a-z][a-z\d-]*)*/.exec(text)?.[0] ?? "";
  const words = [...run.matchAll(/\S+/g)].slice(0, WORDS_OF_A_CAUSE);
  for (let n = words.length; n > 0; n--)
    if (isCause(words.slice(0, n).map((m) => m[0])))
      return before + text.slice(0, words[n - 1].index + words[n - 1][0].length);
  return null;
}

const PATIENT = String.raw`(?:(?:(?:the|our|my)\s+)?(?:patient|pt)|he|she)`;
const LEAD = String.raw`(?:(?:yes|unfortunately|sadly)\s*,?\s+)?`;
const DIED = new RegExp(
  String.raw`^(?:(?:sir|madam)\s*,?\s+)?${LEAD}${PATIENT}\s+(?:(?:has\s+)?(?:died|expired|passed\s+away)|is\s+(?:now\s+)?(?:dead|deceased)|(?:was|has\s+been)\s+(?:declared|pronounced|brought|found)\s+dead|did\s+not\s+survive|could\s+not\s+be\s+(?:saved|revived|resuscitated))(?=$|[\s,])`,
);
/** "No more" says it only at the end: "The patient is no more in the ICU" may have been moved. */
const NO_MORE = new RegExp(String.raw`^${LEAD}${PATIENT}\s+is\s+(?:now\s+)?no\s+more$`);
/** Without the patient: "Died on 22/10". "Expired" alone may be the medicine, except where the outcome is asked for. */
const JUST_DIED = new RegExp(
  String.raw`^${LEAD}(?:died|passed\s+away|(?:was\s+)?(?:declared|pronounced|brought|found)\s+dead|did\s+not\s+survive|could\s+not\s+be\s+(?:saved|revived))(?=$|[\s,])`,
);
const JUST_EXPIRED = new RegExp(String.raw`^${LEAD}(?:has\s+)?expired(?=$|[\s,])`);
const ONE_WORD = /^(?:dead|deceased|fatal|death)$/;
const IS = String.raw`\s*(?:[:=-]|\bis\b|\bwas\b)\s*`;
const OUTCOME = new RegExp(
  String.raw`^(?:(?:the\s+)?(?:final\s+)?(?:patient\s+)?outcome(?:\s+(?:of|at)\s+(?:the\s+)?(?:reaction|event|patient|discharge))?|(?:condition|status)\s+(?:at|on)\s+discharge|discharge\s+(?:status|condition))(?:${IS}|\s+)(?:fatal|death|dead|died|expired|deceased|(?:the\s+)?patient\s+(?:died|expired))$`,
);
const DEATH_WAS = /^death(?:\s+(?:occurred|(?:was\s+)?(?:declared|confirmed)))?(?=\s|$)/;
const DEATH_YES = /^death\s*[:=-]\s*yes$/;
const REASON = new RegExp(
  String.raw`^(?:seriousness(?:\s+(?:criteria|criterion|reason))?|reason\s+for\s+seriousness)${IS}(?:death|fatal)$`,
);
const LABEL_OF_DAY = new RegExp(
  String.raw`^(?:the\s+)?(?:date|day|date\s+and\s+time)\s+of\s+(?:the\s+)?death${IS}(?:on\s+)?`,
);
const LABEL_OF_TIME = new RegExp(String.raw`^(?:the\s+)?time\s+of\s+(?:the\s+)?death${IS}`);
const LABEL_OF_CAUSE = new RegExp(String.raw`^(?:the\s+)?cause\s+of\s+(?:the\s+)?death${IS}`);

/** One form, without its full stop. */
function form(text: string, asked: Asked): Told | null {
  const after = (pattern: RegExp) => {
    const start = pattern.exec(text)?.[0];
    return start === undefined ? null : text.slice(start.length);
  };
  const died = (rest: string): Told | null => {
    const told = details(rest);
    return told && { ...told, kinds: ["died", ...told.kinds] };
  };
  const only = (kind: string, day: string | null = null): Told => ({ day, kinds: [kind] });
  const rest = after(DIED);
  if (rest !== null) return died(rest);
  if (NO_MORE.test(text)) return only("died");
  // To a question about a medicine or a pack these lines may belong to it.
  if (asked === "medicine" || asked === "pack") return null;
  const bare = after(JUST_DIED) ?? (asked === "outcome" ? after(JUST_EXPIRED) : null);
  if (bare !== null) return died(bare);
  // "Death in the ward yesterday" may be anybody's.
  const death = after(DEATH_WAS);
  const told = death === null ? null : died(death);
  if (told && !told.kinds.includes("place")) return told;
  if (ONE_WORD.test(text) || DEATH_YES.test(text)) return only("died");
  if (OUTCOME.test(text)) return only("outcome");
  if (REASON.test(text)) return only("reason");
  const date = after(LABEL_OF_DAY);
  if (date !== null) {
    const found = day(date);
    const time = found === null ? null : date.slice(found.length).replace(/^,?\s+/, "");
    if (found === null || (time && CLOCK.exec(time)?.[0] !== time)) return null;
    return { day: found, kinds: time ? ["day", "time"] : ["day"] };
  }
  const time = after(LABEL_OF_TIME);
  if (time !== null) return CLOCK.exec(time)?.[0] === time ? only("time") : null;
  const why = after(LABEL_OF_CAUSE);
  return why !== null && why !== "" && named(why) === why ? only("cause") : null;
}

const plainText = (content: string) =>
  content
    .trim()
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/\b(did|could)\s?n'?t\b/g, "$1 not")
    .replace(/\b(he|she|patient|pt)'s\b/g, "$1 is")
    .replace(/\b([ap])\.\s?m\b\.?/g, "$1m")
    .replace(/\bpt\.(?=\s)/g, "pt");

export type Asked = "medicine" | "pack" | "outcome" | null;
/** The death that a whole message tells beyond doubt, with its day as it is written there; null for any other text. */
export function certainDeath(content: string, asked: Asked = null): { day: string | null } | null {
  const lines = plainText(content)
    .split(/(?<=[a-z\d])\.\s+(?=[a-z])|\s*\n\s*/)
    .map((line) => line.replace(/(?<=[a-z\d]),?\s+(?:sir|madam)(?=[.!]?$)/, "").replace(/(?<=[a-z\d])[.!]$/, ""));
  if (lines.length > 1 && lines[0] === "yes") lines.shift();
  const found = lines.map((line) => form(line, asked));
  if (!found.length || found.some((one) => !one)) return null;
  // Each thing is said once: "He died. She died.", or two times of death, may be two people.
  const kinds = found.flatMap((one) => one!.kinds);
  if (new Set(kinds).size < kinds.length) return null;
  const days = found.flatMap((one) => one!.day ?? []);
  const at = days.length ? content.toLowerCase().indexOf(days[0]) : -1;
  return { day: at < 0 ? null : content.slice(at, at + days[0].length) };
}
