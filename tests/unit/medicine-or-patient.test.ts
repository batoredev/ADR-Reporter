import { describe, expect, it } from "vitest";
import { nameAfterWas, nameInFull, strengthAdded } from "@/lib/domain/chat-answers";
import { hidePatientName, onlyPatientWords, parsePatientLine, patientLead } from "@/lib/domain/patient-line";

// "Zorvix M" is a medicine and "Ravi M" a man: both are one word and a letter. The names of medicines are invented.

const now = new Date("2026-12-26T10:00:00Z");

describe("a medicine whose name ends in M or F", () => {
  const wanted = (text: string) => hidePatientName(text, false, { wanted: true });
  it.each([
    "Zorvix M",
    "zorvix m",
    "Zorvix-M",
    "Zorvix F",
    "Zorvix Forte M",
    "Zorvix M 50",
    "Zorvix M 1 tab BD",
    "Zorvix M 5 days",
    "Zorvix M batch AB123",
    "Quenlor M, Mibrant F",
  ])("keeps its name where a medicine is asked for: %s", (text) => expect(wanted(text)).toBe(text));

  it.each([
    "Zorvix M 0.2/500",
    "Zorvix M 40/12.5",
    "Zorvix-M 500 mg tablet",
    "Zorvix M (50 mg)",
    "Zorvix M 850",
    "Zorvix M 1000",
  ])("is told by its strength, whatever is asked: %s", (text) => {
    for (const asked of [false, true]) expect(hidePatientName(text, asked)).toBe(text);
    expect(parsePatientLine(text, now)).toEqual({});
    expect(onlyPatientWords(text)).toBe(false);
    expect(patientLead(text, now)).toEqual({ details: {}, end: 0 });
  });

  it("is known when the report or a photo has it", () => {
    const known = ["Tab. Zorvix M 0.2/500"];
    for (const text of ["Zorvix M", "Zorvix M 50", "Zorvix M was stopped", "Zorvix M 1 tab BD"]) {
      expect(hidePatientName(text, true, { known }), text).toBe(text);
      expect(patientLead(text, now, known), text).toEqual({ details: {}, end: 0 });
      expect(onlyPatientWords(text, known), text).toBe(false);
    }
    // A patient with the name of a medicine in the report.
    expect(hidePatientName("Krishna 34 M", true, { known: ["Krishna Tulsi drops"] })).toBe("K. 34 M");
  });
});

describe("a medicine of several words with its strength", () => {
  const texts = ["quelmar forte 40", "Quelmar Trio 40", "the quelmar gold 40", "quelmar sr 40"];
  it.each([...texts, "Quelmar Nova 40", "I think quelmar 40", "probably quelmar 40"])(
    "keeps its name where a medicine is asked for: %s",
    (text) => expect(hidePatientName(text, false, { wanted: true })).toBe(text),
  );
  it.each(texts)("keeps it in any message: %s", (text) => expect(hidePatientName(text)).toBe(text));
  it("keeps the name of a medicine in the report", () => {
    expect(hidePatientName("Nova Quelmar 40", false, { known: ["Tab. Quelmar 20"] })).toBe("Nova Quelmar 40");
    expect(hidePatientName("I think quelmar 40", false, { known: ["Quelmar 20"] })).toBe("I think quelmar 40");
  });
  it.each(["Nova Velmaron 40", "Ravi Kumar 34", "I think Ravi Kumar 34"])(
    "is told from a patient only by the question, the report or such a word: %s",
    (text) => expect(hidePatientName(text)).not.toMatch(/Velmaron|Kumar/),
  );
  it.each([
    ["Ravi Kumar 34 M", "R.K. 34 M"],
    ["Ravi Kumar 34 years", "R.K. 34 years"],
    ["Mrs Lakshmi Devi 60", "Mrs L.D. 60"],
    ["Mr Ravi Kumar 34", "Mr R.K. 34"],
  ])("is no patient, whose name is hidden there too: %s", (text, hidden) =>
    expect(hidePatientName(text, false, { wanted: true })).toBe(hidden),
  );
  it.each(["Ravi Kumar 34", "Maria La 34"])("is never seen where the patient is asked for: %s", (text) =>
    expect(hidePatientName(text, true)).not.toContain(text.split(" ")[0]),
  );
});

describe("a patient", () => {
  it.each([
    ["Ravi M", "R. M"],
    ["Ravi M 34", "R. M 34"],
    ["Ravi 34 M", "R. 34 M"],
    ["Ravi M 3/12", "R. M 3/12"],
    ["Ravi M 6/52", "R. M 6/52"],
    ["Ravi M 12/03/1990", "R. M 12/03/1990"],
    ["Ravi M 1958", "R. M 1958"],
    ["Ravi M 60 kg", "R. M 60 kg"],
    ["Rohan M 2500 g", "R. M 2500 g"],
    ["Ravi Kumar M", "R.K. M"],
  ])("still becomes initials: %s", (text, hidden) => {
    expect(hidePatientName(text, true)).toBe(hidden);
    expect(hidePatientName(text, false, { known: ["Zorvix M"] })).toBe(hidden);
    expect(parsePatientLine(text, now).gender).toBe("MALE");
  });
  it.each([
    ["Ravi M 34 yrs", "R. M 34 yrs"],
    ["Ravi M, 34", "R. M, 34"],
    ["Ravi 34 M", "R. 34 M"],
    ["Ravi M 1958", "R. M 1958"],
    ["Ravi M 60 kg", "R. M 60 kg"],
    ["Ravi Kumar M", "R.K. M"],
    ["Mr Ravi M", "Mr R. M"],
    ["Patient Ravi M", "Patient R. M"],
    ["Ravi Kumar 34 M took Zorvix M", "R.K. 34 M took Zorvix M"],
  ])("becomes initials also where a medicine is asked for: %s", (text, hidden) =>
    expect(hidePatientName(text, false, { wanted: true })).toBe(hidden),
  );
});

describe("a name that was read without its strength", () => {
  it.each([
    ["Zorvix 40/12.5", "Zorvix 40/12.5"],
    ["Zorvix M 0.2/500", "Zorvix M 0.2/500"],
    ["It was Zorvix M 0.2/500", "Zorvix M 0.2/500"],
    ["I think it was the Zorvix 500", "Zorvix 500"],
    ["Zorvix 125 mg/5 ml syrup", "Zorvix 125 mg/5 ml syrup"],
    ["Tab Zorvix 500", "Zorvix 500"],
    ["T. Zorvix 500 BD", "Zorvix 500"],
    ["Zorvix 500 mg 1 tab BD", "Zorvix 500 mg"],
    ["Zorvix 500 mg three times a day", "Zorvix 500 mg"],
    ["Zorvix 500, for fever", "Zorvix 500"],
    ["Zorvix forte tablet", "Zorvix forte tablet"],
  ])("is completed from what was typed: %s", (text, full) => expect(nameInFull(text, "Zorvix")).toBe(full));

  it.each([
    "Zorvix",
    "Zorvix 1 tab BD",
    "Zorvix 1/2 tab",
    "Zorvix 5 ml",
    "Zorvix 10 units",
    "Zorvix 5 days",
    "Zorvix BD",
    "Zorvix and Quenlor",
    "Zorvix was stopped",
    "Zorvix 12/08/2026",
    "Zorvix batch AB123",
    "Zorvixal 500",
  ])("stays as it is before an amount or other words: %s", (text) => expect(nameInFull(text, "Zorvix")).toBe("Zorvix"));
});

describe("a strength typed for a choice without one", () => {
  it.each([
    ["Volibo M 0.2/500", "Volibo M", "Volibo M 0.2/500"],
    ["volibo-m 0.2/500", "Volibo M", "Volibo M 0.2/500"],
    ["Quenlor 10 mg", "Quenlor tablet", "Quenlor 10 mg tablet"],
    ["Quenlor 10 mg tab", "Quenlor tablet", "Quenlor 10 mg tab"],
    ["It was Quenlor 10 mg", "Quenlor", "Quenlor 10 mg"],
  ])("is added to its name: %s", (text, choice, full) => expect(strengthAdded(text, choice)).toBe(full));
  it.each([
    ["Quenlor", "Quenlor tablet"],
    ["Quenlor 1 tab BD", "Quenlor tablet"],
    ["Quenlor 5 ml", "Quenlor syrup"],
    ["Quenlor for 5 days", "Quenlor tablet"],
    ["Quenlor 10 mg", "Quenlor 5 mg tablet"],
    ["Mibrant 10 mg", "Quenlor tablet"],
  ])("is not an amount, a time or another medicine's: %s", (text, choice) =>
    expect(strengthAdded(text, choice)).toBeNull(),
  );
});

describe("a name after “it was”", () => {
  it.each([
    ["It was Zorvix M 0.2/500", "Zorvix M 0.2/500"],
    ["It was the Zorvix 500 mg.", "Zorvix 500 mg"],
    ["it was zorvix 5/20", "zorvix 5/20"],
  ])("is taken with its strength: %s", (text, name) => expect(nameAfterWas(text)).toBe(name));
  it.each([
    "It was stopped",
    "It was 500 mg",
    "It was after 500 mg",
    "It was day 5",
    "It was in 2024",
    "It was ward 101",
  ])("is none in %s", (text) => expect(nameAfterWas(text)).toBeNull());
});
