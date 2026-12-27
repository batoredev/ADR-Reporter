// A known illness is kept in the reporter's words, however it is written: "T2DM" is not dropped because the AI called it
// "Diabetes" (CHAT-08, found by an independent test). What tells no illness never becomes a history.
import { describe, expect, it } from "vitest";
import { heldToWords } from "@/lib/domain/model-answers";
import { needsEvidenceCheck } from "@/lib/domain/report-chat";

const H = "medicalHistory",
  Q = ["reactionStartDate"],
  R = ["Rash", "Amoxicillin 500 mg"];
type Read = [field: string, value: string, quote?: string];
type Row = [message: string, read: Read[], asked: string[], known: string[], wanted: string | null];
const history = (message: string, read: Read[], asked: string[], known: string[]) => {
  const updates = read.map(([field, value, quote]) => ({
    entity: field === "medicine" ? "medicine" : "case",
    entityName: field === "medicine" ? value : "",
    field: field === "medicine" ? "name" : field,
    value,
    sourceText: quote ?? message,
    approximate: false,
    uncertain: false,
  }));
  return heldToWords(message, updates, { asked, known }).find((u) => u.field === H);
};
const check = (message: string, read: Read[], asked: string[], known: string[], wanted: string | null) =>
  expect(history(message, read, asked, known)?.value.toLowerCase() ?? null).toBe(wanted?.toLowerCase() ?? null);

describe("a history told while something else is asked", () => {
  it.each<Row>([
    ["CABG in 2018", [[H, "Coronary bypass surgery"]], Q, R, "CABG in 2018"],
    ["thyroid patient", [[H, "Hypothyroidism"]], Q, R, "thyroid patient"],
    ["fatty liver", [[H, "Hepatic steatosis"]], Q, R, "fatty liver"],
    ["kidney transplant 2019", [[H, "Renal transplant"]], Q, R, "kidney transplant 2019"],
    ["she has sugar and BP", [[H, "Diabetes, hypertension"]], Q, R, "she has sugar and BP"],
    ["one kidney removed", [[H, "Nephrectomy"]], Q, R, "one kidney removed"],
    ["on dialysis thrice weekly", [[H, "End-stage renal disease"]], Q, R, "on dialysis thrice weekly"],
    ["pt is 6 months pregnant", [[H, "Pregnancy"]], Q, R, "Pregnancy"],
    ["DM HTN since 10 yrs", [[H, "Diabetes mellitus, hypertension"]], Q, R, "DM HTN since 10 yrs"],
    ["blood cancer, chemo going on", [[H, "Leukaemia"]], Q, R, "blood cancer, chemo going on"],
    ["psychiatric patient", [[H, "Mental illness"]], Q, R, "psychiatric patient"],
    [
      "slow learner, on eptoin",
      [
        [H, "Intellectual disability"],
        ["medicine", "Eptoin"],
      ],
      Q,
      R,
      "slow learner",
    ],
    [
      "RA on methotrexate",
      [
        [H, "Rheumatoid arthritis"],
        ["medicine", "Methotrexate"],
      ],
      Q,
      R,
      "RA on methotrexate",
    ],
    ["no DM/HTN", [[H, "No diabetes or hypertension"]], Q, R, "no DM/HTN"],
    [
      "rash started 14/11/2026. k/c/o COPD",
      [
        [H, "COPD"],
        ["reactionStartDate", "2026-11-14", "rash started 14/11/2026"],
      ],
      Q,
      R,
      "COPD",
    ],
  ])("%s", check);

  it("is marked when only the AI says that the words are an illness", () => {
    expect(history("psychiatric patient", [[H, "Mental illness"]], Q, R)?.uncertain).toBe(true);
    expect(history("T2DM", [[H, "Diabetes"]], Q, R)?.uncertain).toBe(false);
  });
});
describe("words that tell no illness", () => {
  it.each<Row>([
    ["rash since yesterday", [[H, "Allergy"]], Q, R, null],
    ["yes", [[H, "Diabetes"]], Q, R, null],
    ["14/11/2026", [[H, "Hypertension"]], Q, R, null],
    ["2 days after amoxicillin", [[H, "Infection"]], Q, R, null],
    [
      "given Avil",
      [
        [H, "Allergy"],
        ["medicine", "Avil"],
      ],
      Q,
      R,
      null,
    ],
    ["rash on 14 nov", [[H, "No known allergies"]], Q, R, null],
    ["he is better now", [[H, "Healthy"]], Q, R, null],
    ["photo attached", [[H, "Diabetes"]], Q, R, null],
    ["Amoxicillin 500 mg twice daily", [[H, "Infection"]], Q, R, null],
    ["last week", [[H, "Fever"]], Q, R, null],
    ["I don't remember", [[H, "Memory loss"]], Q, R, null],
  ])("%s", check);
});
describe("the question about the history", () => {
  it.each<Row>([
    [
      "T2DM on metformin",
      [
        [H, "Diabetes"],
        ["medicine", "Metformin"],
      ],
      [H],
      R,
      "T2DM on metformin",
    ],
    ["sugar patient", [[H, "Diabetes"]], ["reactionManagement", H], R, "sugar patient"],
    ["TB treated in 2019", [[H, "Tuberculosis"]], ["reactionManagement", H], R, "TB treated in 2019"],
    [
      "avil given. IHD, stent done 2021",
      [
        ["reactionManagement", "Avil given"],
        [H, "Ischaemic heart disease"],
      ],
      ["reactionManagement", H],
      R,
      "IHD, stent done 2021",
    ],
    ["CVA 2 years ago", [[H, "Stroke"]], ["reactionManagement", H], R, "CVA 2 years ago"],
    [
      "high BP, no treatment given",
      [
        [H, "Hypertension"],
        ["reactionManagement", "None"],
      ],
      ["reactionManagement", H],
      R,
      "high BP",
    ],
  ])("%s", check);
});
describe("a short form on a paper", () => {
  it.each([
    ["Diabetes", "T2DM on metformin", false],
    ["Hypertension", "K/c/o HTN on amlodipine", false],
    ["Diabetes, hypertension", "DM / HTN x 5 yrs", false],
    ["Ischaemic heart disease", "IHD, stent done 2021", false],
    ["Liver disease", "cirrhosis", false],
    // Not the same, or more than the words say.
    ["Cirrhosis", "CLD", true],
    ["Type 2 diabetes", "DM", true],
    ["Epilepsy", "had fits once", true],
    ["Hypertension", "BP 130/80", true],
    ["Diabetes", "RBS sugar 110", true],
    ["Diabetes, asthma", "T2DM", true],
    ["Diabetes", "DM - No", true],
  ])("%s from %j needs a look: %s", (value, quote, look) => expect(needsEvidenceCheck(H, value, quote)).toBe(look));
});
