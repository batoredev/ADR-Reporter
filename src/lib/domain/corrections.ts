// The reporter puts right the strength of a medicine that is already in the report. Pure text rules, no AI.
import { namesMedicine, splitSentences } from "./report-chat";

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;
const UNIT = String.raw`(mg|mcg|µg|gm|g|iu|units?|%)(?![\p{L}\d])`;
/** "200 mg", "200". */
const AMOUNT = String.raw`(?<![\p{L}\d.])${NUMBER}\s*(?:${UNIT})?`;
const FORMS = /(?<![\p{L}\d])(?:tab|tabs|tablets?|t|cap|caps|capsules?|syp|syrup|suspension|inj|injection)\b\.?/giu;
/** What comes before a correction, alone or as a sentence of its own: "Sorry,", "No.", "That is wrong." */
const LEAD =
  /^(?:(?:no|sorry|oops|actually|correction|wrong|i\s+mean|my\s+mistake|i\s+made\s+a\s+mistake|(?:that|this|it)(?:['’]s|\s+(?:is|was))\s+(?:wrong|incorrect|not\s+right|a\s+mistake))(?![\p{L}\d])[\s,.:;!–-]*)+/iu;

// A plain statement of what the medicine was, with nothing else in it, once its name is written N, a form F and an
// amount #. Any other word may change the meaning ("he should have been given", "now", "the sugar was").
const IS = String.raw`(?:(?:(?:it|this|that|(?:the\s+|its\s+)?(?:medicine|drug|strength|name|N|F)(?:\s+strength)?)\s+(?:is|was)|it['’]s)\s+)?`;
const TOOK = String.raw`(?:the\s+)?(?:patient|he|she|they)\s+(?:took|had|has\s+taken|was\s+taking)\s+`;
const PRODUCT = String.raw`(?:(?:a|an|the)\s+)?(?:F\s*)*(?:N\s*)*#\s*(?:F\s*)*`;
const NAMED = String.raw`(?:(?:a|an|the)\s+)?(?:F\s*)*(?:N\s*)+#\s*(?:F\s*)*`;
const NOT = String.raw`[,;–-]?\s*(?:and\s+)?not\s+`;
const BUT = String.raw`[,;–-]?\s*(?:but|(?:but\s+)?it\s+(?:is|was)|it['’]s)\s+`;
const whole = (pattern: string) => new RegExp(`^${pattern}$`, "i");
/** "It was Cefixime 200 mg, not 400", "He took Cefixime 200 mg tablet, not 400". */
const NEW_THEN_OLD = [whole(`${IS}${PRODUCT}${NOT}${PRODUCT}`), whole(`${TOOK}${NAMED}${NOT}${PRODUCT}`)];
/** "It was not 400 mg, it was 200 mg", "not Cefixime 400 mg but Cefixime 200 mg". */
const OLD_THEN_NEW = whole(`${IS}not\\s+${PRODUCT}${BUT}${PRODUCT}`);
/** "Sorry, the medicine was Cefixime 200 mg tablet", once the lead is taken off. */
const NEW_ONLY = [whole(`${IS}${NAMED}`), whole(`${TOOK}${NAMED}`)];

type Amount = { value: number; unit: string };
const MILLIGRAMS: Record<string, number> = { mg: 1, g: 1000, gm: 1000, mcg: 0.001, µg: 0.001 };
const amount = (value: string, unit?: string): Amount => ({ value: Number(value), unit: (unit ?? "").toLowerCase() });
const equal = (a: Amount, b: Amount) => {
  const [x, y] = [MILLIGRAMS[a.unit], MILLIGRAMS[b.unit]];
  if (x && y) return Math.abs(a.value * x - b.value * y) < 1e-9;
  return a.value === b.value && (!a.unit || !b.unit || a.unit === b.unit);
};
/** The amounts of a name with their places. The "5 ml" of "100 mg/5 ml" is a volume, not a strength. */
const amountsIn = (name: string) =>
  [...name.matchAll(new RegExp(String.raw`${AMOUNT}(?!\s*ml\b)`, "giu"))].map((m) => ({
    ...amount(m[1], m[2]),
    at: m.index,
    length: m[0].trimEnd().length,
  }));

/** The name with one strength put in place of another, or null when that would leave two that contradict. */
function withStrength(name: string, from: Amount, to: Amount): string | null {
  const put = (part: string) =>
    amountsIn(part)
      .filter((a) => equal(a, from))
      .reverse()
      .reduce((text, a) => {
        const unit = a.unit ? to.unit || a.unit : to.unit === "mg" ? "" : to.unit;
        return `${text.slice(0, a.at)}${to.value}${unit ? ` ${unit}` : ""}${text.slice(a.at + a.length)}`;
      }, part);
  const has = (part: string) => amountsIn(part).some((a) => equal(a, from));
  const [, outside, inside = ""] = name.match(/^([^(]*)(\([\s\S]*)?$/) ?? [, name];
  if (has(outside)) {
    // "Augmentin 625 (Amoxycillin 500 mg + ...)" as "Augmentin 375" is made of other amounts, which nobody gave.
    if (!has(inside) && amountsIn(inside).length) return put(outside).trim();
    return `${put(outside)}${put(inside)}`;
  }
  return has(inside) && !amountsIn(outside).length ? `${outside}${put(inside)}` : null;
}

/** The sentence with this medicine's name, forms and amounts as signs, and the amounts in their order. */
function skeleton(sentence: string, name: string) {
  const own = new Set((name.toLowerCase().match(/[\p{L}][\p{L}\d-]*/gu) ?? []).filter((w) => w.length > 2));
  const amounts: Amount[] = [];
  const text = sentence
    .replace(new RegExp(AMOUNT, "giu"), (_, value: string, unit?: string) => {
      amounts.push(amount(value, unit));
      return "# ";
    })
    .replace(FORMS, "F ")
    .replace(/(?<![\p{L}\d#])[\p{L}][\p{L}\d-]*/gu, (word) =>
      word !== "F" && (own.has(word.toLowerCase()) || (word.length > 3 && namesMedicine(word, name))) ? "N" : word,
    )
    .replace(/\s+/g, " ")
    .replace(/\s+(?=[,;])/g, "")
    .replace(/[\s.!]+$/, "");
  return { text, amounts };
}

/**
 * "It was Cefixime 200 mg tablet, not 400", with "Cefixime 400 mg tablet" in the report: the name as it should be and
 * the words that say so. Only a plain statement of what the medicine was counts, with no other word in it: "he should
 * have been given 200 mg, not 400 mg" tells of a mistake in the treatment, not in the report. Null as well when the old
 * strength is not the one in the report. `alone`: the message can be about no other medicine, and not about a dose
 * that was asked for, so that the medicine need not be named.
 */
export function correctedName(
  words: string,
  name: string,
  alone: boolean,
): { name: string; quote: string; from: Amount; to: Amount } | null {
  const held = amountsIn(name);
  if (!held.length) return null;
  const sentences = splitSentences(words);
  const onlyLead = (sentence: string) => !sentence.replace(LEAD, "").trim();
  for (const [index, sentence] of sentences.entries()) {
    const statement = sentence.trim().replace(LEAD, "");
    const { text, amounts } = skeleton(statement, name);
    const named = /\bN\b/.test(text);
    // "The sugar was high. It was 200 mg, not 400 mg."
    if (!named && !(alone && sentences.every((s, i) => i === index || onlyLead(s)))) continue;
    let change: { from: Amount; to: Amount } | null = null;
    if (NEW_THEN_OLD.some((p) => p.test(text))) change = { to: amounts[0], from: amounts[1] };
    else if (OLD_THEN_NEW.test(text)) change = { from: amounts[0], to: amounts[1] };
    else {
      const led = LEAD.test(sentence.trim()) || (index > 0 && onlyLead(sentences[index - 1]));
      if (led && new Set(held.map((a) => a.value)).size === 1 && NEW_ONLY.some((p) => p.test(text)))
        change = { from: held[0], to: amounts[0] };
    }
    if (!change || equal(change.from, change.to) || !held.some((a) => equal(a, change.from))) continue;
    // "She is 50, not 60" is no strength.
    if (!named && !change.from.unit && !change.to.unit && !/\bstrength\b/i.test(text)) continue;
    const corrected = withStrength(name, change.from, change.to);
    if (corrected && corrected !== name) return { name: corrected, quote: sentence.trim(), ...change };
  }
  return null;
}
