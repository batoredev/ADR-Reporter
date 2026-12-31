import { describe, expect, it } from "vitest";
import { takenSaid } from "@/lib/domain/taken";
import { BOTH_TAKEN } from "@/lib/domain/report-chat";

const TWO = ["Telmisartan 40 mg tablet", "Telmisartan 80 mg tablet"];
const BATCHES = [[], ["PK77001"]];

describe("the answer to “Which one did the patient take?”", () => {
  it.each<[string[], string, string | null]>([
    [TWO, "Telmisartan 80 mg tablet", TWO[1]],
    [TWO, "telmisartan 80 mg tablet.", TWO[1]],
    [TWO, "80", TWO[1]],
    [TWO, "80mg", TWO[1]],
    [TWO, "It was the 80 mg one", TWO[1]],
    [TWO, "He took 40 mg", TWO[0]],
    [TWO, "they were taking the 40 mg one", TWO[0]],
    [TWO, "first", TWO[0]],
    [TWO, "2nd one", TWO[1]],
    [TWO, "prescribed one", TWO[0]],
    [TWO, "The one on the prescription", TWO[0]],
    [TWO, "as prescribed", TWO[0]],
    [TWO, "the strip", TWO[1]],
    [TWO, "the one in the pack", TWO[1]],
    [TWO, "batch PK77001", TWO[1]],
    [TWO, "the pack with batch no. pk77001", TWO[1]],
    [TWO, "both", BOTH_TAKEN],
    [TWO, "Both of them.", BOTH_TAKEN],
    [TWO, "She took both", BOTH_TAKEN],
    [["Metformin 500 mg", "Metformin XR 500 mg"], "XR", "Metformin XR 500 mg"],
    [["Metformin 500 mg", "Metformin XR 500 mg"], "Metformin 500 mg", "Metformin 500 mg"],
    [["Diclofenac gel", "Diclofenac 50 mg tablets"], "the tablets", "Diclofenac 50 mg tablets"],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "all", BOTH_TAKEN],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "third", "Dolo 1000"],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "all of them", BOTH_TAKEN],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "all three", BOTH_TAKEN],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "500", "Dolo 500"],
    [TWO, "all two", BOTH_TAKEN],
    // Nothing that leaves a doubt is taken for an answer.
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "the pack", null],
    // Which two of the three?
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "both", null],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "both of them", null],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "all two", null],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "different", null],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "500 mg?", null],
    [["Dolo 650", "Dolo 500", "Dolo 1000"], "the second?", null],
    [TWO, "all three", null],
    [TWO, "different", null],
    [TWO, "both?", null],
    [TWO, "80 mg?", null],
    [TWO, "batch PK77001?", null],
    [TWO, "same", null],
    [TWO, "yes", null],
    [TWO, "no", null],
    [TWO, "one", null],
    [TWO, "telmisartan", null],
    [TWO, "120 mg", null],
    [TWO, "not the 80", null],
    [TWO, "40 or 80", null],
    [TWO, "40, then 80", null],
    [TWO, "maybe 80", null],
    [TWO, "PK77", null],
    [TWO, "", null],
    [["Metformin 500 mg", "Metformin XR 500 mg"], "500 mg", null],
  ])("%o: “%s” is %s", (names, said, taken) => {
    const batches = names === TWO ? BATCHES : names.map(() => []);
    expect(takenSaid(said, names, batches)).toBe(taken);
  });

  it.each<[string, string | null]>([
    ["the one I typed", TWO[0]],
    ["The one that I wrote.", TWO[0]],
    ["what I typed", TWO[0]],
    ["as I entered", TWO[0]],
    ["the one in the report", TWO[0]],
    ["the pack", TWO[1]],
    ["the one on the box", TWO[1]],
    ["He took the 80 mg one", TWO[1]],
    ["both", BOTH_TAKEN],
    // Nobody prescribed what the reporter typed.
    ["the prescribed one", null],
    ["as prescribed", null],
    ["the one on the prescription", null],
    ["not the one I typed", null],
    ["the one I typed?", null],
  ])("for a name that the reporter typed: “%s” is %s", (said, taken) => {
    expect(takenSaid(said, TWO, BATCHES, "REPORT")).toBe(taken);
  });

  it("knows a prescribed one only when one of the two is from a prescription", () => {
    for (const said of ["the prescribed one", "as prescribed", "the one on the prescription"]) {
      expect(takenSaid(said, TWO, BATCHES, "PRESCRIPTION")).toBe(TWO[0]);
      expect(takenSaid(said, TWO, BATCHES, "PAPER")).toBe(null);
    }
    expect(takenSaid("the pack", TWO, BATCHES, "PAPER")).toBe(TWO[1]);
    expect(takenSaid("both", TWO, BATCHES, "PAPER")).toBe(BOTH_TAKEN);
  });
});
