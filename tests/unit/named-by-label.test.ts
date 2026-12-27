import { describe, expect, it } from "vitest";
import { namedByLabel } from "@/lib/domain/amounts";
import { NAME_LENGTH } from "@/lib/domain/long-text";
import { packDifference } from "@/lib/domain/medicines";

// A pack with the prescription's name is named by its label. The form takes 200 characters: a longer name was refused,
// and with it everything else that the photos showed.

const NAME = "Metoprolol 50 mg tablet";
const named = (label: string, name = NAME) =>
  namedByLabel(name, label, (part) => Boolean(packDifference(name, { name, composition: part })));
const FILLER = "in a base of microcrystalline cellulose and lactose with magnesium stearate and purified talc ".repeat(
  3,
);

describe("a pack named by its label", () => {
  it("gives a short label as it is printed", () => {
    expect(named("Metoprolol Extended Release Tablets IP 50 mg")).toBe(
      "Metoprolol 50 mg tablet (Metoprolol Extended Release Tablets IP 50 mg)",
    );
  });

  it("leaves out the colours and excipients of a long one first", () => {
    const label = `Metoprolol Extended Release Tablets IP 50 mg. Each tablet contains Metoprolol Succinate IP 47.5 mg, excipients q.s., colours: ${"Titanium Dioxide IP, ".repeat(6)}`;
    expect(named(label)).toBe(
      "Metoprolol 50 mg tablet (Metoprolol Extended Release Tablets IP 50 mg. Each tablet contains Metoprolol Succinate IP 47.5 mg)",
    );
  });

  it.each([
    ["at the start", `Extended release tablets. Each contains Metoprolol Succinate IP 47.5 mg ${FILLER}`],
    ["in the middle", `Metoprolol Succinate IP 47.5 mg ${FILLER.slice(0, 180)} extended release tablets ${FILLER}`],
    ["at the end", `Metoprolol Succinate IP 47.5 mg ${FILLER} extended release tablets`],
    ["after the colours", `Metoprolol 50 mg. Colours: ${"Titanium Dioxide IP, ".repeat(9)} Extended Release Tablets`],
  ])("keeps the words that show the difference %s", (_, label) => {
    const name = named(label);
    expect(label.length).toBeGreaterThan(NAME_LENGTH);
    expect(name.length).toBeLessThanOrEqual(NAME_LENGTH);
    expect(name).toMatch(/^Metoprolol 50 mg tablet \(.*extended release/i);
    expect(name).toMatch(/Metoprolol/);
    expect(packDifference(NAME, { name })).not.toBeNull();
  });

  it("never ends with half a word, a number without its unit or an open bracket", () => {
    for (let extra = 0; extra < 60; extra++) {
      const label = `Extended release tablets ${"x".repeat(extra)} contain (Metoprolol Succinate IP 47.5 mg) ${"and Lactose 12.5 mg (as dried) ".repeat(9)}`;
      const name = named(label);
      expect(name.length).toBeLessThanOrEqual(NAME_LENGTH);
      const inside = name.slice(NAME.length + 2, -1).replace(/…$/, "");
      expect(label.startsWith(inside.replace(/\(/g, "").slice(0, 24))).toBe(true);
      expect(inside).not.toMatch(/[\d.,(]$/);
      expect((name.match(/\(/g) ?? []).length).toBe((name.match(/\)/g) ?? []).length);
      const last = inside.split(/\s+/).at(-1)!;
      expect(label.replace(/[()]/g, "").split(/\s+/)).toContain(last.replace(/[()]/g, ""));
    }
  });

  it("stays within the form for a very long name", () => {
    for (const length of [150, 170, 196, 200, 260])
      expect(named(`Extended Release ${FILLER}`, `Metoprolol ${"a".repeat(length - 11)}`).length).toBeLessThanOrEqual(
        NAME_LENGTH,
      );
  });
});
