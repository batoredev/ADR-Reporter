import { describe, expect, it } from "vitest";
import { courseNamed, placeNamed } from "@/lib/domain/chat-answers";

describe("a choice typed instead of tapped", () => {
  it.each([
    ["the first one", 0],
    ["1st", 0],
    ["Second", 1],
    ["it's the 2nd option.", 1],
    ["third medicine", 2],
    ["first day", null],
    ["on the second day", null],
    ["2", null],
  ])("“%s” is choice %s", (text, place) => expect(placeNamed(text)).toBe(place));

  const courses = [
    { dose: "1 tab", frequency: "Once daily" },
    { dose: "2 tab", frequency: "Twice daily" },
  ];
  it.each([
    ["2 tabs BD", 1],
    ["2 tab, twice a day", 1],
    ["BD", 1],
    ["1-0-1", 1],
    ["1 tablet", 0],
    ["he took one tablet daily", 0],
    ["the second", 1],
    // Neither paper says this, so it is the reporter's own statement, read in full.
    ["2 tab once daily", null],
    ["2 tab thrice daily", null],
    ["3 tab", null],
    ["not twice daily", null],
    ["twice daily?", null],
    ["both", null],
    ["twice daily for 5 days", null],
    ["the third one", null],
    ["", null],
  ])("“%s” is course %s", (text, course) => expect(courseNamed(text, courses)).toBe(course));

  it("does not choose when both papers have what was typed", () => {
    expect(courseNamed("1 tab", [courses[0], { dose: "1 tab", frequency: "Twice daily" }])).toBeNull();
    expect(courseNamed("twice daily", [{ frequency: "Once daily" }, { frequency: "BD" }])).toBe(1);
  });
});
