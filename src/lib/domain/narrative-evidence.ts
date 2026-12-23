// Compare complete statements. Related lines are navigation hints only.
// Keep amounts and qualifiers in context, even when every digit occurs elsewhere.
const segments = (s: string) =>
  s
    .split(/[\r\n]+|(?<=[.!?])\s+/u)
    .map((v) => v.trim())
    .filter(Boolean);
const normalize = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").replace(/\.$/, "");
const ignore = new Set("the and was were has had for with this that patient report from".split(" "));
const terms = (s: string) =>
  new Set((s.toLowerCase().match(/[\p{L}\p{M}]{3,}/gu) ?? []).filter((word) => !ignore.has(word)));
const checks = [
  [
    "Negation or uncertainty",
    /\b(?:no|not|never|without|denied|denies|negative|absent|unknown|possible|possibly|suspected|unclear|unconfirmed|unlikely|may|might|cannot|ruled out)\b/gi,
  ],
  [
    "Timing or sequence",
    /\b(?:before|after|during|since|prior|following|earlier|later|then|hours?|days?|weeks?|months?|minutes?|started|stopped|ongoing|continued|restarted|withheld)\b/gi,
  ],
  ["Amounts, units or dates", /\d*\.\d+|\d+|[%/]|(?:mcg|[µμ]g|mg|kg|g|ml|iu|units?|puffs?|tablets?|capsules?)\b/gi],
] as const;

export function narrativeEvidence(text: string, notes: string, report: string) {
  const input = [
    ...segments(notes).map((line, i) => ({ line, source: "Notes " + (i + 1) })),
    ...report
      .split(/[\r\n]+/)
      .filter(Boolean)
      .map((line, i) => ({ line, source: "Report " + (i + 1) })),
  ];
  const statements = segments(text);
  const sources = input.slice(0, 256).map((s) => ({ ...s, terms: terms(s.line), normalized: normalize(s.line) }));
  const comparisons = statements.slice(0, 80).map((statement) => {
    const normalized = normalize(statement);
    const words = terms(statement);
    let best: (typeof sources)[number] | undefined;
    let score = 0;
    for (const s of sources) {
      if (normalized && s.normalized === normalized) {
        best = s;
        break;
      }
      let overlap = 0;
      for (const word of words) if (s.terms.has(word)) overlap++;
      if (overlap > score) {
        best = s;
        score = overlap;
      }
    }
    const flags: string[] = [];
    if (best && best.normalized !== normalized) {
      for (const [label, pattern] of checks) {
        const tokens = (s: string) => (s.match(pattern) ?? []).join(" ").toLowerCase();
        if (tokens(best.line) !== tokens(statement)) flags.push(label);
      }
    }
    if (/\b(?:caused by|due to|responsible for|caused|attributable to|induced by)\b/i.test(statement))
      flags.push("Causality wording");
    return { statement, source: best?.source, excerpt: best?.line, repeated: best?.normalized === normalized, flags };
  });
  return { comparisons, limited: input.length > sources.length || statements.length > comparisons.length };
}
