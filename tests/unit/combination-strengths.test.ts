import { describe, expect, it } from "vitest";
import { withPrintedStrength } from "@/lib/domain/amounts";
import { datesWritten, medicineDetails, nameTyped } from "@/lib/domain/chat-answers";

describe("a strength of three parts is not a date", () => {
  it.each([
    "Trivora 50/12/5 mg",
    "Telma AMH 40/5/12.5",
    "Tab Telma AMH 40/5/12.5 mg",
    "Triolmezest 20/5/12.5",
    "Glyco Trio 2/500/15 mg",
    "Fictomix 100.200.10",
    "Ecosprin AV 75/20",
  ])("%s", (name) => expect(nameTyped(name)).toBe(name));

  it.each(["Crocin 14/10/26", "Crocin 14/10/26 gel", "Crocin 14-10-2026", "14.10.2026 Crocin", "Crocin 1/2/2026"])(
    "a date is: %s",
    (text) => expect(nameTyped(text)).toBeNull(),
  );
});

describe("a combination strength in a sentence", () => {
  it.each([
    ["Telma AMH 20/5/12.5 mg started 14/10/2026", ["2026-10-14"]],
    ["Trivora 10/5/12 mg stopped", []],
    ["10/5/12.", ["2012-05-10"]],
    ["on 10/5/26 mild rash", ["2026-05-10"]],
    ["10/5/26 given Avil", ["2026-05-10"]],
    ["10/5/26 iv fluids", ["2026-05-10"]],
  ])("gives no date: %s", (text, dates) => expect(datesWritten(text)).toEqual(dates));

  it("gives no start of a medicine", () => {
    const found = (words: string) =>
      JSON.stringify(medicineDetails(words, { asked: ["dose", "frequency", "startDate"] }));
    expect(found("20/5/12.5 mg once daily")).not.toMatch(/2012/);
    expect(found("10/5/12 mg once daily")).not.toMatch(/2012/);
  });
});

describe("two readings of a pack that give each ingredient another strength", () => {
  const [one, other] = ["Norexa: Alpha 10 mg + Beta 5 mg", "Norexa: Alpha 5 mg + Beta 10 mg"];
  it("give the name no strength, in either order", () => {
    expect(withPrintedStrength("Tab Norexa", [one, other])).toBe("Tab Norexa");
    expect(withPrintedStrength("Tab Norexa", [other, one])).toBe("Tab Norexa");
  });
  it("give it when they agree", () => expect(withPrintedStrength("Tab Norexa", [one, one])).toContain("Alpha 10 mg"));
});
