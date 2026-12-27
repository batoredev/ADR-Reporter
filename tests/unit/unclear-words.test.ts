import { describe, expect, it } from "vitest";
import { doubtedIn, eitherNamed } from "@/lib/domain/chat-answers";
import { optionInWords } from "@/lib/domain/report-chat";

// Words that leave something open. What they say is never made more certain than it was said.

describe("an option the words do not say", () => {
  it.each([
    ["outcome", "RECOVERED", "he is a bit better", "RECOVERING"],
    ["outcome", "RECOVERED", "rash is mostly gone", "RECOVERING"],
    ["outcome", "RECOVERED", "almost fully recovered", "RECOVERING"],
    ["outcome", "RECOVERED", "not better", "NOT_RECOVERED"],
    ["outcome", "RECOVERING", "she died on Monday", "FATAL"],
    ["actionTaken", "DRUG_WITHDRAWN", "we reduced it", "DOSE_REDUCED"],
  ])("%s %s from '%s' is %s", (field, value, words, right) => expect(optionInWords(field, value, words)).toBe(right));

  it.each([
    ["outcome", "RECOVERED", "fully recovered"],
    ["outcome", "RECOVERING", "he is better"],
    // Two options fit, or none: the reading stays and is shown for a look.
    ["outcome", "RECOVERED", "still weak but improving"],
    ["outcome", "RECOVERED", "went home"],
    ["actionTaken", "DRUG_WITHDRAWN", "stopped it"],
    ["dose", "1 tablet", "he is better"],
  ])("leaves %s %s from '%s'", (field, value, words) => expect(optionInWords(field, value, words)).toBeNull());
});

describe("one of several", () => {
  const offered = ["T. Amoxicillin 500", "Ibuprofen 400", "T. Cetirizine 10"];
  it.each([
    "either amoxicillin or ibuprofen",
    "Amoxicillin or ibuprofen",
    "could be ibuprofen or amoxicillin.",
    "amoxicillin/ibuprofen",
    "maybe amoxicillin or maybe ibuprofen",
  ])("%s", (words) => expect(eitherNamed(words, offered)).toEqual(offered.slice(0, 2)));
  it.each([
    "amoxicillin",
    "amoxicillin and ibuprofen",
    "amoxicillin, ibuprofen",
    "not amoxicillin or ibuprofen",
    "amoxicillin or something else",
    "amoxicillin or amoxicillin",
  ])("is not said by: %s", (words) => expect(eitherNamed(words, offered)).toBeNull());
});

describe("a doubt", () => {
  it.each([
    ["I think he recovered", "he recovered"],
    ["He recovered, not sure", "He recovered"],
    ["maybe 2 tablets", "2 tablets"],
    ["Rash since Monday. It was probably 500 mg.", "500 mg"],
    ["200 mg?", "200 mg"],
  ])("%s", (message, quote) => expect(doubtedIn(message, quote)).toBe(true));
  it.each([
    ["He recovered", "He recovered"],
    ["Rash since Monday, probably. He took 500 mg.", "500 mg"],
    ["He recovered, not sure when", "He recovered"],
    ["Why? He recovered", "He recovered"],
    ["surely 2 tablets", "2 tablets"],
  ])("none: %s", (message, quote) => expect(doubtedIn(message, quote)).toBe(false));
});
