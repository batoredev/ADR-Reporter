import { describe, expect, it } from "vitest";
import { reactionAndStart } from "@/lib/domain/chat-answers";
import { heldToWords, type ReadValue } from "@/lib/domain/model-answers";

const anchors = { today: "2026-12-24" };

describe("a reaction told with another symptom", () => {
  it.each([
    ["fever with chills since 2 days", "fever with chills", "2026-12-22"],
    ["Itchy rash with swelling of lips on 14/10/2026", "Itchy rash with swelling of lips", "2026-10-14"],
    ["loose stools with cramps and vomiting from 09/10/2026", "loose stools with cramps and vomiting", "2026-10-09"],
    ["Pt developed giddiness with severe headache yesterday", "giddiness with severe headache", "2026-12-23"],
    ["rash all over the body with itching, since 3 days", "rash all over the body with itching", "2026-12-21"],
    [
      "breathlessness with redness of both eyes on 14/10/2026",
      "breathlessness with redness of both eyes",
      "2026-10-14",
    ],
    ["Rash with raised itchy edges since 2 days", "Rash with raised itchy edges", "2026-12-22"],
    ["heartburn with bloating and vomiting from 09/10/2026", "heartburn with bloating and vomiting", "2026-10-09"],
  ])("%s", (text, reaction, date) => expect(reactionAndStart(text, anchors)).toMatchObject({ reaction, date }));

  it.each([
    // What it came with is a medicine, known or not.
    "rash with Zorvix since 3 days",
    "rash with zorvix since 3 days",
    "rash with zorvix and itching since 3 days",
    "rash with itching with zorvix since 3 days",
    "itching with amoxicillin on 09/10/2026",
    "vomiting with the first dose on 09/10/2026",
    // Something else than a symptom, before or after it.
    "known asthmatic with rash since 2 days",
    "hypertensive with cough since 2 days",
    "came with fever on 09/10/2026",
    "patient with fever since 2 days",
    "pneumonia with fever since 2 days",
    "rash with little itching since 2 days",
    // It is over, or it was not that.
    "rash with itching gone since yesterday",
    "rash with itching better since yesterday",
    "fever with chills absent since 2 days",
    "rash with itching ruled out on 14/10/2026",
    // Denied, doubted or caused.
    "no rash with fever since 2 days",
    "denied fever with chills since 2 days",
    "fever with nil chills since 2 days",
    "possible rash with itching since 2 days",
    "fever with no chills since 2 days",
    "fever without chills since 2 days",
    "maybe fever with chills since 2 days",
    "rash with itching after Zorvix on 09/10/2026",
    "fever with chills due to malaria since 2 days",
    "fever with chills",
  ])("leaves to the full reading: %s", (text) => expect(reactionAndStart(text, anchors)).toBeNull());
});

describe("a reaction the AI left out", () => {
  const update = (field: string, value: string, sourceText: string, entity = "case"): ReadValue => ({
    entity,
    entityName: entity === "case" ? "" : "Zorvix 10",
    field,
    value,
    sourceText,
    approximate: false,
    uncertain: false,
  });
  const message = "Rash with raised itchy edges from 09/10/2026";
  const start = update("reactionStartDate", "2026-10-09", "09/10/2026");
  const held = (updates: ReadValue[], asked = ["reactionTerms", "reactionStartDate"], text = message) =>
    heldToWords(text, updates, { anchors, asked }).map((u) => [u.field, u.value, u.uncertain]);

  it("is taken from the words before the date, and marked for a look", () =>
    expect(held([start])).toEqual([
      ["reactionStartDate", "2026-10-09", false],
      ["reactionTerms", "Rash with raised itchy edges", true],
    ]));
  it("is left as the AI read it", () =>
    expect(held([update("reactionTerms", "Rash with raised itchy edges", message), start])).toEqual([
      ["reactionTerms", "Rash with raised itchy edges", false],
      ["reactionStartDate", "2026-10-09", false],
    ]));
  it("is not taken when another question was asked", () =>
    expect(held([start], ["reactionStartDate"])).toEqual([["reactionStartDate", "2026-10-09", false]]));
  it("is not taken when the AI found something else in the answer", () =>
    expect(held([start, update("medicalHistory", "itchy edges", "itchy edges")]).map(([field]) => field)).not.toContain(
      "reactionTerms",
    ));
  it("is taken when the AI gave nothing at all", () =>
    expect(held([], ["reactionTerms"])).toEqual([["reactionTerms", "Rash with raised itchy edges", true]]));
  it.each(["No rash with itching since 09/10/2026", "Rash with itching gone since 09/10/2026"])(
    "is not made of: %s",
    (text) => expect(held([], undefined, text)).toEqual([]),
  );
});
