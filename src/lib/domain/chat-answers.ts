// Fixed rules for the reporter's answers in the assistant. What these rules can read in full is never sent to the AI:
// it is exact, immediate, and cannot change a typed date or move a medicine to another part of the form.
import { parseIndianDate, parsePackDate, monthYearOnly, resolveRelativeDate, type DateAnchors } from "./clinical-text";
import { findMedicineMentions, normalizeRoute, sameMedicine } from "./medicines";
import { FIELD_OPTIONS } from "./report-chat";

const DATE =
  "(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}[/.-](?:\\d{4}|\\d{2})|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?[a-z]{3,9}\\.?,?\\s+\\d{4})(?![\\d/])";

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
  text
    .split(/[\s,.;:/()~-]+/)
    .filter(Boolean)
    .every((word) => DATE_WORD.test(word));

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
  `\\b(?:${PERSON}|no|not|never|denies|without|know|sure|unknown|stopped|started|given|gave|took|taken|taking|use[ds]?|using|prescribed|admitted|went|came|visited|was|were|is|are|has|had|have|having|developed|noticed|complain\\w*|then|but|when|while|which|that|resolved|recovered|improved|subsided|reduced|increased|doctor|hospital|clinic|medicines?|drugs?|tablets?|capsules?|injections?|syrup|doses?|after|due to|following|because|caused|from|with|within|post)\\b|\\d|n't\\b`,
  "i",
);

const UNSURE = /\?|\b(?:may\s?be|might|perhaps|probably|possibly|think)\b|^(?:the\s+)?(?:reaction|symptoms?|problem)$/i;

/** The date a text ends with, and where it begins: "Rash over back| since yesterday". Null when it ends otherwise. */
export function dateAtEnd(
  text: string,
  anchors?: DateAnchors,
): { at: number; date: string; approximate: boolean } | null {
  // The first place where everything that follows is the date.
  for (const gap of text.matchAll(/\s*,\s*|\s+/g)) {
    const when = text.slice(gap.index + gap[0].length);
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
    NOT_A_REACTION.test(reaction) ||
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

export type Detail = "dose" | "route" | "frequency" | "startDate" | "stopDate" | "indication";
export interface DetailReading {
  found: Partial<Record<Detail, { value: string; quote: string; approximate?: boolean }>>;
  /** Nothing else was said: the answer needs no further reading. */
  complete: boolean;
}

const COUNT_WORDS = "half|one|two|three|four|five|six|seven|eight|nine|ten|a|an|few|several|some|many";
const DOSE = new RegExp(
  `(?<![\\d/.-])(?:(?:\\d+/)?\\d+(?:\\.\\d+)?|half(?:\\s+an?)?|one|two|three)\\s*(?:mg|mcg|gm?|ml|units?|iu|tabs?|tablets?|caps?|capsules?|sprays?|puffs?|drops?|amp(?:oule)?s?|vials?|sachets?)\\b(?!\\s*/)`,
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
export const REASON =
  /\b(?:for|to treat)\s+(?:an?\s+|the\s+|his\s+|her\s+|their\s+)?([a-z][a-z\s'/-]{1,60}?)\s*(?=[,;.]|$)/i;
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
  take("dose", rest.match(DOSE));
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
      /^[a-z][a-z\s'/-]{1,60}$/i.test(words) &&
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
          .every((part) => NOT_GIVEN.test(part))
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
  if (field === "pair") return { SAME: "Same medicine", DIFFERENT: "Two different medicines" }[content] ?? null;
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
// Words of a sentence that gives no name: "not Yees D", "see the photo", "same as before", "both".
const NOT_A_NAME =
  /(?<![a-z-])(?:not|no|nor|none|never|but|or|either|both|all|any|same|see|check|look|ask|photo|image|picture|pic|clear|unclear|visible|readable|may\s*be|perhaps|think|guess|sure|which|these|them|before|above|below|given|taken|yesterday|today|other|another|first|second|last)(?![a-z-])|n['’]t\b|\?/i;
// Forms and kinds of medicine: a name has something more.
const KIND_ONLY =
  /^(?:the|an?|of|mg|mcg|ml|gm?|iu|tabs?|tablets?|caps?|capsules?|inj|injections?|syp|syrup|drops?|cream|gel|ointment|lotion|spray|inhaler|drip|iv|medicines?|drugs?|antibiotics?|painkillers?|steroids?|vaccines?)$/i;

/** Words that say what kind of medicine it was, and name none: "the antibiotic", "a painkiller tablet", "none of these". */
export const onlyKind = (name: string) =>
  // A name in another script has no such words, and is a name.
  (name.match(/\p{L}[\p{L}\p{M}]*/gu) ?? []).every(
    (word) => KIND_ONLY.test(word) || /^(?:none|these|them|some|any|other)$/i.test(word),
  );

/** The medicine's name as typed, without the words around it, or null when the words give no name. */
export function nameTyped(content: string): string | null {
  const name = content
    .trim()
    .replace(NAME_LEAD, "")
    .replace(/[\s.!]+$/, "");
  if (NOT_A_NAME.test(name) || name.split(/\s+/).length > 8) return null;
  return (name.match(/[a-z]{3,}/gi) ?? []).some((word) => !KIND_ONLY.test(word)) ? name : null;
}

const SUSPECT_FILLER =
  /^(?:i|we|think|feel|so|do|does|did|suspect(?:ed|s)?|it|its|is|are|was|were|the|an?|due|to|because|of|caus(?:es?|ed|ing)|by|this|that|medicines?|drugs?|only|most(?:ly)?|likely|mainly|probably|reaction|rash|them|these)$/i;
const COUNTS = ["two", "three", "four", "five"];
const suspectWords = (text: string) =>
  text
    .split(/\s+/)
    .filter((word) => word && !SUSPECT_FILLER.test(word))
    .join(" ");
/** The one medicine offered that these words name, and nothing else: "Cap Amox", "I think it is amoxicillin". */
function oneOffered(part: string, offered: string[]): string | null {
  const words = suspectWords(part);
  const same = offered.filter(
    (name) =>
      words &&
      sameMedicine(name, words) &&
      (words.match(/[a-z]+/gi) ?? []).every(
        (word) => KIND_ONLY.test(word) || name.toLowerCase().includes(word.toLowerCase()) || sameMedicine(name, word),
      ),
  );
  return same.length === 1 ? same[0] : null;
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
    if (!part.trim()) continue;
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

const DENIED = /(?<![a-z-])(?:not|no|never|except|other\s+than|anything\s+but)(?![a-z-])|n['’]t\b/i;
/** The words that name this medicine deny it: "not amoxicillin", "amoxicillin was not the cause". */
export const deniedIn = (content: string, names: (part: string) => boolean) =>
  content.split(/[,;]|\.\s|(?<!anything\s)\bbut\b/i).some((part) => names(part) && DENIED.test(part));

// "Was not given", "no cetirizine given", "refused": it treated nothing.
const NOT_GIVEN =
  /(?:\b(?:not|never)|n['’]?t)\s+(?:(?:yet|been)\s+)*(?:given|gave|give|taken|took|take|administered|started|used|received|required|needed|applied)\b|\bno\s+(?:\w+\s+){1,2}(?:given|taken|used|started)\b|\b(?:refused|declined)\b/i;
