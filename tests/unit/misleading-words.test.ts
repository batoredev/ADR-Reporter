import { describe, expect, it } from "vitest";
import { correctedName } from "@/lib/domain/corrections";
import { ageUnitIn } from "@/lib/domain/report-chat";

// Sentences with the words of a correction or of an age that say something else.
describe("a strength the reporter mentions but does not correct", () => {
  it.each([
    // What should have been given: the patient had the 400 mg.
    "He should have been given 200 mg, not 400 mg",
    "She should have taken Cefixime 200 mg, not 400 mg",
    "The doctor prescribed 200 mg, not 400 mg, but the pharmacy gave 400 mg",
    "The wrong strength was dispensed, Cefixime 200 mg was prescribed",
    // What was given after the reaction, or at another time.
    "After the rash he was given 200 mg instead of 400 mg",
    "After the reaction it was changed to Cefixime 200 mg instead of 400 mg",
    "The doctor switched him to 200 mg instead of 400 mg",
    "Now he takes 200 mg instead of 400 mg",
    "He was restarted on Cefixime 200 mg, not 400 mg",
    "Next time he should be given 200 mg, not 400 mg",
    "Actually the doctor advised Cefixime 200 mg from tomorrow",
    "Last year he took Cefixime 200 mg, not 400 mg",
    // Not sure, or no strength at all.
    "I am not sure, it may be 200 mg, not 400 mg",
    "His sugar was 200 mg, not 400 mg",
    "Cefixime batch is 200, not 400",
  ])("keeps the 400 mg entry as it is: %s", (words) => {
    expect(correctedName(words, "Cefixime 400 mg tablet", true)).toBeNull();
  });
});

describe("the unit of an age", () => {
  it.each([
    ["She is 6, the rash came 6 days ago", "6"],
    ["Boy aged 6. Rash started 6 days back", "6"],
    ["Age 6, fever 6 days", "6"],
    ["Age 6. Took Cefixime 6 months ago", "6"],
    ["Girl aged 10 with rash 10 days after starting", "10"],
    ["Age 5, admitted 5 weeks after surgery", "5"],
    ["Age 10, 10 दिन से बुखार", "10"],
    ["6 दिन पहले दाने आए, उम्र 6", "6"],
  ])("is not taken from another number in: %s", (words, age) => expect(ageUnitIn(words, age)).toBeNull());

  it.each([
    ["6 महीने", "6", "MONTHS"],
    ["६ महीने", "6", "MONTHS"],
    ["1 year 6 months", "1", "YEARS"],
    ["10 दिवसांचे बाळ", "10", "DAYS"],
    ["6 months old, fever for 6 days", "6", "MONTHS"],
    ["6m old baby", "6", "MONTHS"],
    ["6 Mon", "6", "MONTHS"],
    ["2 varshacha mulga", "2", "YEARS"],
  ])("is read from %s", (words, age, unit) => expect(ageUnitIn(words, age)).toBe(unit));
});
