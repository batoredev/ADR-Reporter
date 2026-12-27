import { describe, expect, it } from "vitest";
import { unclearDose, wholeDose } from "@/lib/domain/amounts";
import { alikeOffered, dateDoubt, dayAnswered, nameInWords, reactionAndStart } from "@/lib/domain/chat-answers";
import { parsePatientLine } from "@/lib/domain/clinical-text";
import { isUnknownReply, kilograms, normalizeChatValue } from "@/lib/domain/report-chat";

const anchors = { today: "2026-12-24", now: "10:00", prescriptions: [], medicineStarts: [] };

describe("short replies", () => {
  it.each(["dk", "idk", "nk", "dont knw", "don't kno", "no clue", "not aware", "unknwn", "not known", "na"])(
    "%s: nobody knows",
    (text) => expect(isUnknownReply(text, "outcome")).toBe(true),
  );
  it.each(["DK", "nk", "N.K."])("%s may be the initials asked for", (text) =>
    expect(isUnknownReply(text, "patientInitials")).toBe(false),
  );
  it.each(["ok", "same", "no", "hmm"])("%s is no such answer", (text) =>
    expect(isUnknownReply(text, "outcome")).toBe(false),
  );
});

describe("dates typed in a hurry", () => {
  it.each([
    ["yest", "2026-12-23"],
    ["since yest", "2026-12-23"],
    ["day b4 yest", "2026-12-22"],
    ["2 dys bck", "2026-12-22"],
    ["3 days bk", "2026-12-21"],
    ["tdy mrng", "2026-12-24"],
    ["since mrng", "2026-12-24"],
    ["last monday", "2026-12-21"],
    ["2day", "2026-12-24"],
    ["2day mrng", "2026-12-24"],
    ["2day ago", "2026-12-22"],
    ["2day back", "2026-12-22"],
    ["2day bck", "2026-12-22"],
    ["2 day back", "2026-12-22"],
  ])("%s", (text, date) => expect(dayAnswered("reactionStartDate", text, anchors)?.date).toBe(date));

  it("does not take 'last mon' for last Monday: it may be last month", () => {
    expect(dayAnswered("reactionStartDate", "last mon", anchors)).toBeNull();
    expect(dateDoubt("last mon")).toMatch(/Monday or last month/);
  });
  it.each(["since 2day", "rash from 2day"])("asks whether '%s' is today or two days ago", (text) =>
    expect(dateDoubt(text)).toMatch(/today or 2 days ago/i),
  );
  it("says why a date cannot be used", () => {
    expect(dateDoubt("31/02/2026")).toMatch(/“31\/02\/2026” is not a date/);
    expect(dateDoubt("10/31/2026")).toMatch(/not a date/);
    for (const text of ["14/10/2026", "14/10", "yesterday", "Oct 2026", "40/5/12.5 mg"])
      expect(dateDoubt(text)).toBeNull();
  });
  it("keeps the reaction as typed", () => {
    expect(reactionAndStart("rashes all ovr body since yest", anchors)).toMatchObject({
      reaction: "rashes all ovr body",
      date: "2026-12-23",
    });
    expect(reactionAndStart("loose motions x 3 days", anchors)).toMatchObject({
      reaction: "loose motions",
      date: "2026-12-21",
      approximate: true,
    });
  });
});

describe("a name typed for one of those offered", () => {
  it.each([
    ["telma", ["Telma 40", "Telma H", "Telma AM"], ["Telma 40", "Telma H", "Telma AM"]],
    ["celip", ["T. Celin 500", "T. Celib 100", "T. Zorvix 10"], ["T. Celin 500", "T. Celib 100"]],
    ["dolo", ["Dolo 650", "Dolo Cold", "Ecosprin 75"], ["Dolo 650", "Dolo Cold"]],
    ["it was telma", ["Telma 40", "Telma H"], ["Telma 40", "Telma H"]],
  ])("%s could be several", (text, offered, several) => expect(alikeOffered(text, offered)).toEqual(several));
  it.each([
    ["telma h", ["Telma 40", "Telma H"]],
    ["Telma 40", ["Telma 40", "Telma H"]],
    ["celin", ["T. Celin 500", "T. Celib 100"]],
    ["amlo", ["T. Amlokind 5", "T. Telmikind 40"]],
    ["amlokind", ["T. Amlokind 5", "T. Telmikind 40"]],
    ["zorvix", ["T. Zorvix 10"]],
    ["the white one", ["Telma 40", "Telma H"]],
  ])("%s is clear, or none of them", (text, offered) => expect(alikeOffered(text, offered)).toBeNull());
});

describe("the name of a medicine as it was typed", () => {
  it.each([
    ["she also took celin", "Celecoxib", "celin"],
    ["he was given crocin for fever", "Paracetamol", "crocin"],
    ["she also took cetrizin", "Cetirizine", "Cetirizine"],
    ["she also took Dolo 650", "Dolo 650", "Dolo 650"],
    ["was on amlodipine", "Amlodipine", "Amlodipine"],
  ])("%s, read as %s", (words, name, typed) => expect(nameInWords(words, name)).toBe(typed));
  it("is not guessed among several words", () =>
    expect(nameInWords("she took celin with pantop", "Celecoxib")).toBeNull());
});

describe("a dose that can mean two amounts", () => {
  it.each([
    ["5", "T. Zorvix 10", ["5 mg", "5 tablets"]],
    ["0.5", "T. Zorvix 10", ["0.5 mg", "0.5 tablet"]],
    ["5", "Syp Zorvix", ["5 ml", "5 mg"]],
    ["10", "Inj Zorvix", ["10 mg", "10 ml", "10 units"]],
    ["500", "Zorvix", ["500 mg", "500 mcg", "500 ml"]],
    ["1.000 mg", "T. Zorvix 10", ["1 mg", "1000 mg"]],
    ["2.500 units", "Inj Zorvix", ["2.5 units", "2500 units"]],
    ["05 mg", "T. Zorvix 10", ["0.5 mg", "5 mg"]],
  ])("%s of %s", (dose, name, options) => expect(unclearDose(dose, name)?.options).toEqual(options));
  it("asks how much, when only the strength is given", () => {
    expect(unclearDose("5 mg/ml", "Syp Zorvix")).toMatchObject({ options: [] });
    expect(unclearDose("250 mg/5 ml", "Syp Zorvix")?.text).toMatch(/How much/);
  });
  it.each([
    ["1", "T. Zorvix 10"],
    ["2", "Zorvix 10 mg tablet"],
    ["half", "T. Zorvix 10"],
    ["1/2", "Cap Zorvix"],
    ["10", "T. Zorvix 10"],
    ["650", "Dolo 650"],
    ["5 mg", "T. Zorvix 10"],
    ["0.125 mg", "T. Zorvix"],
    ["1.25 mg", "T. Zorvix"],
    ["1,000 mg", "T. Zorvix"],
    ["1,5 ml", "Syp Zorvix"],
    ["1 tablet", "T. Zorvix 10"],
    ["10 mg/kg", "Inj Zorvix"],
    ["100 mg/day", "T. Zorvix"],
    ["1-0-1", "T. Zorvix"],
    ["2 puffs", "Zorvix inhaler"],
  ])("nothing to ask: %s of %s", (dose, name) => expect(unclearDose(dose, name)).toBeNull());
  it.each([
    [".5 mg", ".5 mg"],
    ["O.5 mg", "0.5 mg"],
    ["5 m g", "5 mg"],
    ["5 mg", "5 mg"],
    ["1/2 tablet", "1/2 tablet"],
  ])("%s is written %s", (typed, written) => expect(wholeDose(typed, typed)).toBe(written));
});

describe("weight and patient", () => {
  it.each([
    ["110", "110 lbs", "49.9"],
    ["110", "weighs 110 pounds", "49.9"],
    ["52", "52 kgs", "52"],
    ["52", "52 kg (115 lbs)", "52"],
  ])("%s from %s", (value, words, kg) => expect(kilograms(value, words)).toBe(kg));
  it("reads the sex written short", () =>
    expect(parsePatientLine("rk 34 fem")).toMatchObject({ initials: "R.K.", age: "34", gender: "FEMALE" }));
  it("reads a decimal comma", () => expect(normalizeChatValue("weightKg", "52,5 kg")).toBe("52.5"));
});
