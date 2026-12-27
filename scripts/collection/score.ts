// Marks what the app read of a photo against what a person wrote down for it. The error that counts most is a wrong or
// invented value without a warning: a reporter has no reason to look at it. The rules here are written apart from the
// app's own, so a mistake there does not hide itself. What they cannot decide goes to a person ("judge").
import { MARKER, printedDate, type Line, type Photo } from "./sheets";

export interface Value {
  value: string;
  /** The app marks it for a look. */
  warned: boolean;
}
/** Of one photo: name, composition, manufacturer, batch, expiry, dose, route, frequency, duration of each medicine. */
export interface Reading {
  medicines: Record<string, Value>[];
  /** The app gave the photo back instead of reading it. */
  refused?: string;
}
export type Mark = "right" | "wrong" | "missed" | "invented" | "judge";
export interface Item {
  photo: string;
  /** Line of the sheet. Empty for a medicine that is not on the photo. */
  line: string;
  field: string;
  mark: Mark;
  /** Wrong or invented, and the app gives no warning. */
  silent: boolean;
  expected: string;
  actual: string;
}
export interface Scored {
  photo: Photo;
  items: Item[];
  refused?: string;
}

type Verdict = "right" | "wrong" | "judge";
const UNIT = "mcg|mg|g|ml|l|iu|units?|%|mmol|meq";
const AMOUNT = new RegExp(`(\\d+(?:\\.\\d+)?) ?(${UNIT})(?![a-z])`, "g");
const FORM =
  /\b(tablet|capsule|syrup|suspension|injection|cream|gel|ointment|drops?|spray|inhaler|lotion|powder|sachet|solution|infusion|suppository|patch|granules|respules?|rotacaps?)s?\b/g;

const tidy = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[®™©]/g, " ")
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/[μµ]g\b/g, "mcg")
    .replace(/(\d)\s*(?:gm|gms|grams?)\b/g, "$1 g")
    .replace(/\btabs?\b\.?/g, "tablet")
    .replace(/\bcaps?\b\.?/g, "capsule")
    .replace(/\binj\b\.?/g, "injection")
    .replace(/\bsyp\b\.?/g, "syrup")
    .replace(/\s+/g, " ")
    .trim();
const words = (text: string): string[] => tidy(text).match(/\d+(?:\.\d+)?|\p{L}[\p{L}\p{M}]*|%/gu) ?? [];
const amounts = (text: string) =>
  [...tidy(text).matchAll(AMOUNT)].map((m) => `${Number(m[1])} ${m[2].replace(/^units$/, "unit")}`);
const forms = (text: string) => [...tidy(text).matchAll(FORM)].map((m) => m[1].replace(/s$/, ""));
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameSet = (a: string[], b: string[]) => same([...new Set(a)].sort(), [...new Set(b)].sort());
const plainName = (text: string) => words(tidy(text).replace(AMOUNT, " ").replace(FORM, " "));

/** Words of a composition that change nothing. */
const AROUND =
  /^(?:each|contains?|containing|per|of|and|as|to|equivalent|eq|ip|bp|usp|ph|eur|in|a|an|the|composition|excipients|qs|base|uncoated|film|coated|approx|approximately|w|v|tablet|capsule|dose|metered|spray|delivers?|suspension|syrup|solution|injection)$/;

function compositionVerdict(line: Line, actual: string, name: string): Verdict {
  const parts = line.ingredients.filter((p) => p.name && !MARKER.test(p.name));
  const text = line.label.composition_verbatim;
  if (!parts.length) {
    if (same(words(text), words(actual))) return "right";
    return sameSet(amounts(text), amounts(actual)) ? "judge" : "wrong";
  }
  const got = words(actual);
  const at = parts.map((p) => {
    const name = words(p.name);
    return got.findIndex((_, i) => name.every((w, j) => got[i + j] === w));
  });
  if (at.includes(-1)) return "wrong";
  const wanted = parts.flatMap((p) => [...amounts(p.amount), ...amounts(p.basis)]);
  const given = amounts(actual);
  // "Flagyl 500 mg", with "Metronidazole" as what it contains: the strength is given, with the brand.
  if (wanted.length && !given.length && sameSet(wanted, amounts(name))) return "right";
  if (wanted.some((x) => !given.includes(x))) return "wrong";
  // The amount of each ingredient stands after its name, or in front of it, the same way for all of them.
  const own = (i: number, after: boolean) => {
    const from = after ? at[i] : Math.max(0, ...at.filter((n) => n < at[i]));
    const to = after ? Math.min(...at.filter((n) => n > at[i]), got.length) : at[i];
    const want = MARKER.test(parts[i].amount) ? [] : amounts(parts[i].amount);
    const found = amounts(got.slice(from, to).join(" "));
    return same(want, after ? found.slice(0, want.length) : found.slice(found.length - want.length));
  };
  if (![true, false].some((after) => parts.every((_, i) => own(i, after)))) return "wrong";
  if (given.some((x) => !wanted.includes(x))) return "judge";
  const known = new Set(parts.flatMap((p) => words(`${p.name} ${p.amount} ${p.basis}`)));
  return got.every((w) => known.has(w) || AROUND.test(w)) ? "right" : "judge";
}

const COMPANY = /\b(?:m\/s|mfd|manufactured|marketed|by|pvt|private|ltd|limited|llp|inc|co|company|india)\b/g;
function makerVerdict(want: string, actual: string): Verdict {
  const [a, b] = [want, actual].map((t) => words(tidy(t).replace(COMPANY, " ")));
  if (same(a, b)) return "right";
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length && short.every((w) => long.includes(w)) ? "judge" : "wrong";
}

function batchVerdict(want: string, actual: string): Verdict {
  const [a, b] = [want, actual].map((t) => t.toUpperCase().replace(/\s/g, ""));
  if (a === b) return "right";
  return a.replace(/[^A-Z0-9]/g, "") === b.replace(/[^A-Z0-9]/g, "") ? "judge" : "wrong";
}

function dateVerdict(want: string, actual: string): Verdict {
  const [a, b] = [printedDate(want), printedDate(actual)];
  if (!a || !b) return "judge";
  if (a.year !== b.year || a.month !== b.month) return "wrong";
  if (a.day === null && b.day !== null) {
    const last = new Date(Date.UTC(b.year, b.month, 0)).getUTCDate();
    return b.day === 1 || b.day === last ? "right" : "judge";
  }
  return a.day !== null && b.day !== null && a.day !== b.day ? "wrong" : "right";
}

/** The same thing in other words. What is in no group is compared as written, and goes to a person when it differs. */
const SAME: Record<string, RegExp[]> = {
  frequency: [
    /^(?:od|qd|once (?:daily|a day)|1-0-0|0-1-0|every 24 h(?:ou)?rs?|q24h)$/,
    /^(?:bd|bid|twice (?:daily|a day)|two times (?:daily|a day)|1-0-1|every 12 h(?:ou)?rs?|q12h)$/,
    /^(?:tds|tid|thrice (?:daily|a day)|three times (?:daily|a day)|1-1-1|every 8 h(?:ou)?rs?|q8h)$/,
    /^(?:qid|qds|four times (?:daily|a day)|1-1-1-1|every 6 h(?:ou)?rs?|q6h)$/,
    /^(?:sos|prn|as (?:needed|required)|if (?:needed|required)|when (?:needed|required))$/,
    /^(?:stat|immediately|at once)$/,
  ],
  route: [
    /^(?:oral|orally|po|per oral|by mouth)$/,
    /^(?:iv|intravenous|intravenously)$/,
    /^(?:im|intramuscular|intramuscularly)$/,
    /^(?:sc|subcutaneous|subcutaneously|s\/c)$/,
    /^(?:topical|topically|local application|external use|la|e\/a)$/,
    /^(?:nasal|intranasal|nasally)$/,
    /^(?:inhalation|inhaled|by inhalation)$/,
  ],
};
function wordsVerdict(field: string, want: string, actual: string): Verdict {
  const [a, b] = [want, actual].map((t) => tidy(t).replace(/(?<!\d)\.|\.(?!\d)/g, ""));
  const group = (t: string) => (SAME[field] ?? []).findIndex((g) => g.test(t));
  if (a === b || (group(a) >= 0 && group(a) === group(b)) || same(words(a), words(b))) return "right";
  if (group(a) >= 0 && group(b) >= 0) return "wrong";
  const [m, n] = [a, b].map((t): string[] => t.match(/\d+(?:\.\d+)?/g) ?? []);
  return m.length && n.length && !same(m, n) && !SAME[field] ? "wrong" : "judge";
}

/** What the sheet says and what the app gave, field by field. Null: the app gave nothing for it. */
function fieldsOf(line: Line | null, got: Record<string, Value> | null) {
  const l = line?.label ?? {};
  const given = (f: string) => (got?.[f]?.value.trim() ? got[f] : null);
  const name = given("name");
  const composition = given("composition");
  const part = (find: (text: string) => string[], want: string): Value | null => {
    const inName = find(name?.value ?? "");
    if (inName.length) return { value: inName.join(" + "), warned: name!.warned };
    // The composition counts only for what is looked for: its amounts are not the strength of the product.
    const wanted = find(want);
    const inBoth = find(composition?.value ?? "").filter((x) => wanted.includes(x));
    return inBoth.length ? { value: inBoth.join(" + "), warned: composition!.warned } : null;
  };
  const strength = l.product_strength ?? "";
  const verdicts: [string, string, Value | null, (want: string, actual: string) => Verdict][] = [
    ["name", l.name_and_variant, name, (w, a) => (same(plainName(w), plainName(a)) ? "right" : "wrong")],
    ["strength", strength, part(amounts, strength), (w, a) => (sameSet(amounts(w), amounts(a)) ? "right" : "wrong")],
    [
      ...(["form", l.form, part(forms, l.form ?? "")] as const),
      (w, a) => (!forms(w).length ? "judge" : sameSet(forms(w), forms(a)) ? "right" : "wrong"),
    ],
    ["composition", l.composition_verbatim, composition, (_, a) => compositionVerdict(line!, a, name?.value ?? "")],
    ["manufacturer", l.manufacturer, given("manufacturer"), makerVerdict],
    ["batch", l.batch, given("batch"), batchVerdict],
    ["expiry", l.expiry, given("expiry"), dateVerdict],
    ...["dose", "route", "frequency", "duration"].map((f): (typeof verdicts)[number] => [
      f,
      l[f],
      given(f),
      (w, a) => wordsVerdict(f, w, a),
    ]),
  ];
  return verdicts;
}

function compare(photo: Photo, line: Line | null, got: Record<string, Value> | null): Item[] {
  return fieldsOf(line, got).flatMap(([field, label = "", actual, verdict]) => {
    // Part of the name as printed: "Example Duo Suspension" shows its form, whatever the form column says.
    const printed =
      (!label || label === "NOT_VISIBLE") &&
      (field === "form" ? forms : field === "strength" ? amounts : null)?.(line?.label.name_and_variant ?? "").join(
        " + ",
      );
    const want = printed || (line ? label : "NOT_VISIBLE");
    if (!want) return [];
    let mark: Mark;
    if (want === "NOT_VISIBLE") {
      if (!actual) return [];
      mark = "invented";
    } else if (MARKER.test(want)) {
      // A person could not read it either: only a value given as certain is worth a look.
      if (!actual || actual.warned) return [];
      mark = "judge";
    } else mark = actual ? verdict(want, actual.value) : "missed";
    const silent = (mark === "wrong" || mark === "invented") && !actual!.warned;
    return [
      { photo: photo.filename, line: line?.id ?? "", field, mark, silent, expected: want, actual: actual?.value ?? "" },
    ];
  });
}

export function scorePhoto(photo: Photo, reading: Reading): Scored {
  if (reading.refused) return { photo, items: [], refused: reading.refused };
  const free = new Set(reading.medicines);
  const pairs = new Map<Line, Record<string, Value>>();
  const shared = (line: Line, m: Record<string, Value>) => {
    const name = plainName(m.name?.value ?? "");
    return plainName(line.label.name_and_variant).filter((w) => name.includes(w)).length;
  };
  const agreeing = (line: Line, m: Record<string, Value>) =>
    compare(photo, line, m).filter((i) => i.mark === "right").length;
  // By name first. Then a medicine whose name was misread, with the line that agrees with it on something else.
  const alone = photo.lines.length === 1 && reading.medicines.length === 1;
  for (const score of [shared, agreeing, () => Number(alone)])
    for (;;) {
      const best = photo.lines
        .filter((l) => !pairs.has(l))
        .flatMap((line) => [...free].map((m) => ({ line, m, score: score(line, m), then: agreeing(line, m) })))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.then - a.then)[0];
      if (!best) break;
      pairs.set(best.line, best.m);
      free.delete(best.m);
    }
  const disputed = (line: Line) => /^disputed$/i.test(line.label.verification);
  return {
    photo,
    items: [
      ...photo.lines.filter((l) => !disputed(l)).flatMap((line) => compare(photo, line, pairs.get(line) ?? null)),
      ...[...free].flatMap((m) => compare(photo, null, m)),
    ],
  };
}

/** The highest rate that k errors in n values still allow (upper end of the 95% Wilson interval). */
export function upTo(k: number, n: number): number {
  const z = 1.96;
  const p = k / n;
  const half = z * Math.sqrt((p * (1 - p)) / n + z ** 2 / (4 * n ** 2));
  return (p + z ** 2 / (2 * n) + half) / (1 + z ** 2 / n);
}

export function summary(scored: Scored[], problems: string[] = []): string {
  const items = scored.flatMap((s) => s.items);
  const count = (list: Item[], ...marks: Mark[]) => list.filter((i) => marks.includes(i.mark)).length;
  const silent = (list: Item[]) => list.filter((i) => i.silent).length;
  const given = count(items, "right", "wrong", "invented");
  const refused = scored.filter((s) => s.refused);
  const out: string[] = ["# How well the photos were read", ""];
  if (problems.length)
    out.push(`## Check first: ${problems.length} in the sheets`, "", ...problems.map((p) => `- ${p}`), "");
  if (!items.length && !refused.length) return [...out, "Nothing to score."].join("\n");
  out.push(
    `- Photos: ${scored.length}. Given back as unreadable: ${refused.length}.`,
    given
      ? `- **Wrong or invented, without a warning: ${silent(items)} of ${given}** values the app gave. ` +
          `A set of this size still allows up to ${Math.round(upTo(silent(items), given) * 100)}%.`
      : "- The app gave no value that could be marked.",
    `- Wrong or invented, with a warning: ${count(items, "wrong", "invented") - silent(items)}.`,
    `- On the photo, but left out: ${count(items, "missed")}.`,
    `- For a person to judge: ${count(items, "judge")}. They are in no other number here.`,
    ...["", "## By field", ""],
    "| Field | Right | Wrong, no warning | Wrong, warned | Left out | To judge |",
    "| --- | --- | --- | --- | --- | --- |",
    ...[...new Set(items.map((i) => i.field))].map((field) => {
      const of = items.filter((i) => i.field === field);
      const wrong = count(of, "wrong", "invented");
      return `| ${field} | ${count(of, "right")} of ${of.length - count(of, "judge")} | ${silent(of)} | ${wrong - silent(of)} | ${count(of, "missed")} | ${count(of, "judge")} |`;
    }),
    ...["", "## By kind of photo", "", "| Photo | Photos | Right | Wrong, no warning | Given back |"],
    "| --- | --- | --- | --- | --- |",
    ...[...new Set(scored.flatMap((s) => s.photo.challenges))].sort().map((challenge) => {
      const some = scored.filter((s) => s.photo.challenges.includes(challenge));
      const of = some.flatMap((s) => s.items);
      return `| ${challenge} | ${some.length} | ${count(of, "right")} of ${of.length - count(of, "judge")} | ${silent(of)} | ${some.filter((s) => s.refused).length} |`;
    }),
  );
  const worst = items.filter((i) => i.silent);
  if (worst.length)
    out.push(
      ...["", "## Every wrong value without a warning", "", "| Photo | Line | Field | On the photo | The app |"],
      "| --- | --- | --- | --- | --- |",
      ...worst.map((i) =>
        [`| ${i.photo}`, i.line || "-", i.field, i.expected, `${i.actual} |`]
          .map((c) => c.replace(/\r?\n/g, " "))
          .join(" | "),
      ),
    );
  return out.join("\n");
}
