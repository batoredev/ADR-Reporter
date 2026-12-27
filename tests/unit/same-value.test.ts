import { describe, expect, it } from "vitest";
import { equivalentValues } from "@/lib/domain/report-chat";

// Two values that are "the same" are never shown to the reporter as a conflict, so a wrong yes hides one.
describe("two values of one detail", () => {
  it.each([
    ["dose", "0.5 mg", "5.0 mg"],
    ["dose", "1.5 mg", "5.1 mg"],
    ["dose", ".5 mg", "5 mg"],
    ["dose", "1.1 mg", "1 mg"],
    ["dose", "5 µg", "5 g"],
    ["dose", "10 mg/5 ml", "5 mg/10 ml"],
    ["dose", "10 mg/5 ml", "10 ml/5 mg"],
    ["dose", "1 500 mg", "1500 mg"],
    ["dose", "1  500 mg", "1500 mg"],
    ["dose", "<5 mg", ">5 mg"],
    ["dose", "1 mg morning 2 mg night", "1 mg night 2 mg morning"],
    ["dose", "1/2 tablet", "1-2 tablets"],
    ["dose", "Alpha 5 mg + Beta 10 mg", "Beta 5 mg + Alpha 10 mg"],
    ["dose", "5 \u00b5g", "5 g"],
    ["dose", "5 \u03bcg", "5 g"],
    ["dose", "5 mcg", "5 g"],
    ["dose", "5 mg", "5 g"],
    ["frequency", "1 morning 2 night", "2 morning 1 night"],
    ["dose", "1/2 tab", "2/1 tab"],
    ["dose", "2 tab 1 cap", "1 tab 2 cap"],
    ["dose", "5,000 IU", "50,000 IU"],
    ["frequency", "1-0-1", "0-1-0"],
    ["frequency", "1-0-0", "0-0-1"],
    ["frequency", "1-1-1", "1"],
    ["frequency", "2 times in 3 days", "3 times in 2 days"],
    ["batchLot", "A-100", "100-A"],
    ["batchLot", "AB 12 AB", "AB 12"],
  ])("differ: %s %s and %s", (field, a, b) => {
    expect(equivalentValues(field, a, b)).toBe(false);
    expect(equivalentValues(field, b, a)).toBe(false);
  });
  it.each([
    ["dose", "1 tab", "1 tablet"],
    ["dose", "500mg", "500 mg"],
    ["dose", "2 tabs", "2 tablets"],
    ["dose", "1 tab.", "1 Tablet"],
    ["dose", "0.5 mg", ".5 mg"],
    ["dose", "5.0 mg", "5 mg"],
    ["dose", "5 mcg", "5 µg"],
    ["dose", "5 \u00b5g", "5 \u03bcg"],
    ["dose", "1 mg morning, 2 mg night", "1mg morning 2mg night"],
    ["frequency", "1 - 0 - 1", "1-0-1"],
    ["dose", "5,000 IU", "5000 IU"],
    ["frequency", "1-0-1", "BD"],
    ["frequency", "TDS", "three times a day"],
    ["batchLot", "BN-1234", "bn 1234"],
    ["indication", "for fever", "fever"],
    ["indication", "Dx: Acute sinusitis", "acute sinusitis"],
  ])("are one: %s %s and %s", (field, a, b) => {
    expect(equivalentValues(field, a, b)).toBe(true);
    expect(equivalentValues(field, b, a)).toBe(true);
  });
});
