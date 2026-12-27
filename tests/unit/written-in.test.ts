import { describe, expect, it } from "vitest";
import { writtenIn } from "@/lib/domain/report-chat";

// What found no place in the form is listed until the reporter has written it in Additional information.
describe("a medicine written in a text", () => {
  it.each([
    ["Also took Clopidogrel.", "Clopidogrel"],
    ["clopidogrel 75 mg and warfarin", "Clopidogrel"],
    ["Examplex Plus, Examplex", "Examplex"],
    ["Metformin tablets for years", "Metformin"],
    ["took Examplex 10 (one strip)", "Examplex 10"],
    ["Examplex Plus daily", "Examplex Plus"],
    ["साथ में क्रोसिन ली", "क्रोसिन"],
  ])("%s: %s", (text, name) => expect(writtenIn(text, name)).toBe(true));
  it.each([
    ["Examplex Plus daily", "Examplex"],
    ["Examplex-D daily", "Examplex"],
    ["Examplex D daily", "Examplex"],
    ["Examplex 100", "Examplex 10"],
    ["Examplex 10.5", "Examplex 10"],
    ["Metformin XR 500", "Metformin"],
    ["Metformin sustained release", "Metformin"],
    ["Neoexamplex", "Examplex"],
    ["", "Examplex"],
    ["anything", ""],
  ])("%s: not %s", (text, name) => expect(writtenIn(text, name)).toBe(false));
});
