/** Exact transcription comparison, independent of the production grouping rules.
 * Unparsed text needs adjudication. It must not receive exact-match credit.
 */
type Component = readonly [ingredient: string, strength: string | null];
function tokens(value: string): string[] {
  const normalized = value
    .normalize("NFC")
    .toLowerCase()
    .replace(/[µμ]\s*g\b/gu, "mcg")
    .replace(/(?<=\d)\s*gm\b/g, " g")
    // A symbol between digits must never turn two fragments into a larger strength.
    .replace(/[®™]/g, " ");
  return normalized.match(/\d+(?:\.\d+)?|[\p{L}\p{M}]+|[^\s]/gu) ?? [];
}

export function printedNameKey(name: string): string {
  return tokens(name).join(" ");
}

export function exactBrand(actual: string | null, expected: string) {
  const reference = printedNameKey(expected);
  return reference.length > 0 && printedNameKey(actual ?? "") === reference;
}

export function scoreComposition(actual: string | null, expected: readonly Component[]) {
  const input = tokens(actual ?? "");
  const matches = (pos: number, words: string[]) =>
    words.length > 0 && words.every((word, i) => input[pos + i] === word);
  const pairs = expected
    .map(([ingredient, strength]) => ({ name: tokens(ingredient), amount: strength ? tokens(strength) : [] }))
    .sort((a, b) => b.name.length - a.name.length || b.amount.length - a.amount.length);
  const remaining = new Set(pairs);
  let i = 0;
  let found = 0;
  let strengthsFound = 0;
  const problems: string[] = [];
  if (!pairs.length || !input.length) problems.push("no composition to compare");
  while (i < input.length) {
    const candidates = pairs.filter((p) => remaining.has(p) && matches(i, p.name));
    const pair = candidates.find((p) => matches(i + p.name.length, p.amount)) ?? candidates[0];
    if (!pair) {
      problems.push("extra or unrecognised component text");
      break;
    }
    found++;
    remaining.delete(pair);
    i += pair.name.length;
    if (pair.amount.length) {
      if (!matches(i, pair.amount) || input[i + pair.amount.length] === "/") {
        problems.push("unmatched ingredient strength or denominator");
        break;
      }
      strengthsFound++;
      i += pair.amount.length;
    }
    if (["+", ",", ";", "and", "&"].includes(input[i])) {
      i++;
      if (i === input.length) problems.push("incomplete composition");
    } else if (i < input.length) {
      problems.push("extra text or missing ingredient separator");
      break;
    }
  }
  if (remaining.size) problems.push("missing or unresolved component");
  return { found, strengthsFound, problems, exact: !problems.length };
}
