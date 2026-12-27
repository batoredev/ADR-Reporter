import { describe, expect, it, vi } from "vitest";
import { wholeDose } from "@/lib/domain/amounts";
import { medicineDetails } from "@/lib/domain/chat-answers";
import { equivalentValues, needsEvidenceCheck } from "@/lib/domain/report-chat";
import { reviseReading, type CompactReading } from "@/server/ai/two-step";

vi.mock("server-only", () => ({}));

// A part of an amount is another dose: "1 / 2 tablet" is no "2 tablet". What cannot be read whole is left to the
// reading of the whole answer.
describe("the dose in an answer", () => {
  it.each([
    ["1 / 2 tablet daily", "1/2 tablet"],
    ["1/2 tablet OD", "1/2 tablet"],
    ["1 /2 tablet OD", "1/2 tablet"],
    ["2 1/2 tablets daily", "2 1/2 tablets"],
    ["1 1 / 2 tablet daily", "1 1/2 tablet"],
    ["½ tablet daily", "½ tablet"],
    ["1½ tablets daily", "1½ tablets"],
    ["1 - 2 tablets daily", "1 - 2 tablets"],
    ["1-2 tablets daily", "1-2 tablets"],
    ["1 to 2 tablets daily", "1 to 2 tablets"],
    ["one and a half tablets daily", "one and a half tablets"],
    ["1 and half tablets daily", "1 and half tablets"],
    ["half a tablet daily", "half a tablet"],
    ["half tablet daily", "half tablet"],
    ["5,000 units daily", "5,000 units"],
    ["1,00,000 IU weekly", "1,00,000 IU"],
    ["0.5 ml daily", "0.5 ml"],
    ["2.5 mg OD from 20/11/2026", "2.5 mg"],
    ["500 mg twice daily", "500 mg"],
    ["fever, 2 tablets daily", "2 tablets"],
    ["Dolo 650 1 tablet daily", "1 tablet"],
    ["1 tablet 1-0-1", "1 tablet"],
    ["four tablets daily", "four tablets"],
    ["four and a half tablets daily", "four and a half tablets"],
    ["four to two tablets daily", "four to two tablets"],
    ["Dolo 650 1 / 2 tablet daily", "1/2 tablet"],
    ["Dolo 650 1 1/2 tablet daily", "1 1/2 tablet"],
  ])("%s: %s", (said, dose) => {
    expect(medicineDetails(said).found.dose?.value).toBe(dose);
  });

  it.each([
    "10 1/2 ml daily",
    "1 or 2 tablets daily",
    "one or two puffs daily",
    "2 x 500 mg daily",
    "1+1/2 tablets daily",
    "0,5 mg daily",
    ".5 mg daily",
    "3/ 14 tablets daily",
    "1.000.000 units daily",
  ])("is not a part of it: %s", (said) => {
    expect(medicineDetails(said).found.dose).toBeUndefined();
  });

  it("is quoted as it was written", () => {
    expect(medicineDetails("1 / 2 tablet daily").found.dose?.quote).toBe("1 / 2 tablet");
  });

  it.each([
    ["½ tablet", "1/2 tablet", true],
    ["1½ tablets", "1 1/2 tablet", true],
    ["½ tablet", "2 tablet", false],
    ["1½ tablets", "1/2 tablet", false],
    ["1 / 2 tablet", "1/2 tablet", true],
  ])("%s and %s are one dose: %s", (a, b, same) => {
    expect(equivalentValues("dose", a, b)).toBe(same);
    expect(equivalentValues("dose", b, a)).toBe(same);
  });
});

describe("a dose the AI read", () => {
  it.each([
    ["2 tablet", "1 / 2 tablet daily", true],
    ["2 tablets", "1-2 tablets daily", true],
    ["1/2 tablet", "2 1/2 tablets daily", true],
    ["1/2 tablet", "1 / 2 tablet daily", false],
    ["1-2 tablets", "1 to 2 tablets daily", false],
    ["2 1/2 tablets", "2½ tablets daily", false],
    ["1 tablet", "T. Dolo 650 1 tab 1-0-1", false],
    ["2 tablets", "2 mg, 1/2 tablet daily", true],
    ["2 tablets", "Dolo 650 1 / 2 tablet daily", true],
    ["2 tablets", "1 or 2 tablets daily", true],
    ["2 mg", "2 mg, 1/2 tablet daily", false],
    ["5 ml", "Syp Calpol 250 mg/5 ml, 5 ml TDS", false],
    ["500 mg", "Tab Mox 500 mg 1-0-1", false],
  ])("%s from %s has to be checked: %s", (dose, quote, check) => {
    expect(needsEvidenceCheck("dose", dose, quote)).toBe(check);
  });
});

describe("a dose of which the AI read only a part", () => {
  it.each([
    ["2 tablet", "1 / 2 tablet BD", "1/2 tablet"],
    ["2 tablets", "1-2 tablets daily", "1-2 tablets"],
    ["1/2 tablet", "2 1/2 tablets daily", "2 1/2 tablets"],
    ["half tablet", "one and a half tablets daily", "one and a half tablets"],
    ["2 tablets", "2 mg, 1/2 tablet daily", "1/2 tablet"],
  ])("%s from %s is %s", (dose, quote, whole) => expect(wholeDose(dose, quote)).toBe(whole));
  it.each([
    ["is whole", "1 tablet", "1 tablet BD"],
    ["could be of two amounts", "2 tablets", "1/2 tablet, then 1-2 tablets"],
    ["has another unit", "2 ml", "1/2 tablet"],
    ["has no unit", "2", "1/2 tablet"],
  ])("stays when it %s", (_, dose, quote) => expect(wholeDose(dose, quote)).toBe(dose));
});

describe("the dose written under a medicine on a prescription", () => {
  const nothing = Object.fromEntries(
    ["documentDate", "patientName", "age", "ageUnit", "gender", "weightKg", "diagnosis", "reaction"]
      .concat(["reactionStartDate", "reactionStopDate", "reactionDetails", "reactionTreatment", "medicalHistory"])
      .map((k) => [k, null]),
  );
  const unread = Object.fromEntries(
    ["composition", "dose", "route", "frequency", "duration", "indication", "startDate", "stopDate"]
      .concat(["manufacturer", "batchLot", "expiryDate"])
      .map((k) => [k, null]),
  );
  const doseUnder = (line: string) =>
    reviseReading(
      {
        ...nothing,
        documentType: "PRESCRIPTION",
        tests: [],
        medicines: [{ ...unread, name: "Tab Dolo 650" }],
      } as unknown as CompactReading,
      `Rx\nTab Dolo 650\n${line}`,
    ).medicines[0].dose;
  it.each([
    ["1 / 2 tab OD", "1 / 2 tab"],
    ["1 1/2 tab OD", "1 1/2 tab"],
    ["one and half tab OD", "one and half tab"],
    ["1-2 tabs OD", "1-2 tabs"],
    ["2 tabs OD", "2 tabs"],
    ["10 1/2 tab OD", null],
  ])("%s: %s", (line, dose) => {
    expect(doseUnder(line)).toBe(dose);
  });
});
