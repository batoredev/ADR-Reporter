import { describe, expect, it } from "vitest";
import { ageUnitIn, needsEvidenceCheck } from "@/lib/domain/report-chat";

// The unit of an age is the one written after it. "6 महीने" saved as 6 years makes a baby a schoolchild.
describe("the unit written after an age", () => {
  it.each([
    ["6 months old", "6", "MONTHS"],
    ["The patient is 6 महीने old", "6", "MONTHS"],
    ["6 महिने", "6", "MONTHS"],
    ["६ महीने", "6", "MONTHS"],
    ["6 mahine ka bachcha", "6", "MONTHS"],
    ["34 साल", "34", "YEARS"],
    ["34 वर्षे", "34", "YEARS"],
    ["34Y/F", "34", "YEARS"],
    ["34 yrs", "34", "YEARS"],
    ["10 दिन", "10", "DAYS"],
    ["10 दिवस", "10", "DAYS"],
    ["3 हफ्ते", "3", "WEEKS"],
    ["3 आठवडे", "3", "WEEKS"],
    ["3 wks", "3", "WEEKS"],
    ["೬ ತಿಂಗಳು", "6", "MONTHS"],
    ["6m old baby", "6", "MONTHS"],
    ["6 Mon/F", "6", "MONTHS"],
    ["2 varshacha mulga", "2", "YEARS"],
    ["6 months of age, fever for 6 days", "6", "MONTHS"],
    ["a 6 year old, rash 6 days after starting", "6", "YEARS"],
  ])("%s", (text, age, unit) => expect(ageUnitIn(text, age)).toBe(unit));

  it.each([
    ["6", "6"],
    ["34/F", "34"],
    ["34 M", "34"],
    ["34 male", "34"],
    ["age 6, fever for 6 days", "6"],
    ["rash since 6 days", "6"],
    ["She is 6, the rash came 6 days ago", "6"],
    ["Girl aged 10 with rash 10 days after starting", "10"],
    ["Boy aged 6. Rash started 6 days back", "6"],
    ["rash 6 days ago", "6"],
    ["6 days of fever", "6"],
    ["16 months", "6"],
    ["6 years or 6 months", "6"],
    ["34 डॉक्टर", "34"],
  ])("is not told by %s", (text, age) => expect(ageUnitIn(text, age)).toBeNull());

  it("backs the unit read from a photo only when the words say it", () => {
    expect(needsEvidenceCheck("ageUnit", "MONTHS", "6 महीने")).toBe(false);
    expect(needsEvidenceCheck("ageUnit", "YEARS", "6 महीने")).toBe(true);
    expect(needsEvidenceCheck("ageUnit", "YEARS", "34Y/F")).toBe(false);
  });
});
