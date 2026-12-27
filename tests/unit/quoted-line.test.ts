// The line shown beside a value read from a document is the one that speaks of it: the same date or number often also
// stands in the heading (CHAT-08).
import { describe, expect, it } from "vitest";
import { lineFor } from "@/lib/domain/evidence";
import { compactSchema, expandReading } from "@/server/ai/two-step";

describe("the line a date or number was read from", () => {
  it.each([
    ["reactionStartDate", "12/11/2026", ["Date: 12/11/2026", "c/o rash since 12/11/2026"], 1],
    ["reactionStopDate", "14/11/2026", ["Seen on 14/11/2026", "Rash subsided 14/11/2026"], 1],
    ["stopDate", "14/11/2026", ["DOD: 14/11/2026", "T. Zorvix till 14/11/2026"], 1],
    ["startDate", "12/11/2026", ["Date: 12/11/2026", "T. Zorvix 12/11/2026"], 1],
    ["weightKg", "51", ["Pt: R.K. Age/Sex: 51/F", "Wt 51 kg"], 1],
    ["ageValue", "22", ["Date: 22/06/2026", "R.K. 22 Y/M"], 1],
    // Only the heading has it: that is the line, and it is marked for a look.
    ["reactionStartDate", "12/11/2026", ["Date: 12/11/2026"], 0],
  ])("%s %s", (field, value, lines, at) => expect(lineFor(field, value, lines)).toBe(lines[at]));

  it("is the one kept with the reading", () => {
    const text = null;
    const compact = compactSchema.parse({
      documentType: "CLINICAL_NOTE",
      documentDate: "12/11/2026",
      patientName: "R.K.",
      age: "51",
      ageUnit: "YEARS",
      gender: "FEMALE",
      weightKg: "51",
      diagnosis: text,
      reaction: "rash",
      reactionStartDate: "12/11/2026",
      reactionStopDate: "14/11/2026",
      reactionDetails: text,
      reactionTreatment: text,
      medicalHistory: text,
      medicines: [],
      tests: [],
    });
    const lines = [
      "Date: 12/11/2026",
      "R.K. 51 Y/F",
      "Weight: 51 kg",
      "Rash since 12/11/2026",
      "Review 14/11/2026",
      "Rash gone 14/11/2026",
    ];
    const { patient, reaction } = expandReading(compact, lines.join("\n"));
    expect([patient.age, patient.weightKg, reaction.startDate, reaction.stopDate].map((x) => x.sourceText)).toEqual([
      lines[1],
      lines[2],
      lines[3],
      lines[5],
    ]);
  });
});
