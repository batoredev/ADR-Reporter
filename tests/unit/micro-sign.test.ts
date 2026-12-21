import { describe, expect, it } from "vitest";
import { compareMedicines, findMedicineMentions, strengthOf, tidyMedicineName } from "@/lib/domain/medicines";

// Keyboards and phones write micro as U+00B5 or as the Greek letter U+03BC; both look the same on screen.
const SIGNS = { "micro sign": "\u00b5", "Greek letter": "\u03bc" };

describe("the micro sign in a strength", () => {
  for (const [name, sign] of Object.entries(SIGNS)) {
    it(`is never lost, which would turn micrograms into grams (${name})`, () => {
      const strength = strengthOf(`Thyronorm 100 ${sign}g`);
      expect(strength).toEqual(strengthOf("Thyronorm 100 mcg"));
      expect(strength).not.toEqual(strengthOf("Thyronorm 100 g"));
      expect(compareMedicines(`Thyronorm 100${sign}g`, "Thyronorm 100 mcg")).toBe(
        compareMedicines("Thyronorm 100mcg", "Thyronorm 100 mcg"),
      );
      expect(tidyMedicineName(`Thyronorm 100 ${sign}g`)).not.toMatch(/100 ?g/);
      const [found] = findMedicineMentions(`Tab Thyronorm 100 ${sign}g once daily`);
      expect(JSON.stringify(found)).not.toMatch(/100 ?g/);
      expect(JSON.stringify(found)).toContain("100");
    });
  }
});
