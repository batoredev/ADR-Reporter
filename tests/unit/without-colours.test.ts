import { describe, expect, it } from "vitest";
import { withoutColours } from "@/lib/domain/amounts";

// The colours of a tablet are printed with its composition. They are no ingredients of the medicine.

describe("a composition without its colours", () => {
  it.each([
    [
      "Each tablet contains Metoprolol Succinate IP 47.5 mg. Colours: Iron Oxide Yellow, Sunset Yellow",
      "Each tablet contains Metoprolol Succinate IP 47.5 mg.",
    ],
    ["Paracetamol IP 500 mg, Colour: Titanium Dioxide I.P., Iron Oxide Red", "Paracetamol IP 500 mg"],
    ["Paracetamol IP 500 mg Colour : Ponceau 4R.", "Paracetamol IP 500 mg"],
    [
      "Amoxycillin 500 mg. Approved colours used in capsule shells. Extended release",
      "Amoxycillin 500 mg. Extended release",
    ],
    ["Cefixime IP 200 mg; Excipients q.s.; Color: Quinoline Yellow Lake (E104)", "Cefixime IP 200 mg; Excipients q.s."],
    [
      "Each tablet contains Ibuprofen 400 mg. Colour: Erythrosine. Store below 30 C",
      "Each tablet contains Ibuprofen 400 mg. Store below 30 C",
    ],
  ])("%s", (label, medicine) => expect(withoutColours(label)).toBe(medicine));

  it.each([
    "Ferrous Fumarate 100 mg and Folic Acid 0.5 mg",
    "Paracetamol IP 500 mg.",
    "Fluticasone Furoate Nasal Spray IP 27.5 mcg",
    // A strength after the word: an ingredient may stand there.
    "Colour: Sunset Yellow FCF Paracetamol IP 500 mg",
    "Colourless solution of Atropine 1% w/v",
    "",
  ])("leaves the rest as it is: %s", (label) => expect(withoutColours(label)).toBe(label));

  it("leaves nothing of a text that only gives colours", () =>
    expect(withoutColours("Colours: Titanium Dioxide IP and Iron Oxide Red")).toBe(""));

  it("reads a very long label at once", () => {
    const start = performance.now();
    withoutColours(`Paracetamol 500 mg. ${"colour ".repeat(2000)}`);
    withoutColours(`Paracetamol 500 mg${" ,;(".repeat(3000)}`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
