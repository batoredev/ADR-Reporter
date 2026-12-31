// Fixed rules for the reporter's answers in the assistant. What these rules can read in full is never sent to the AI:
// it is exact, immediate, and cannot change a typed date or move a medicine to another part of the form.
import { closeFractions, WHOLE_AMOUNT } from "./amounts";
import { latestDay } from "./clinical-dates";
import {
  parseIndianDate,
  parsePackDate,
  monthYearOnly,
  plainDateWords,
  resolveRelativeDate,
  type DateAnchors,
} from "./clinical-text";
import {
  brandsOf,
  findMedicineMentions,
  frequencyCode,
  normalizeRoute,
  NOT_NAMES,
  sameMedicine,
  slipDistance,
} from "./medicines";
import { isRecognised } from "./pack-groups";
import { equivalentValues, FIELD_OPTIONS, splitSentences } from "./report-chat";
import { onlyIllness } from "./short-forms";

// Not the strength of a combination ("20/5/12.5 mg").
const DATE =
  "(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2})|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?[a-z]{3,9}\\.?,?\\s+\\d{4})(?![\\d/]|\\.\\d|\\s*(?:%|(?:mg|mcg|gm?|ml|iu|units?)\\b))";

const readDate = (text: string) => parseIndianDate(text.replace(/\bof\s+/i, "").replace(/([a-z])\./gi, "$1"));

/** Every full date written in the text, in order, as ISO dates. */
export function datesWritten(text: string): string[] {
  return [...text.matchAll(new RegExp(`(?<![\\d/])${DATE}`, "gi"))]
    .map((m) => readDate(m[0]))
    .filter((d): d is string => Boolean(d));
}

/**
 * The date the quoted words themselves give for a field, when the AI's value is another one ("20/09/2022" returned as
 * 2026), or null when the value agrees or the words need working out.
 */
export function writtenDate(field: string, quote: string, value: string): string | null {
  if (/\b(?:after|before|later|ago|prior)\b/i.test(quote)) return null;
  if (field === "startDate" || field === "stopDate") {
    const said = medicineDetails(quote).found[field];
    if (said) return said.value === value ? null : said.value;
  }
  const dates = datesWritten(quote);
  if (!dates.length || dates.includes(value)) return null;
  if (dates.length === 1) {
    // "Started on 22/10/2026 for 5 days" quoted for the stop date gives only the start.
    if (field === "stopDate" && /\b(?:from|since|start\w*)\b/i.test(quote)) return null;
    return dates[0];
  }
  const sameDay = dates.filter((d) => d.slice(5) === value.slice(5));
  return sameDay.length === 1 ? sameDay[0] : null;
}

// Words a date phrase can hold ("started on", "about 3 days ago", "the first week of October"). Any other word beside
// the date says something more, and the answer is read in full.
const DATE_WORD =
  /^(?:\d+|\d+(?:st|nd|rd|th|am|pm|hrs?|days?|d|weeks?|wks?)|on|in|at|of|the|a|an|and a half|this|it|is|was|about|around|approx\w*|roughly|nearly|almost|from|since|for|by|start(?:ed|ing)?|noticed|seen|began|developed|last|past|ago|back|few|couple|several|half|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|early|mid|middle|late|beginning|end|minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|years?|today|yest\w*day|yday|day|before|morning|afternoon|evening|night|noon|midnight|am|pm|o'?clock|(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)(?:uary|ruary|ch|il|ust|ember|tember|ober)?|(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?)$/i;
export const onlyDateWords = (text: string) =>
  plainDateWords(text)
    .split(/[\s,.;:/()~-]+/)
    .filter(Boolean)
    .every((word) => DATE_WORD.test(word));

const MONTH_NAMED = /[\s.,](?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;
/** What to say when the words give a date that cannot be used: "31/02/2026", or "last mon". Null when nothing is wrong. */
export function dateDoubt(text: string): string | null {
  if (/\b(?:last|past)\s+mon\b/i.test(text)) return "Last Monday or last month? Type the date, or say which it was.";
  if (/\b(?:since|from)\s+2day\b(?!\s*(?:ago|earlier|ba?ck|bk|before|b4)\b)/i.test(text))
    return "Did it start today or 2 days ago? Type the date, or say which it was.";
  const wrong = [...text.matchAll(new RegExp(`(?<![\\d/.])${DATE}`, "gi"))]
    .map(([date]) => date)
    .find((date) => (/^[\d/.-]+$/.test(date) || MONTH_NAMED.test(date)) && !readDate(date));
  return wrong ? `“${wrong}” is not a date in the calendar. Type the date as day/month/year.` : null;
}

const HALF_A_YEAR = 183;
const DAY_WITHOUT_YEAR =
  /(?<![\d/.-])(\d{1,2})(?:[/.-](\d{1,2})(?![/.-]?\d|\s+20\d\d\b(?!\s*h))|(?:st|nd|rd|th)?(?:\s+of)?[\s.-]*((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b(?![\s.,-]*\d{4}))|\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?![\s,]*\d{4}|[:.]\d)/gi;
const MONTH_NAMES = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
/**
 * "Died on 28/12", typed on 27 December, would be a death a year ago. A report comes sooner than that, so the day is
 * more likely a slip, and the year is asked for: whatever else stands beside the day, and only for the day itself.
 * `today` is the day in India. Null when each day has its year, or is one of the last half year.
 */
export function yearDoubt(words: string, today: string): { date: string; ask: string } | null {
  for (const [said, day, number, name, first, second] of words.matchAll(DAY_WITHOUT_YEAR)) {
    const month = number ? Number(number) : MONTH_NAMES.indexOf((name ?? first).slice(0, 3).toLowerCase()) + 1;
    const date = latestDay(Number(day ?? second), month, today);
    if (!date || (Date.parse(today) - Date.parse(date)) / 86_400_000 < HALF_A_YEAR) continue;
    if (datesWritten(words).includes(date)) continue;
    return {
      date,
      ask: `“${said.trim()}” would be a day in ${date.slice(0, 4)}. Type the date of death with its year.`,
    };
  }
  return null;
}

// How a date phrase begins, and a "since" that comes later in it: then the words before "since" are not the date.
const DATE_START =
  /^(?!(?:at|back|the|a|an|this|it|is|was|of|night|morning|afternoon|evening|noon|midnight|early|late)\b)/i;
const LATER_SINCE =
  /^(?!(?:start(?:ed|ing)?|noticed|seen|began|developed)\s+(?:since|for|from)\b)\S+\s.*\b(?:since|for|from)\b/i;

const PERSON =
  "(?:she|he|they|i|we|it|pt|patient|child|baby|infant|boy|girl|man|woman|lady|mother|father|son|daughter|wife|husband)";
// "Pt developed", "He had", "Noticed", "c/o": how a reaction is introduced, not part of its name.
const REACTION_LEAD = new RegExp(
  `^(?:(?:the\\s+)?${PERSON}\\s+)?(?:(?:has|have|had)\\s+)?(?:developed|noticed|had|has|got|c\\/o|complain(?:s|ed|ing)?\\s+of|presented\\s+with|having)\\s+`,
  "i",
);
// What is left must be the reaction's name: no person, no other event, nothing denied.
const NOT_A_REACTION = new RegExp(
  `\\b(?:${PERSON}|no|not|never|denies|without|know|sure|unknown|stopped|started|given|gave|took|taken|taking|use[ds]?|using|prescribed|admitted|went|came|visited|was|were|is|are|has|had|have|having|developed|noticed|complain\\w*|then|but|when|while|which|that|resolved|recovered|improved|subsided|reduced|increased|doctor|hospital|clinic|medicines?|drugs?|tablets?|capsules?|injections?|syrup|doses?|after|due to|following|because|caused|from|within|post)\\b|n't\\b`,
  "i",
);
// "Fever with chills" is one reaction, "rash with Zorvix" names its cause: each side of a "with" must be a symptom.
const SYMPTOM =
  /^(?:rash(?:es)?|itch(?:es|y|ing)?|pruritus|hives|wheals?|urticaria|(?:angio)?o?edema|swellings?|swollen|blisters?|bullae?|vesicles?|papules?|macules?|patch(?:es)?|lesions?|ulcers?|ulceration|sores?|boils?|erythema|purpura|petechiae?|bruis(?:es?|ing)|bleed(?:s|ing)?|ha?emorrhage|epistaxis|mela?ena|fever|chills?|rigors?|shivering|sweating|seizures?|fits|convulsions?|tremors?|spasms?|cramps?|(?:head|back|stomach|tooth|body)?aches?|pains?|burning|tingling|peeling|flushing|fainting|syncope|vertigo|giddy|dizzy|fatigue|lethargy|malaise|discomfort|nausea|vomit(?:s|ing|ed)?|diarrh?o?h?ea|motions?|stools?|heartburn|acidity|gastritis|indigestion|bloating|constipation|upset|jaundice|hiccups?|dyspno?ea|breathing|wheez(?:es?|ing)|cough(?:ing)?|palpitations?|insomnia|confusion|irritation|cold|(?!ill|busi|wit)[a-z]{3,}ness)$/i;
/** Where a symptom is, how bad it is and what it looks like. */
const OF_A_SYMPTOM =
  /^(?:and|of|on|in|over|around|the|a|all|both|few|many|multiple|severe|mild|moderate|slight|intense|acute|sudden|continuous|generali[sz]ed|locali[sz]ed|bilateral|left|right|upper|lower|whole|entire|high|low|grade|red|dark|pale|yellow|black|white|watery|bloody|loose|dry|hot|painful|tender|raised|scaly|small|large|big|round|spots?|bumps?|edges|pus|filled|runny|running|difficulty|loss|appetite|skin|face|facial|eyes?|eyelids?|ears?|nose|nasal|mouth|oral|lips?|tongue|throat|neck|head|scalp|hands?|arms?|forearms?|legs?|foot|feet|fingers?|toes?|chest|back|abdom(?:en|inal)|stomach|belly|body|limbs?|joints?|knees?|muscles?|trunk|palms?|soles?|cheeks?|thighs?)$/i;
const sidesOfWith = (text: string) => text.split(/\bwith\b/i).map((side) => side.match(/\p{L}+/gu) ?? []);
const joinsSymptoms = (text: string) =>
  sidesOfWith(text).every(
    (words) => words.some((w) => SYMPTOM.test(w)) && words.every((w) => SYMPTOM.test(w) || OF_A_SYMPTOM.test(w)),
  );

const UNSURE = /\?|\b(?:may\s?be|might|perhaps|probably|possibly|think)\b|^(?:the\s+)?(?:reaction|symptoms?|problem)$/i;

/** The date a text ends with, and where it begins: "Rash over back| since yesterday". Null when it ends otherwise. */
export function dateAtEnd(
  text: string,
  anchors?: DateAnchors,
): { at: number; date: string; approximate: boolean } | null {
  // The first place where everything that follows is the date.
  for (const gap of text.matchAll(/\s*,\s*|\s+/g)) {
    const when = plainDateWords(text.slice(gap.index + gap[0].length));
    // "Over back since yesterday", "at night since 3 days": the place or the time of day comes before the date.
    if (!onlyDateWords(when) || !DATE_START.test(when) || LATER_SINCE.test(when)) continue;
    // "for 2 weeks" says how long it has lasted: it began about 2 weeks ago.
    const dateText = when
      .replace(/^(?:start(?:ed|ing)|noticed|seen|began|developed)\s+(?:(?:on|in)\s+)?/i, "")
      .replace(/^for\s+(.+)$/i, "about $1 ago");
    const exact = parseIndianDate(dateText);
    if (exact) return { at: gap.index, date: exact, approximate: false };
    const counted = anchors ? resolveRelativeDate(dateText, anchors) : null;
    return counted && { at: gap.index, date: counted.date, approximate: counted.approximate };
  }
  return null;
}

/**
 * "Itchy rash on 14/10/2026", "Fever, chills, rigors since 2 days", "Pt developed itching yesterday": the reaction and
 * the day it began, when the answer says only that. Null for anything more, which is read in full.
 */
export function reactionAndStart(
  content: string,
  anchors?: DateAnchors,
): { reaction: string; date: string; approximate: boolean } | null {
  const text = content.trim().replace(/\.$/, "");
  const when = dateAtEnd(text, anchors);
  if (!when) return null;
  const reaction = text.slice(0, when.at).replace(REACTION_LEAD, "").trim();
  if (
    reaction.length < 2 ||
    reaction.length > 80 ||
    onlyDateWords(reaction) ||
    /\d/.test(reaction) ||
    NOT_A_REACTION.test(reaction) ||
    (/\bwith\b/i.test(reaction) && !joinsSymptoms(reaction)) ||
    UNSURE.test(reaction) ||
    findMedicineMentions(reaction).length
  )
    return null;
  return { reaction, date: when.date, approximate: when.approximate };
}

/**
 * A typed "yes", "yes it was" or "given again" to "was it given again, and did the reaction come back": it answers the
 * first half only. The button that says both sends "REAPPEARED".
 */
export function givenAgainOnly(content: string): boolean {
  const said = content.trim().replace(/[.!]+$/, "");
  return /^(?=.)(?:(?:y|yes|yeah|yep|yea|ya|haan)\b[\s,.]*)?(?:(?:it\s+)?(?:was|did|has been)(?=\s|$)\s*)?(?:(?:given|taken|used|tried|restarted|re-started|resumed|reintroduced|rechallenged)(?:\s+(?:again|later|once|once more|again later))?)?$/i.test(
    said,
  );
}

const FORM_OR_ROUTE =
  /^(?:(?:iv|im|sc|oral|intravenous|intramuscular|subcutaneous|nasal|topical|slow|infusions?|injections?|inj|drip|bolus|push|tablets?|tab|capsules?|cap|syrup|syp|drops?|spray|cream|ointment|inhaler|nebuli[sz]ation)\b\W*)+$/i;
/**
 * The medicines a text names. "Iron deficiency" and "vitamin D deficiency" are conditions, and "intravenous infusion"
 * is only how something was given.
 */
export const medicinesNamed = (text: string) =>
  findMedicineMentions(
    text.replace(
      /\b(?:vitamin\s+)?[a-z]+(?:[\s-]?\d+)?[\s-]+(?:deficien\w*|overload|poisoning|toxicity|overdose)\b/gi,
      " ",
    ),
  ).filter((m) => !FORM_OR_ROUTE.test(m.name));

/**
 * Every medicine named in a sentence, in order, with its place: two strengths of one medicine are two names. `known`: the
 * names in the report, for brands that are on no list.
 */
function namesWritten(sentence: string, known: string[]): { name: string; at: number; denied: boolean }[] {
  const brands = known.flatMap(
    (n) => n.replace(/^(?:tab|cap|syp|inj|t|c)(?:\.\s*|\s+)/i, "").match(/^[a-z][a-z-]{3,}/i) ?? [],
  );
  const found: { name: string; at: number; end: number }[] = [];
  const add = (name: string, quote: string, from: number) => {
    const at = sentence.indexOf(quote, from);
    if (at >= 0 && !found.some((f) => at < f.end && at + quote.length > f.at))
      found.push({ name, at, end: at + quote.length });
  };
  for (const { name, quote } of medicinesNamed(sentence)) add(name, quote, 0);
  let from = 0;
  for (const part of sentence.split(/([,;:()]|\b(?:and|then|but|not|or|plus|instead\s+of)\b)/i)) {
    for (const { name, quote } of medicinesNamed(part)) add(name, quote, from);
    for (const brand of brands) {
      const at = part.toLowerCase().indexOf(brand.toLowerCase());
      const full = at < 0 ? brand : nameInFull(part.slice(at), part.slice(at, at + brand.length));
      if (/\d/.test(full)) add(full, full, from);
    }
    from += part.length;
  }
  const DENIAL = /(?:\b(?:not|never|no|without)|n['’]t)\s+(?:(?:take|taken|taking|given|used?|on|the|any)\s+)*$/i;
  return found
    .sort((a, b) => a.at - b.at)
    .map(({ name, at }) => ({ name, at, denied: DENIAL.test(sentence.slice(0, at)) }));
}
/**
 * The medicines that a detail may be said of in a message: wherever its words stand, the one named before them in the
 * sentence or right after them, or else the only side there is. "Twice daily" is of Crocin 500 in "Crocin 500 twice daily,
 * not Crocin 650". The likeliest first; none when the sentence names none.
 */
export function namedWith(message: string, quote: string, known: string[] = []): { name: string; denied: boolean }[] {
  const words = quote.trim().toLowerCase();
  if (!words) return [];
  return splitSentences(message).flatMap((sentence) => {
    const text = sentence.toLowerCase();
    if (!text.includes(words)) return [];
    const names = namesWritten(sentence, known);
    const said = names.filter((n) => !n.denied);
    const found: typeof names = [];
    for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + words.length)) {
      const after = said.find((n) => n.at > at);
      const beside = after && /^\s*(?:(?:of|for)\s+)?$/.test(sentence.slice(at + words.length, after.at));
      const before = said.filter((n) => n.at <= at).at(-1);
      found.push(
        ...[before, beside || !before ? after : undefined, said.length ? undefined : names[0]].filter((n) => !!n),
      );
    }
    return found;
  });
}

// Match a complete contraction. The final letters of "patient took" are not a denial.
const contractions = /\b(?:did|does|do|was|were|is|are|has|have|had|could|would|should|ca|wo)n['\u2019]?t\b/gi;

/**
 * A dose or frequency can be read correctly as text and still be explicitly denied.
 * Check the clause containing the actual words, including short replies with no name.
 * A different, affirmative occurrence of the same detail is still usable.
 */
export function regimenDenied(message: string, sourceText: string, value: string): boolean {
  const lower = message.toLowerCase();
  const literal = value.trim().toLowerCase();
  const quote = sourceText.trim().toLowerCase();
  const words = literal && lower.includes(literal) ? literal : quote;
  if (!words) return false;
  const deniedUse =
    /\b(?:not|never)\s+(?:(?:been|actually|ever)\s+)*(?:take|took|taken|taking|given|give|use|used|receive|received|administered|started)\b/i;
  const clauses = splitSentences(lower).flatMap((sentence) => sentence.split(/[,;]|\b(?:but|instead|then|and)\b/i));
  const matches = clauses.filter((part) => part.includes(words));
  return (
    matches.length > 0 &&
    matches.every((part) => {
      const before = part.slice(0, part.indexOf(words)).replace(contractions, "not");
      return deniedUse.test(part.replace(contractions, "not")) || /\b(?:not|never|no|without)\s*$/i.test(before);
    })
  );
}

export type Detail = "dose" | "route" | "frequency" | "startDate" | "stopDate" | "indication";
export interface DetailReading {
  found: Partial<Record<Detail, { value: string; quote: string; approximate?: boolean }>>;
  /** Nothing else was said: the answer needs no further reading. */
  complete: boolean;
}

const COUNT_WORDS = "half|one|two|three|four|five|six|seven|eight|nine|ten|a|an|few|several|some|many";
const DOSE = new RegExp(
  `${WHOLE_AMOUNT}\\s*(?:mg|mcg|gm?|ml|units?|iu|tabs?|tablets?|caps?|capsules?|sprays?|puffs?|drops?|amp(?:oule)?s?|vials?|sachets?)\\b(?!\\s*/)`,
  "i",
);
export const ROUTE =
  /\b(?:by mouth|orally|oral|p\.?o|intravenous(?:ly)?|i\.?v|intramuscular(?:ly)?|i\.?m|subcutaneous(?:ly)?|s\.?c|topical(?:ly)?|nasal(?:ly)?|inhaled)\b/i;
export const FREQUENCY =
  /(?<![\d/.-])\d\s*-\s*\d\s*-\s*\d(?:\s*-\s*\d)?(?![\d/.-])|\b(?:once (?:a |per )?(?:day|week)|once (?:daily|weekly)|twice (?:a |per )?day|twice daily|thrice (?:a |per )?day|thrice daily|(?:three|four|two|one|[1-4]) times? (?:a |per )?day|(?:three|four) times daily|od|bd|bid|tds|tid|qid|hs|sos|stat|q\d+h|(?:every )?\d+ hourly|every \d+ hours?|at (?:night|bedtime)|alternate days?|single dose|(?:only )?once(?=\s*(?:[,;.]|$))|daily|weekly)\b/i;
const START =
  /\b(?:from|since|start(?:ed)?(?:\s+date)?(?:\s+(?:on|from))?|starting(?:\s+(?:on|from))?)\s*:?\s+([^,;]+?)(?=\s+(?:to|till|until|for|and|stop\w*)\b|[,;]|\.?\s*$)/i;
const STOP =
  /\b(?:to|till|until|upto|up to|stop(?:ped)?(?:\s+date)?(?:\s+(?:on|from))?)\s*:?\s+([^,;]+?)(?=\s+(?:for|and|start\w*)\b|[,;]|\.?\s*$)/i;
const START_CUE = "(?:from|since|start(?:ed|ing)?(?:\\s+date)?(?:\\s+(?:on|from))?)\\s*:?";
const STOP_CUE = "(?:to|till|until|upto|up to|stop(?:ped)?(?:\\s+date)?(?:\\s+on)?)\\s*:?";
/** What a medicine was for. A number is part of it only in "type 2 diabetes", "covid 19" and "vitamin B12 deficiency". */
const A_REASON =
  "(?!(?:type|stage|grade)[\\s-]*\\d\\s*(?:[,;.]|$))[a-z](?:[a-z\\s'/-]|(?<=\\b(?:type|stage|grade)[\\s-]*)[1-5](?!\\d)|(?<=\\bcovid[\\s-]*)19(?!\\d)|(?<=\\bvitamin\\s+[a-z])\\d{1,2}(?=\\s+defici))";
export const REASON = new RegExp(
  `\\b(?:for|to treat)\\s+(?:an?\\s+|the\\s+|his\\s+|her\\s+|their\\s+)?(${A_REASON}{1,60}?)\\s*(?=[,;.]|$)`,
  "i",
);
/** Words that show the text after "for" is more than a reason ("for pain by Dr Sharma"). */
const MORE_THAN_REASON = /\b(?:by|from|when|after|before|because|but|dr|doctor|given|since|also|with|along|in)\b/i;
const FILLER =
  /\b(?:and|on|was|is|it|the|given|taken|taking|takes?|took|patient|per|dose|of|date|start(?:ed)?|stop(?:ped)?|he|she|they|then|medicine|route|frequency|used|course|prescribed)\b/gi;

/**
 * A medicine's details written the usual way ("1 tablet twice daily from 8/11/2026 to 11/11/2026 for throat
 * infection", "started the same day, stopped on 24/10/2026"). `asked` is what the question asked for, so a bare date or
 * a bare reason can be taken for it; `prescribed` is the prescription date shown in the question. Anything denied or
 * offered as a choice ("not started", "22/10 or 23/10") is left to the full reading.
 */
export function medicineDetails(
  content: string,
  known: { asked?: string[]; prescribed?: string; anchors?: DateAnchors; reaction?: string } = {},
): DetailReading {
  const found: DetailReading["found"] = {};
  if (/\b(?:not|never|no|or|don'?t|didn'?t|unsure|unknown|maybe|perhaps)\b|\?/i.test(content))
    return { found, complete: false };
  let rest = content;
  const take = (field: Detail, m: RegExpMatchArray | null, value?: string | null, approximate = false) => {
    if (!m || value === null || !(value ?? m[0]).trim()) return;
    found[field] = { value: (value ?? m[0]).trim(), quote: m[0].trim(), ...(approximate ? { approximate } : {}) };
    rest = rest.replace(m[0], " , ");
  };
  const dateOf = (text: string, cue = ""): { date: string; approximate: boolean } | null => {
    const clean = text.replace(/\.$/, "").trim();
    const exact = readDate(clean) ?? monthYearOnly(clean);
    if (exact) return { date: exact, approximate: false };
    if (/^(?:on\s+)?(?:the\s+)?same day(?:\s+(?:as|of)\s+(?:the\s+)?prescri\w*)?$/i.test(clean) && known.prescribed)
      return { date: known.prescribed, approximate: false };
    const counted = known.anchors
      ? (resolveRelativeDate(clean, known.anchors) ??
        (/^since\b/i.test(cue) ? resolveRelativeDate(`since ${clean}`, known.anchors) : null))
      : null;
    return counted ? { date: counted.date, approximate: counted.approximate } : null;
  };
  // "22/10/2026 to 24/10/2026" with no "from".
  const range = rest.match(new RegExp(`(?<![\\d/])(${DATE})\\s*(?:to|till|until|-|–)\\s*(${DATE})`, "i"));
  if (range) {
    const [a, b] = [readDate(range[1]), readDate(range[2])];
    if (a && b) {
      found.startDate = { value: a, quote: range[0].trim() };
      found.stopDate = { value: b, quote: range[0].trim() };
      rest = rest.replace(range[0], " , ").replace(/\b(?:from|started(?:\s+on)?)\s+,/i, " ,");
    }
  }
  // A date written right after "started" or "stopped" is taken alone, whatever follows it ("at 10 am").
  for (const [field, cue] of [
    ["startDate", START_CUE],
    ["stopDate", STOP_CUE],
  ] as const) {
    const m = found[field] ? null : rest.match(new RegExp(`\\b${cue}\\s*(${DATE})`, "i"));
    if (m) take(field, m, readDate(m[1]));
  }
  if (!found.startDate) {
    const start = rest.match(START);
    const date = start ? dateOf(start[1], start[0]) : null;
    if (date) take("startDate", start, date.date, date.approximate);
  }
  if (!found.stopDate) {
    const stop = rest.match(STOP);
    const date = stop ? dateOf(stop[1]) : null;
    if (date) take("stopDate", stop, date.date, date.approximate);
  }
  take("frequency", rest.match(FREQUENCY));
  const dose = rest.match(DOSE);
  take("dose", dose, dose && closeFractions(dose[0]));
  const route = rest.match(ROUTE);
  take("route", route, route ? normalizeRoute(route[0]) : undefined);
  const reason = rest.match(REASON);
  // "For the rash", when the rash is the reaction, says the medicine treated it: not a reason for taking it before.
  const reactionWords = known.reaction?.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  if (
    reason &&
    !MORE_THAN_REASON.test(reason[1]) &&
    !reactionWords.some((w) => reason[1].toLowerCase().includes(w)) &&
    !new RegExp(`^(?:${COUNT_WORDS}|long)\\b|\\b(?:days?|weeks?|months?|years?)\\b`, "i").test(reason[1]) &&
    !medicinesNamed(reason[1]).length
  )
    take("indication", reason, reason[1]);

  const asked = known.asked ?? [];
  const missingDates = (["startDate", "stopDate"] as const).filter((f) => asked.includes(f));
  // Bare dates, in the order the question asked for them.
  const bare = [...rest.matchAll(new RegExp(`(?<![\\d/])${DATE}`, "gi"))];
  if (
    !found.startDate &&
    !found.stopDate &&
    !/\b(?:start|stop)/i.test(content) &&
    bare.length &&
    bare.length === missingDates.length
  )
    bare.forEach((m, i) => take(missingDates[i], m, readDate(m[0])));
  const left = () =>
    rest
      .replace(FILLER, " ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  // Asked only what it was for: "fever".
  if (asked.length === 1 && asked[0] === "indication" && !found.indication) {
    const words = content.trim().replace(/[.]+$/, "");
    if (
      new RegExp(`^${A_REASON}{1,60}$`, "i").test(words) &&
      words.split(/\s+/).length <= 4 &&
      !MORE_THAN_REASON.test(words) &&
      !reactionWords.some((w) => words.toLowerCase().includes(w)) &&
      !medicinesNamed(words).length
    ) {
      found.indication = { value: words, quote: words };
      rest = "";
    }
  }
  return { found, complete: Object.keys(found).length > 0 && !left() };
}

// What a reaction is called when a medicine is said to be given for it.
const REACTION_WORDS =
  "reaction|rash|itch\\w*|hives|urticaria|swelling|redness|allerg\\w*|anaphyla\\w*|bronchospasm|wheez\\w*|breathless\\w*|vomit\\w*|nausea|bleed\\w*|diarrh\\w*|symptoms?|side[- ]effects?";

/**
 * Whether the reporter's words say the medicine was given to treat the reaction. "Started the same day, for allergic
 * rhinitis" does not. A medicine already suspected needs the reaction itself to be named as what it was given for.
 */
export function treatmentStated(message: string, names: (part: string) => boolean, reaction = "", suspected = false) {
  const own = (reaction.toLowerCase().match(/[a-z]{4,}/g) ?? []).join("|");
  const it = `(?:${REACTION_WORDS}${own ? `|${own}` : ""})`;
  const forReaction = new RegExp(`\\b(?:for|treat\\w*|reliev\\w*|relief of|manag\\w*|control)\\b[^,;.]*\\b${it}`, "i");
  return message
    .split(/(?<!\b(?:t|tab|cap|c|inj|syp|oint|dr|no))\.\s+|[;\n]/i)
    .filter(names)
    .some((sentence) => {
      if (
        sentence
          .split(/,\s*|\s+and\s+/i)
          .filter(names)
          .every((part) => NOT_GIVEN.test(part.replace(contractions, "not")))
      )
        return false;
      if (forReaction.test(sentence)) return true;
      if (suspected) return false;
      return sentence
        .split(/,\s*|\s+and\s+/i)
        .filter(names)
        .some(
          (part) =>
            /\b(?:given|gave|administered|received|advised|treated|relie\w*|stat|inj|injection|applied|started on)\b/i.test(
              part,
            ) &&
            // Given for something else ("given for sore throat").
            !/\bfor\s+(?!\d|(?:it|this|that|them|these)\b|an?\s+(?:day|week))/i.test(part),
        );
    });
}

/** The label of a button the reporter pressed, or null when the message was typed. */
export function pressedLabel(field: string, content: string): string | null {
  if (field === "seriousness") {
    if (content === "NOT_SERIOUS") return "Not serious";
    return FIELD_OPTIONS.seriousnessCriteria[content] ?? null;
  }
  if (field === "died") return { YES: "Yes, the patient died", NO: "No, the patient did not die" }[content] ?? null;
  if (field === "seriousCheck") return { SERIOUS: "Serious", NOT_SERIOUS: "Not serious" }[content] ?? null;
  if (field === "pair") return { SAME: "Same medicine", DIFFERENT: "Two different medicines" }[content] ?? null;
  if (field === "taken") return ["BOTH", "ALL"].includes(content) ? "All of these were taken" : null;
  if (field === "owner") return content === "NONE" ? "None of these" : null;
  if (field.startsWith("confirm") && content === "YES") return "Yes, that is right";
  // "YES" and "NO" can also be typed, and then answer only whether it was given again.
  if (field === "rechallenge" && /^(?:YES|NO)$/.test(content)) return null;
  if (field === "rechallenge" && content === "REAPPEARED") return "Given again, and the reaction came back";
  if (field === "rechallenge" && content === "DID_NOT_REAPPEAR") return "Given again, and it did not come back";
  return Object.hasOwn(FIELD_OPTIONS[field] ?? {}, content) ? FIELD_OPTIONS[field][content] : null;
}

// What an answer may say beside the date, by what was asked ("it went away 2 days ago", "stopped on 18/12").
const SAID_OF: Record<string, string> = {
  reactionStopDate:
    "stopped|resolved|gone|went|away|subsided|recovered|disappeared|settled|cleared|cured|fine|ok|okay|normal|completely|fully|totally|over",
  stopDate: "stopped|withdrawn|discontinued|finished|completed|taken|took|given|till|until|upto|last dose",
  startDate: "taken|taking|took|given|prescribed",
  deathDate: "died|expired|death|passed away",
  dateOfBirth: "born|birth|dob",
};
const WHO = "he|she|they|patient|pt|has|had|been|got|all";
const BEGAN = /\b(?:start\w*|beg[au]n|noticed|seen|developed|appeared)\b/i;
// What a date can be counted from ("2 days after starting it", "the same day as the prescription").
const COUNTED_FROM =
  "after|later|than|within|following|same|next|as|taking|taken|took|given|starting|appeared|dose|tablets?|capsules?|injections?|syrup|medicines?|drugs?|treatment|course|prescription|prescribed|reaction|symptoms?|onset";
const without = (text: string, words: string) => text.replace(new RegExp(`\\b(?:${words})\\b`, "gi"), " ");

/**
 * The day an answer gives, when that is all it says ("resolved on 18/12", "2 days after starting amoxicillin"). "Still
 * has rash today" is not the day the rash ended: one word that is not accounted for, and the answer is read in full.
 */
export function dayAnswered(
  field: string,
  text: string,
  anchors?: DateAnchors,
  reaction = "",
): { date: string; approximate: boolean } | null {
  const exact = parseIndianDate(text);
  if (exact) return { date: exact, approximate: false };
  if (!anchors) return null;
  text = plainDateWords(text);
  // "For 3 days": it began about 3 days ago.
  if (field === "reactionStartDate")
    text = text
      .trim()
      .replace(/^for\s+(?=\S+\s*[a-z]+\W*$)/i, "about ")
      .replace(/^(about .*\w)\W*$/, "$1 ago");
  const ends = /^(?:reactionStopDate|stopDate|deathDate)$/.test(field);
  // "It started 2 days ago" does not say when it ended.
  if (ends && BEGAN.test(text.split(/\b(?:after|before|from|since|following|post)\b/i)[0])) return null;
  const said = without(text, `${SAID_OF[field] ?? ""}${SAID_OF[field] ? "|" : ""}${WHO}`);
  const ofReaction = field.startsWith("reaction");
  // "Itching gone yesterday", when there was a rash too, is not the end of the reaction.
  const terms = reaction.toLowerCase().split(/[,;/]|\band\b|\bwith\b/);
  const own: string[] = ofReaction && terms.length > 1 ? [] : (reaction.toLowerCase().match(/[a-z]{3,}/g) ?? []);
  const words = without(said, COUNTED_FROM)
    // "2 or 3 days ago"
    .replace(/\bor(?=\s+\w+\s+(?:hours?|hrs?|days?|weeks?|months?|years?)\b)/gi, " ")
    .replace(/[a-z][a-z-]{2,}/gi, (word) =>
      own.includes(word.toLowerCase()) ||
      (!ofReaction && new RegExp(`^(?:${REACTION_WORDS})$`, "i").test(word)) ||
      (word.length > 3 && anchors.medicineStarts?.some((m) => sameMedicine(m.name, word)))
        ? " "
        : word,
    );
  if (!onlyDateWords(words)) return null;
  const counted = resolveRelativeDate(said, anchors);
  return counted && { date: counted.date, approximate: counted.approximate };
}

// The labels printed on a pack, as they are copied from it.
const PACK_LABELS: [string, RegExp][] = [
  ["made", /^(?:mfg|mfd|mfgd|manufactur\w*|pkd|packed)(?![a-z])/i],
  ["expiryDate", /^(?:exp(?:iry|ires?|iring|iration)?|use\s+(?:before|by)|best\s+before|e\.?d)(?![a-z])/i],
  ["batchLot", /^(?:batch|b\.?\s?n(?:o|umber)?|lot)(?![a-z0-9])/i],
];
const AFTER_LABEL = /^(?:[\s.:-]*(?:date|dt|number|no|on|in|is)(?![a-z]))*[\s.:-]*/i;
const PACK_DATES = [
  /^\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*(?:\d{4}|\d{2})(?![\w/-])/,
  /^\d{1,2}(?:st|nd|rd|th)?[\s/.-]*[a-z]{3,9}[\s/.,'-]*(?:\d{4}|\d{2})(?![\w/-])/i,
  /^[a-z]{3,9}[\s/.,'-]*(?:\d{4}|\d{2})(?![\w/-])/i,
  /^\d{4}-\d{2}(?:-\d{2})?(?![\w/-])/,
  /^\d{1,2}\s*[/.-]\s*(?:\d{4}|\d{2})(?![\w/-])/,
  /^\d{1,2}\s+\d{4}(?![\w/-])/,
  /^\d{4}(?![\w/-])/,
];
/** One batch number: "NND0361A", "T/123/24", or short letters and a number ("AE 2305"). */
const BATCH_NUMBER = /^(?:[a-z]{1,4}[\s.]+(?=\d))?(?=[a-z/.-]*\d)[a-z0-9](?:[a-z0-9/.-]{0,18}[a-z0-9])?(?![\w?/-])/i;
// "1st", "500mg", "Rs 45.50", "pack 2" and "not 1234" are no batch numbers, and "1234/10-2027" may hold the expiry.
const NOT_A_BATCH =
  /^\d+(?:\.\d+)?(?:st|nd|rd|th|mg|mcg|gm?|ml|tabs?|caps?|rs)$|^\d+\.\d{1,2}$|^(?:rs|inr|mrp|pack|box|page|pic|img|no|not|see|for|in|on|at|or|top|one|two|only)\b|.[/.-](?:0?[1-9]|1[0-2])[/.-]20\d\d$/i;

/**
 * A batch number and an expiry typed from the pack, in either order, with or without their labels ("NND0361A exp
 * 10/27", "B.No. 1234 Mfg 04/2026 Exp 03/2028"). The manufacturing date is passed over. Empty when a word is not
 * accounted for, or when it is not clear which is which.
 */
export function packDetails(text: string, asked: string[]): [string, string][] {
  let rest = text
    .trim()
    .replace(/^(?:(?:no|nope|wrong|sorry)(?![a-z0-9])[\s,.:;-]*|(?:it|that|this)(?:\s+is|['’]?s)\s+)+/i, "");
  const found: { field: string; value: string; labelled: boolean }[] = [];
  while ((rest = rest.replace(/^(?:[\s,;|&+.]+|(?:and|the|with)(?![a-z]))+/i, ""))) {
    const label = PACK_LABELS.find(([, pattern]) => pattern.test(rest));
    if (label) rest = rest.replace(label[1], "").replace(AFTER_LABEL, "");
    const take = (field: string, length: number, value: string) => {
      found.push({ field, value, labelled: Boolean(label) });
      rest = rest.slice(length);
    };
    const written = PACK_DATES.map((pattern) => rest.match(pattern)?.[0] ?? "").find((m) => m && parsePackDate(m));
    const batch = rest.match(BATCH_NUMBER)?.[0] ?? "";
    if (written && label?.[0] !== "batchLot") take(label?.[0] ?? "expiryDate", written.length, parsePackDate(written)!);
    else if (batch && !NOT_A_BATCH.test(batch) && (label ? label[0] === "batchLot" : batch.length > 2))
      take("batchLot", batch.length, batch.toUpperCase());
    else return [];
  }
  const details = found.filter((f) => f.field !== "made");
  const fields = details.map((f) => f.field);
  if (new Set(fields).size !== fields.length) return [];
  // "10/27" typed for a batch number, or "1234" for an expiry, with nothing to say which it is.
  if (details.length === 1 && !details[0].labelled && !asked.includes(fields[0])) return [];
  return details.map((f) => [f.field, f.value]);
}

/** The words quoted for an expiry give only the manufacturing date. */
export const madeNotExpiry = (quote: string) =>
  /\b(?:mfg|mfd|mfgd|manufactur\w*|pkd|packed)(?![a-z])/i.test(quote) &&
  !/\b(?:exp(?![a-z])|expir\w*|use\s+(?:before|by)|best\s+before)/i.test(quote);

// The words around a typed name: "No, its Yees D", "the correct name is Yees D".
const NAME_LEAD =
  /^(?:(?:no|nope|wrong|sorry|yes)(?![a-z-])[\s,.:;]*|(?:it|that|this)(?:\s+is|['’]?s)\s+|(?:the\s+)?(?:(?:correct|right|brand|medicine|drug|tablet|printed)\s+)*(?:name|spelling|brand|medicine|drug|tablet|capsule|syrup|injection|cream)(?:\s+is|['’]s)\s+)+/i;
// Words of a sentence that gives no name: "not Yees D", "see the photo", "same as before", "both", "it was stopped".
// A date, but not the strength of a combination: "40/5/12.5", "50/12/5 mg".
const DATE_IN_NAME =
  /(?<![\d.])(?:(?:0?[1-9]|[12]\d|3[01])\s*[/.-]\s*(?:0?[1-9]|1[0-2])\s*[/.-]\s*(?:\d{4}|\d{2})|\d{4}-\d{1,2}-\d{1,2})(?!\d|\.\d|\s*(?:%|(?:mg|mcg|gm?|ml|iu|units?)\b))/i;
const NOT_A_NAME =
  /(?<![a-z-])(?:not|no|nor|non|nil|none|never|but|or|either|both|all|any|same|see|check|look|ask|photo|image|picture|pic|clear|unclear|visible|readable|may\s*be|perhaps|think|guess|sure|which|these|them|before|above|below|given|taken|yesterday|today|other|another|first|second|last|was|were|is|are|has|had|have|been|stopped|started|continued|discontinued|withdrawn|took|takes|gave|since|until|because)(?![a-z-])|n['’]t\b|\?/i;
// Forms and kinds of medicine: a name has something more.
const KIND_ONLY =
  /^(?:the|an?|of|mg|mcg|ml|gm?|iu|tabs?|tablets?|caps?|capsules?|inj|injections?|syp|syrup|drops?|cream|gel|ointment|lotion|spray|inhaler|drip|iv|medicines?|drugs?|antibiotics?|painkillers?|steroids?|vaccines?)$/i;

/** Words that say what kind of medicine it was, and name none: "the antibiotic", "a painkiller tablet", "none of these". */
export const onlyKind = (name: string) =>
  // A name in another script has no such words, and is a name.
  (name.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []).every(
    (word) => KIND_ONLY.test(word) || /^(?:none|these|them|some|any|other)$/i.test(word),
  );

// Looks, packs, places, times and complaints: "the white tablet", "blue strip", "the one for fever".
const DESCRIBING = new RegExp(
  `^(?:${[
    "white|yellow|pink|blue|green|orange|brown|black|gr[ae]y|purple|red|dark|light|colou?r(?:ed)?",
    "small|large|big|little|tiny|long|short|round|oval|square|old|new|first|second|third|last|next|other|same",
    "one|ones|two|three|this|that|these|those|which|for|from|with|and|or|in|on|at|to|by|after|before|when",
    "i|we|he|she|they|it|his|her|their|my|our|patient|is|was|were|has|had|took|takes|taken|taking|used|gave|given|got|bought",
    "strips?|packs?|packets?|box(?:es)?|bottles?|tubes?|foils?|sachets?|vials?|left|right|top|bottom|middle|side|photo|picture",
    "fever|pain|ache|headache|cough|cold|infection|allergy|rash|itching|vomiting|diarrh?oea|acidity|gas|sugar|diabetes|bp",
    "pressure|stomach|throat|ears?|eyes?|skin|heart|sleep(?:ing)?|doctor|hospital|chemist|pharmacy|shop",
    "morning|evening|night|noon|daily|days?|weeks?|months?|years?|yesterday|today|once|twice",
  ].join("|")})$`,
  "i",
);
/** Words that only describe a medicine: its looks, its pack or what it was for. Nothing in them is a name. */
export const describesOnly = (text: string) =>
  (text.match(/\p{L}[\p{L}\p{M}\d]*/gu) ?? []).every((word) => KIND_ONLY.test(word) || DESCRIBING.test(word)) &&
  // "5-FU" and "D3" are names.
  !/\d-?[a-z]{2}\b/i.test(text.replace(/\d+\s*(?:mg|ml|mcg|gm?|iu)\b/gi, " "));

// "The white tablet from the ward": words of a description, unless a medicine is named in it.
const TELLING = /(?<![a-z-])(?:from|that|who|whose|his|her|my|our|their|some|bought|brought|kept|lying)(?![a-z-])/i;

// How old the patient is, before a name or alone: "40 yrs old, Zorvix 10", "aged 40", "she is 7 months".
const AGE_LEAD =
  /^(?:(?:he|she|patient|pt)(?:\s+is|['’]s)?\s+)?(?:aged?(?:\s+is)?[\s:=-]*\d{1,3}(?!\d|\.\d)(?:\s*(?:yo|yrs?|years?|months?|mths?|weeks?|days?)(?![a-z]))?|\d{1,3}\s*-?\s*(?:yo|yrs?|years?|months?|mths?|weeks?|days?)(?![a-z]))(?:[\s-]*old(?![a-z])|\s+of\s+age(?![a-z]))?(?:[\s,;/]*(?:male|female|boy|girl|man|woman|m|f)(?![a-z]))?[\s,;.:]*(?:and\s+)?/i;
/** "For 3 days", "10 days ago": how long, or when, and no name. */
const DURATION_ONLY =
  /^(?:(?:for|about|around|after|over|nearly|almost|only|just|the|last|past)\s+)*(?:\d+|an?|one|two|three|four|five|six|seven|ten)\s*-?\s*(?:hours?|hrs?|days?|weeks?|months?|years?)(?:\s+(?:ago|now|back|only))?[\s.!]*$/i;

/** The medicine's name as typed, without the words around it, or null when the words give no name. */
export function nameTyped(content: string): string | null {
  if (DURATION_ONLY.test(content.trim())) return null;
  const name = content
    .trim()
    .replace(NAME_LEAD, "")
    .replace(AGE_LEAD, "")
    .replace(/[\s.!]+$/, "");
  if (NOT_A_NAME.test(name) || DATE_IN_NAME.test(name) || name.split(/\s+/).length > 8) return null;
  if (onlyIllness(name)) return null;
  const words = (name.match(/[a-z]{3,}/gi) ?? []).filter((word) => !KIND_ONLY.test(word));
  return words.length && (!TELLING.test(name) || words.some(isRecognised)) ? name : null;
}

/**
 * "Zorvix 40 (Telmisartan 40 mg)", with nothing else said but its batch or course: the brand and what is in it are one
 * name, as on the label of a pack. Null when the brackets hold something else ("Zorvix 40 (stopped)").
 */
export function nameWithContents(content: string): string | null {
  const said = suspectWords(nameAndRest(content).name).replace(/[\s.]+$/, "");
  const [, head, contents] = said.match(/^([^()]+?)\s*\(([^()]+)\)(?:\s*\d+(?:\.\d+)?\s*(?:mg|mcg|gm?|iu)?)?$/i) ?? [];
  const brand = head && nameTyped(head)?.replace(/^(?:tab|cap|syp|inj|t|c)(?:\.\s*|\s+)/i, "");
  if (!brand || namesInList(brand).length > 1 || !isRecognised(contents)) return null;
  // "(not Telmisartan)" and "(Dolo 650)" are not what is in it.
  if (NO_PART.test(contents) || nameTyped(contents) !== contents.trim() || brandsOf(contents).length) return null;
  const name = said.slice(said.indexOf(brand));
  return content.includes(name) ? name : null;
}

const NAME_AND_NUMBER =
  /^[a-z][a-z-]*(?:\s+[a-z][a-z-]*){0,3}\s*\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)*\s*(?:mg|mcg|gm?|ml|iu|units?)?$/i;
const NO_PART = /\b(?:not?|nor|or|but|then|with|without|since|for|on|day|days|bed|ward|age|aged)\b/i;
/**
 * "Zorvix 80 and Nuvix 10" typed as the name: two medicines, also when the app knows neither brand. Only when every
 * part is a name with a number. With a plus it may be one product: "Telmisartan 40 + Amlodipine 5".
 */
export function namesInList(name: string): string[] {
  const parts = name.split(/\s*[,;&]\s*(?:and\s+)?|\s+and\s+/i).map((part) => part.replace(/[\s.!]+$/, ""));
  return parts.length > 1 &&
    parts.every((part) => NAME_AND_NUMBER.test(part) && !NO_PART.test(part) && nameTyped(part) === part)
    ? parts
    : [name];
}

// How a medicine is introduced in a sentence: "also took celin", "was on celin".
const TAKEN = String.raw`\b(?:took|takes?|taken|taking|given|gave|on|used?|using|started|prescribed|tab|cap|syp|inj)\b\.?\s+(?:(?:some|also|the|an?|only)\s+)*`;
/**
 * A medicine's name as the reporter typed it, when the AI gave another one: "Celecoxib" for "she also took celin" is
 * "celin", and "Paracetamol" for "crocin" is "crocin". A slip or a short form of a listed name keeps the AI's spelling.
 * Null when the words do not say which one is meant. `others`: the names read for the other medicines in the answer.
 */
export function nameInWords(content: string, name: string, others: string[] = []): string | null {
  // In another script the name can only be the AI's.
  if (/[^\u0000-\u024f\u2000-\u22ff]/.test(content)) return name;
  const typed = [...new Set(content.toLowerCase().match(/[a-z][a-z-]{2,}/g) ?? [])];
  const isWord = (word: string) => !KIND_ONLY.test(word) && !DESCRIBING.test(word) && !SUSPECT_FILLER.test(word);
  const head = (name.toLowerCase().match(/[a-z][a-z-]{2,}/g) ?? []).find((word) => !KIND_ONLY.test(word));
  if (
    !head ||
    typed.some(
      (word) =>
        word === head ||
        word.startsWith(`${head}-`) ||
        (isRecognised(head) &&
          ((word.length > 3 && head.startsWith(word)) || (sameMedicine(word, head) && slipDistance(word, head) <= 2))),
    )
  )
    return name;
  const free = typed.filter(
    (word) =>
      isWord(word) && !others.some((o) => o !== name && (o.toLowerCase().includes(word) || sameMedicine(o, word))),
  );
  const found = free.filter((word) => isRecognised(word) || new RegExp(`${TAKEN}${word}(?![a-z-])`, "i").test(content));
  if (found.length !== 1) return null;
  const whole = findMedicineMentions(content).find((m) => m.quote.toLowerCase().includes(found[0]));
  return whole?.name ?? content.match(new RegExp(`(?<![a-z-])${found[0]}(?![a-z-])`, "i"))![0];
}

// Its batch and dates, how often and how long: "amoxicillin 500 mg, 3 times a day", "amoxicillin batch NN10001". "OD" is
// left alone, as it is also a kind of tablet.
const AFTER_NAME = new RegExp(
  String.raw`(?<![\p{L}\d])(?:${[
    String.raw`(?:batch|lot|b\.?\s?no|exp|expiry|expires|expiring|mfg|mfd|mrp|manufactured|manufacturer)(?!\p{L})`,
    String.raw`(?:once|twice|thrice|daily|bd|bid|tds|tid|qid|hs|sos|prn|stat)(?!\p{L})`,
    String.raw`(?:\d+|one|two|three|four)\s*(?:times|x)\s*(?:a|per|\/|each|daily)`,
    String.raw`(?:for|x)\s*(?:\d+|one|two|three|a)\s*(?:days?|weeks?|months?)`,
    String.raw`at\s+(?:night|bedtime)|(?:in|every|each)\s+(?:the\s+)?(?:morning|evening|night|day|\d+\s*h)`,
    String.raw`\d\s*-\s*\d\s*-\s*\d(?!\d)`,
  ].join("|")}).*$`,
  "isu",
);
/** The start of an answer that may name a medicine, and what it says after that of its batch or course. */
export function nameAndRest(text: string): { name: string; rest: string } {
  const at = text.search(AFTER_NAME);
  const name = text.slice(0, Math.max(at, 0)).replace(/[\s,;:(–-]+$/, "");
  return at > 0 && /\p{L}{2}/u.test(name) ? { name, rest: text.slice(at).trim() } : { name: text.trim(), rest: "" };
}

const NAME_NUMBER = String.raw`\d+(?:\.\d+)?\s*(?:mg|mcg|gm?|iu|%)?`;
/** What can follow a name and still be of it: "M", "XR", "Forte", "0.2/500", "125 mg/5 ml", "tablet". */
const NAME_TAIL = new RegExp(
  String.raw`^(?:[\s-]+(?!(?:od|bd|hs|iv|im|sc|pm|qd|on|in|at|to)(?![a-z]))(?:[a-z]{1,2}\d?|plus|forte|gold|trio|duo))*` +
    String.raw`(?:[\s(-]*${NAME_NUMBER}(?:\s*[/+]\s*(?:${NAME_NUMBER}|\d+\s*ml))*)?\s*\)?` +
    String.raw`(?:\s*(?:tab(?:let)?|cap(?:sule)?|syp|syrup|inj(?:ection)?|cream|gel|ointment|drops|suspension))?[\s.]*$`,
  "i",
);
/**
 * The name as typed in full, when the AI gave only the start of it: "Zorvix M 0.2/500" for "Zorvix". An amount after the
 * name ("Zorvix 1 tab") or any other word is not of it.
 */
export function nameInFull(content: string, name: string): string {
  const start = nameAndRest(content.split(/[,;]|\bfor\b/i)[0]).name.replace(
    /\s+(?:[1-4]|1\/2|½)\s*(?:tab(?:let)?|cap(?:sule)?)s?(?![a-z]).*$/i,
    "",
  );
  const typed = nameTyped(suspectWords(start).replace(/^(?:tab|cap|syp|inj|t|c)(?:\.\s*|\s+)/i, ""));
  if (!typed?.toLowerCase().startsWith(name.trim().toLowerCase()) || !content.includes(typed)) return name;
  return NAME_TAIL.test(typed.slice(name.trim().length)) ? typed : name;
}

/**
 * The name of a choice that has no strength, completed with the one typed after it: "Quenlor 10 mg tablet" for "Quenlor
 * 10 mg", with "Quenlor tablet" to choose from. Null when nothing was added.
 */
export function strengthAdded(content: string, choice: string): string | null {
  if (/\d/.test(choice)) return null;
  const [, name, form] = choice.trim().match(/^(.*?)(\s+(?:tablets?|capsules?|syrup|injection|cream|gel|drops))?$/i)!;
  const plain = (text: string) => text.replace(/-/g, " ");
  const typed = nameInFull(plain(content), plain(name));
  const tail = typed.slice(name.length);
  if (!/\d/.test(tail)) return null;
  return `${name}${tail}${form && !/[a-z]{3,}\s*$/i.test(tail) ? form : ""}`;
}
/** "It was Zorvix M 0.2/500": a name with its strength after words that alone give no name ("it was stopped"). */
export function nameAfterWas(content: string): string | null {
  const said = content.trim().match(/^(?:it|that|this)\s+was\s+(?:the\s+)?([a-z]{3,}.*)$/i)?.[1];
  const first = said?.match(/^[a-z]+/i)![0].toLowerCase() ?? "";
  if (!said || NOT_NAMES.has(first) || !/\d\s*(?:(?:mg|mcg|iu)(?![a-z])|%|\/\s*\d)/i.test(said)) return null;
  return nameTyped(said);
}

/** Which of the choices shown "the first one" or "2nd" means, counted from 0; `kind` is what the choices are. */
export function placeNamed(content: string, kind = "medicine"): number | null {
  const place = content
    .trim()
    .match(
      new RegExp(
        String.raw`^(?:it(?:['’]?s| is| was)?\s+)?(?:the\s+)?(first|1st|second|2nd|third|3rd)(?:\s+(?:one|option|${kind}))?[\s.!]*$`,
        "i",
      ),
    );
  return place ? { f: 0, "1": 0, s: 1, "2": 1, t: 2, "3": 2 }[place[1][0].toLowerCase()]! : null;
}

const PACK_FILLER = /^(?:he|she|they|took|taken|used|one|pack|box|strip|bottle|with|mark(?:ed)?|says|saying|patient)$/i;
/**
 * Which of the packs offered a few words tell apart from the others: "500 mg", "the capsule", "it was the 500 one".
 * Null when they fit several, or say anything that is not on one of them ("not the 500", "500 or 250", "500?").
 */
export function packSaid(content: string, labels: string[]): number | null {
  if (content.includes("?")) return null;
  const wordsOf = (text: string): string[] =>
    text
      .toLowerCase()
      .replace(/(?<=\d)(?=[a-z])/g, " ")
      .match(/[a-z]+|\d+(?:\.\d+)?/g) ?? [];
  const said = wordsOf(suspectWords(content)).filter((word) => !PACK_FILLER.test(word));
  const fitting = labels.flatMap((label, i) => (said.every((word) => wordsOf(label).includes(word)) ? [i] : []));
  return said.length && fitting.length === 1 ? fitting[0] : null;
}

type Course = { dose?: string; frequency?: string };
/**
 * Which of two courses a typed answer means: "2 tabs BD", or the part that only one of them has ("twice daily").
 * Null when it fits both or neither ("2 tab, once daily"), or is itself a question, and is read in full.
 */
export function courseNamed(content: string, courses: Course[]): number | null {
  if (content.includes("?")) return null;
  const place = placeNamed(content);
  if (place !== null) return place < courses.length ? place : null;
  const words = content
    .trim()
    .replace(/[.!]+$/, "")
    .replace(/^(?:(?:the )?patient|he|she|they|it was|was)\s+/i, "")
    .replace(/^(?:was |is )?(?:took|taken|taking|takes)\s+/i, "")
    .split(/[\s,]+/)
    .filter(Boolean);
  const amountOf = (text: string) =>
    text.replace(/\b(?:one|two|three|four)\b/gi, (w) => String(["one", ...COUNTS].indexOf(w.toLowerCase()) + 1));
  const fits = ({ dose, frequency }: Course) =>
    words.some((_, i) => {
      const [amount, often] = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
      return (
        frequency &&
        frequencyCode(often) === frequencyCode(frequency) &&
        frequencyCode(often) &&
        (!amount || (dose && equivalentValues("dose", dose, amountOf(amount))))
      );
    }) || Boolean(dose && words.length && equivalentValues("dose", dose, amountOf(words.join(" "))));
  const meant = courses.flatMap((c, i) => (fits(c) ? [i] : []));
  return meant.length === 1 ? meant[0] : null;
}

const SUSPECT_FILLER =
  /^(?:i|we|think|feel|so|do|does|did|suspect(?:ed|s)?|it|its|is|are|was|were|the|an?|due|to|because|of|caus(?:es?|ed|ing)|by|this|that|medicines?|drugs?|only|most(?:ly)?|likely|mainly|probably|reaction|rash|them|these)$/i;
const COUNTS = ["two", "three", "four", "five"];
/** An answer without the words around the name: "I think it was the amoxicillin 250 mg" is "amoxicillin 250 mg". */
export const suspectWords = (text: string) =>
  text
    .split(/\s+/)
    .filter((word) => word && !SUSPECT_FILLER.test(word))
    .join(" ");
const AMOUNT_SAID = /(?<![\d./])\d+(?:\.\d+)?\s*(?:ml|units?|iu)\b(?!\s*(?:\/|per\b))/gi;
/** A name's words and numbers, without its form: "T. Celin 500" is "celin", "500". */
const nameWords = (name: string) =>
  (
    name
      .toLowerCase()
      .replace(/^\s*[tc](?:\.|\s)\s*/, "")
      .replace(/(?<=\d)(?=(?:mg|mcg|ml|gm?|iu)\b)/g, " ")
      .match(/[a-z\d]+(?:\.\d+)?/g) ?? []
  ).filter((word) => !KIND_ONLY.test(word));
/** What a medicine offered can be called: whole, by its name, or by the contents a pack shows in brackets behind it. */
export const calledAs = (offered: string) => {
  const [, name, contents] = offered.match(/^([^(]+?)\s*\((.+)\)\s*$/) ?? [];
  return name ? [offered, name, contents] : [offered];
};
/** The medicines offered that these words are the whole name of or, when they are no name, the contents of. */
const calledSo = (words: string[], offered: string[]) =>
  [0, 1, 2]
    .map((i) => offered.filter((o) => words.length && nameWords(calledAs(o)[i] ?? "").join(" ") === words.join(" ")))
    .find((called) => called.length) ?? [];
/**
 * The medicines offered that a typed name could all mean: "telma" for "Telma 40" and "Telma H", "celip" for "Celin 500"
 * and "Celib 100". Null when it fits one of them, or none.
 */
export function alikeOffered(content: string, offered: string[]): string[] | null {
  const said = nameWords(suspectWords(content.replace(/\bnot\b/gi, " ")));
  const names = offered.map((name) => ({ name, words: nameWords(name) }));
  if (!said.length || offered.some((name) => nameWords(name).join(" ") === said.join(" "))) return null;
  // Two packs with the same contents, named by these: nobody said which.
  const called = calledSo(said, offered);
  if (called.length) return called.length > 1 ? called : null;
  const several = (found: typeof names) => (found.length > 1 ? found.map(({ name }) => name) : null);
  const holding = names.filter(({ words }) => said.every((word) => words.includes(word)));
  if (holding.length) return several(holding);
  const [word] = said;
  if (said.length > 1 || !/^[a-z]{4,}$/.test(word)) return null;
  const begun = names.filter(({ words }) => words.some((w) => w.startsWith(word)));
  if (begun.length) return several(begun);
  // One slip away, and no other much closer: "celip" is as near to "Celib" as to "Celin".
  const slips = names.map(({ words }) =>
    Math.min(...words.map((w) => (/^[a-z]{4,}$/.test(w) ? slipDistance(word, w) : Infinity))),
  );
  const most = Math.min(word.length > 6 ? 2 : 1.3, Math.min(...slips) + 0.8);
  return several(names.filter((_, i) => slips[i] <= most));
}
/**
 * The medicines offered that a name in the reporter's words stands for, when the AI gave `name` for it. One: that one
 * ("Telma" for "telma h"). Several: nobody said which ("Telma 40" for "telma"). None: nothing to put right.
 */
export function offeredInWords(content: string, name: string, offered: string[]): string[] {
  const said = nameWords(content);
  const holds = (called = "") => Boolean(called) && nameWords(called).every((word) => said.includes(word));
  // The contents say which only when no name does: another pack can have the same.
  const named = offered.filter((o) => holds(calledAs(o)[0]) || holds(calledAs(o)[1]));
  const inFull = (o: string) => (named.length ? named.includes(o) : holds(calledAs(o)[2]));
  if (offered.includes(name) && inFull(name)) return [];
  // The same name in other letters: "telma h" is "Telma H".
  const own = calledSo(nameWords(name), offered);
  if (own.length === 1 && inFull(own[0])) return own;
  const like =
    alikeOffered(name, offered) ??
    said.map((word) => alikeOffered(word, offered)).find((several) => several?.includes(name)) ??
    [];
  const full = like.filter(inFull);
  return full.length === 1 ? full : like;
}

/** The one medicine offered that these words name, and nothing else: "Cap Amox", "I think it is amoxicillin". */
function oneOffered(part: string, offered: string[]): string | null {
  // "Insulin 10 units" names the insulin: the amount taken is no part of the name.
  const words = suspectWords(part.replace(AMOUNT_SAID, " ")) || suspectWords(part);
  if (alikeOffered(part, offered)) return null;
  const same = offered.filter(
    (name) =>
      words &&
      calledAs(name).some((called) => sameMedicine(called, words)) &&
      (words.match(/[a-z]+/gi) ?? []).every(
        (word) => KIND_ONLY.test(word) || name.toLowerCase().includes(word.toLowerCase()) || sameMedicine(name, word),
      ),
  );
  const own = same.length > 1 ? calledSo(nameWords(words), same) : same;
  if (own.length === 1) return own[0];
  // The start of a name: "Zorv" for "T. Zorvix 10", when no other one offered starts so.
  const [start, ...more] = words.split(" ").filter((word) => !KIND_ONLY.test(word));
  if (same.length || more.length || !/^[a-z]{4,}$/i.test(start ?? "")) return null;
  // Of each name in it: "Calpol" of "Paracetamol (Calpol)", but not the "Extended" of a name with that word.
  const begins = offered.filter((name) =>
    name
      .toLowerCase()
      .split(/[+,(&/]|\band\b/)
      .some((part) =>
        (part.match(/[a-z]+/g) ?? [])
          .find((word) => word.length > 3 && !KIND_ONLY.test(word))
          ?.startsWith(start.toLowerCase()),
      ),
  );
  return begins.length === 1 ? begins[0] : null;
}

/**
 * Which of the medicines offered a typed answer names as suspected: by name ("Cap Amox", "I think it is amoxicillin"),
 * or every one ("both", "all of them"). Null when it says anything more ("not amoxicillin"), and is read in full.
 */
export function suspectsNamed(content: string, offered: string[]): string[] | null {
  const text = content.trim().replace(/[.!]+$/, "");
  if (offered.includes(text)) return [text];
  if (offered.length === 1 && /^(?:y|yes|yeah|yep|correct|right|ok(?:ay)?)$/i.test(text)) return offered;
  const every = suspectWords(text).match(/^(both|all)(?: (\w+))?$/i);
  if (every && offered.length > 1) {
    const count = /^both$/i.test(every[1]) ? 2 : every[2] ? COUNTS.indexOf(every[2].toLowerCase()) + 2 : offered.length;
    return count === offered.length ? offered : null;
  }
  const whole = oneOffered(text, offered);
  if (whole) return [whole];
  // "Not only amoxicillin", and "not amoxicillin and paracetamol" can mean two things.
  if (/\bnot\s+(?:only|just)\b|\bnot\b(?:(?!\bbut\b)[^,;])*(?:\band\b|[&+])(?!\s*not\b)/i.test(text)) return null;
  const named = new Set<string>();
  for (const part of text.replace(/\bnot\b/gi, ", not").split(/[,;&+]|\bbut\b|\band\b/i)) {
    // "It is not cefixime, it is amoxicillin": the words before "not" say nothing yet.
    if (!suspectWords(part)) continue;
    const denied = /^\s*not\b/i.test(part);
    const name = oneOffered(part.replace(/^\s*not\b/i, ""), offered);
    if (!name) return null;
    if (!denied) named.add(name);
  }
  return named.size ? offered.filter((name) => named.has(name)) : null;
}

/**
 * Which of the medicines offered a typed answer says are not the suspected one: by name ("not amoxicillin", "it wasn't
 * the ibuprofen"), or every one ("none of these", and "no" when only one was asked about). Null when it names the
 * suspected one or says anything more, and is read in full.
 */
export function suspectsDenied(content: string, offered: string[]): string[] | null {
  const text = content
    .trim()
    .replace(/[.!]+$/, "")
    .replace(/^no[\s,]+(?=\S)/i, "")
    .replace(/(?<=[a-z])n['’]t\b/gi, " not")
    .replace(/\bnor\b/gi, "or not");
  if (!offered.length || /\bnot\s+(?:only|just)\b/i.test(text) || suspectsNamed(content, offered)) return null;
  const every = suspectWords(text.replace(/\b(?:above|those|shown|listed)\b/gi, " "));
  if (
    /^(?:none|not any)$/i.test(every) ||
    (/^neither$/i.test(every) && offered.length === 2) ||
    (/^(?:no|not)$/i.test(every) && (offered.length === 1 || /\b(?:these|those|them)\b/i.test(text)))
  )
    return offered;
  const without = (part: string) => part.replace(/\b(?:not|neither)\b/gi, " ");
  const whole = without(text) === text ? null : oneOffered(without(text), offered);
  if (whole) return [whole];
  // One "not" covers the names joined to it by "or" ("not paracetamol or ibuprofen"); any other part needs its own.
  const denied = new Set<string>();
  for (const part of text.split(/[,;&+]|\band\b/i)) {
    if (!part.trim()) continue;
    if (without(part) === part) return null;
    for (const words of without(part).split(/\bor\b/i)) {
      const name = oneOffered(words, offered);
      if (!name) return null;
      denied.add(name);
    }
  }
  return denied.size ? offered.filter((name) => denied.has(name)) : null;
}

/** The medicines offered of which the answer says that it was one, and not which: "either amoxicillin or ibuprofen". */
export function eitherNamed(content: string, offered: string[]): string[] | null {
  const text = content
    .trim()
    .replace(/[.!]+$/, "")
    .replace(
      /\b(?:either|maybe|perhaps|probably|possibly|(?:could|may|might|can)\s+(?:have\s+been|be)|one\s+of)\b/gi,
      " ",
    );
  const parts = text.split(/\s+or\s+|\s*[,/]\s*(?:or\s+)?/i).filter((part) => part.trim());
  if (parts.length < 2 || !/\bor\b|\//i.test(text) || /\bnot\b|n['’]t\b/i.test(text)) return null;
  const names = new Set(parts.map((part) => oneOffered(part, offered)));
  return names.has(null) || names.size < 2 ? null : offered.filter((name) => names.has(name));
}

const DOUBT =
  /\b(?:may\s?be|perhaps|probably|possibly|might|not\s+(?:\w+\s+)?(?:sure|certain)|unsure|(?:i|we)\s+(?:think|guess|believe|suppose)|seems?\s+to)\b/i;
/** Whether the reporter is not sure of what these words of the message say: "I think he recovered", "200 mg?". */
export function doubtedIn(message: string, quote: string): boolean {
  // "He recovered, not sure when": the doubt stands beside what it is about, in one sentence.
  const about = message.split(/(?<=[.;!?])\s+|\n+/).filter((part) => part.includes(quote.trim()));
  return (about.length ? about : [quote]).some(
    (part) => part.includes("?") || DOUBT.test(part.replace(/\bnot\s+sure\s+(?:when|why|how|who|where)\b/gi, " ")),
  );
}

const DENIED = /(?<![a-z-])(?:not|no|never|except|other\s+than|anything\s+but)(?![a-z-])|n['’]t\b/i;
/** The words that name this medicine deny it: "not amoxicillin", "amoxicillin was not the cause". */
export const deniedIn = (content: string, names: (part: string) => boolean) =>
  content.split(/[,;]|\.\s|(?<!anything\s)\bbut\b/i).some((part) => names(part) && DENIED.test(part));

// "Was not given", "no cetirizine given", "refused": it treated nothing.
const NOT_GIVEN =
  /\b(?:not|never)\s+(?:(?:yet|been)\s+)*(?:given|gave|give|taken|took|take|administered|started|used|received|required|needed|applied)\b|\bno\s+(?:\w+\s+){1,2}(?:given|taken|used|started)\b|\bcould\s+not\s+be\s+(?:given|taken|administered|started|used)\b|\b(?:refused|declined)\b/i;

/**
 * Said in answer to how the reaction was treated: "cetirizine withheld", "avil not needed". Only there: "cefixime was
 * withheld" about a suspected medicine says that it was stopped.
 */
const HELD_BACK =
  /\b(?:withheld|held\s+back|not\s+(?:required|needed|necessary|available|indicated)|out\s+of\s+stock)\b/i;
/** Whether this part of an answer about the treatment says that what it names was not given. */
export const notGivenIn = (part: string) => {
  const said = part.replace(contractions, "not");
  return NOT_GIVEN.test(said) || HELD_BACK.test(said);
};
