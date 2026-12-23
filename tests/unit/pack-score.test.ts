import { describe, expect, it } from "vitest";
import { exactBrand, scoreComposition } from "../../scripts/pack-score";

const components = [
  ["Alpha", "500 mg"],
  ["Beta", "125 mg"],
] as const;
describe("strict product benchmark", () => {
  it("keeps brand suffixes and quantities", () => {
    expect(exactBrand("TestMed XR", "TestMed")).toBe(false);
    expect(exactBrand("TestMed 650", "TestMed 65")).toBe(false);
    expect(exactBrand("TestMed 6®50", "TestMed 650")).toBe(false);
    expect(exactBrand(" TestMed® ", "testmed")).toBe(true);
  });
  it.each([
    "Alpha 125 mg + Beta 500 mg",
    "Alpha 500 mg + Beta 125 mg + Gamma 5 mg",
    "Alpha 500 mg/5 mL + Beta 125 mg",
    "Alpha 500 mg",
    "Alpha 500 mcg + Beta 125 mg",
    "AlphaX 500 mg + Beta 125 mg",
    "Alpha 500 mg + Beta 125 mg + Beta 125 mg",
    "Alpha 500 mg + Beta 125 mg/mL",
    "Alpha 500 mg + Beta 125 mg +",
    "Alpha 5™00 mg + Beta 125 mg",
    "Alpha 500 mg Beta 125 mg",
    "Alpha 500 mg / + Beta 125 mg",
  ])("withholds exact credit for %s", (reading) => {
    expect(scoreComposition(reading, components).exact).toBe(false);
  });
  it("does not award an exact match to an empty reading and reference", () => {
    expect(scoreComposition(null, []).exact).toBe(false);
  });
  it("can reorder complete pairs and normalize micrograms without changing the printed denominator", () => {
    expect(scoreComposition("Beta 125mg; Alpha 500 mg", components).exact).toBe(true);
    expect(scoreComposition("A 12 µg/1 mL", [["A", "12 mcg/1 mL"]]).exact).toBe(true);
    expect(scoreComposition("A 12 µg/1 mL", [["A", "12 mcg/mL"]]).exact).toBe(false);
    expect(scoreComposition("A 12 µg/10 mL", [["A", "12 mcg/mL"]]).exact).toBe(false);
    expect(scoreComposition("A 250 mg/10 mL", [["A", "125 mg/5 mL"]]).exact).toBe(false);
  });
});
