import { expect, it } from "vitest";
import { narrativeEvidence } from "@/lib/domain/narrative-evidence";
import { unsupportedDetails } from "@/lib/domain/narrative";

it.each([
  ["No fever.", "Fever.", "Negation or uncertainty"],
  ["Rash before treatment.", "Rash after treatment.", "Timing or sequence"],
  ["Alpha 10 mg.", "Alpha 10 mcg.", "Amounts, units or dates"],
  ["Alpha 125 mg/5 mL.", "Alpha 125 mg/mL.", "Amounts, units or dates"],
  ["Rash was observed.", "Rash caused by Alpha.", "Causality wording"],
])("flags a changed statement from %s to %s", (notes, draft, flag) => {
  const result = narrativeEvidence(draft, notes, "");
  expect(result.comparisons[0]).toMatchObject({
    excerpt: notes,
    repeated: false,
    flags: expect.arrayContaining([flag]),
  });
});
it("preserves decimals, precision and unmatched statements", () => {
  expect(unsupportedDetails("Dose .5 mg and 9007199254740993", ["Dose 5 mg and 9007199254740992"])).toEqual([
    ".5",
    "9007199254740993",
  ]);
  const result = narrativeEvidence("No fever. Alpha 0.5 mg. New symptom.", "No fever. Alpha 0.5 mg.", "");
  expect(result.comparisons.map((r) => r.repeated)).toEqual([true, true, false]);
  expect(result.comparisons[2].source).toBeUndefined();
  expect(narrativeEvidence("Alpha. ".repeat(1000), "", "").limited).toBe(true);
});
