import { describe, expect, it } from "vitest";
import { namedWith } from "@/lib/domain/chat-answers";

describe("the medicine that a detail stands with", () => {
  it.each([
    ["Crocin 500 twice daily, not Crocin 650", "twice daily", "Crocin 500"],
    ["He took Crocin 650 and Crocin 500 twice daily", "twice daily", "Crocin 500"],
    ["Not Crocin 650, Crocin 500 twice daily", "twice daily", "Crocin 500"],
    ["Twice daily Crocin 500", "twice daily", "Crocin 500"],
    ["Crocin 650 once daily, then Crocin 500 twice daily", "once daily", "Crocin 650"],
    ["Crocin 650 was stopped. Crocin 500 twice daily.", "twice daily", "Crocin 500"],
  ])("%s", (message, quote, name) => {
    expect(namedWith(message, quote)[0]).toMatchObject({ name, denied: false });
  });

  it("is a denied one only when no other is named", () => {
    expect(namedWith("The patient did not take Crocin 500 twice daily", "twice daily")).toMatchObject([
      { denied: true },
    ]);
  });

  it.each([
    ["Crocin 650 once daily and Crocin 500 once daily", "once daily"],
    ["Twice daily Crocin 650 and twice daily Crocin 500", "twice daily"],
  ])("may be either of two that have the same: %s", (message, quote) => {
    expect(new Set(namedWith(message, quote).map((n) => n.name))).toEqual(new Set(["Crocin 650", "Crocin 500"]));
  });

  it("may be the one named right after it", () => {
    const names = namedWith("Twice daily Crocin 650 and once daily Crocin 500", "once daily").map((n) => n.name);
    expect(names).toContain("Crocin 500");
  });

  it("knows a brand that is on no list from the report", () => {
    expect(namedWith("Zorvix 80 twice daily", "twice daily", ["Zorvix 40"])[0]?.name).toBe("Zorvix 80");
  });

  it("is none when the sentence names none", () => {
    expect(namedWith("1 tablet twice daily", "twice daily")).toEqual([]);
    expect(namedWith("Crocin 500 was taken. Twice daily.", "twice daily")).toEqual([]);
    expect(namedWith("Crocin 500", "")).toEqual([]);
  });
});
