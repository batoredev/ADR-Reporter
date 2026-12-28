import { describe, expect, it } from "vitest";
import { expandReading, reviseReading, type CompactReading } from "@/server/ai/two-step";

/** What the text model leaves out although the photo was read right (texts made up after real mistakes). */
const blank = (parts: Partial<CompactReading>): CompactReading => ({
  documentType: "PRESCRIPTION",
  documentDate: null,
  patientName: null,
  age: null,
  ageUnit: null,
  gender: null,
  weightKg: null,
  diagnosis: null,
  reaction: null,
  reactionStartDate: null,
  reactionStopDate: null,
  reactionDetails: null,
  reactionTreatment: null,
  medicalHistory: null,
  medicines: [],
  tests: [],
  ...parts,
});
const medicine = (m: Partial<CompactReading["medicines"][number]>) => ({
  name: null,
  composition: null,
  dose: null,
  route: null,
  frequency: null,
  duration: null,
  indication: null,
  startDate: null,
  stopDate: null,
  manufacturer: null,
  batch: null,
  mfgDate: null,
  expiryDate: null,
  ...m,
});

describe("the patient's history on a prescription", () => {
  const history = (line: string, parts: Partial<CompactReading> = {}) =>
    reviseReading(blank(parts), `Patient Name: R. Age: 41 F\nDate: 11/10/2026\n${line}\nNidraTone 5 HS 10 days`)
      .medicalHistory;

  it("is kept as written when the model left it out, and quotes its line", () => {
    const transcript = "Patient Name: R. Age: 41 F\nH/O Migraine with Vertigo\nNidraTone 5 HS 10 days";
    const { medicalHistory } = expandReading(reviseReading(blank({}), transcript), transcript);
    expect(medicalHistory).toMatchObject({
      value: "H/O Migraine with Vertigo",
      sourceText: "H/O Migraine with Vertigo",
      uncertain: false,
    });
  });
  it.each([
    ["K/C/O DM, HTN", "K/C/O DM, HTN"],
    ["k/c/o hypothyroidism since 5 years", "k/c/o hypothyroidism since 5 years"],
    ["K / C / O CKD.", "K / C / O CKD"],
    ["45/M K/C/O DM on Metformin 500", "K/C/O DM on Metformin 500"],
    ["H/o Epilepsy BP 120/80", "H/o Epilepsy"],
    ["Known case of bronchial asthma", "Known case of bronchial asthma"],
    ["History of peptic ulcer", "History of peptic ulcer"],
    ["Past history: TB in 2019", "Past history: TB in 2019"],
    ["PMH: IHD", "PMH: IHD"],
    ["Known allergy to Penicillin", "Known allergy to Penicillin"],
    ["Allergic to sulfa drugs", "Allergic to sulfa drugs"],
    ["Allergies: Penicillin", "Allergies: Penicillin"],
    ["NKDA", "NKDA"],
    ["No known drug allergies", "No known drug allergies"],
  ])("is found in: %s", (line, kept) => expect(history(line)).toBe(kept));
  // Without its "no", the opposite would stand in the report.
  it.each([
    ["No H/O DM or HTN", "No H/O DM or HTN"],
    ["No significant past H/O", null],
    ["Not a K/C/O asthma", "Not a K/C/O asthma"],
    ["Denies H/O jaundice", "Denies H/O jaundice"],
    ["Pt has no known H/O allergy", "no known H/O allergy"],
  ])("keeps the word that denies it: %s", (line, kept) => expect(history(line)).toBe(kept));
  it.each([
    // Of a relative, an empty or unticked printed heading, today's complaint, and the wording of forms and warnings.
    "Family H/O DM",
    "F/H/O epilepsy",
    "Family history of diabetes",
    "H/O:",
    "Known allergies: ______",
    "Drug allergy: Yes / No",
    "H/O fever x 3 days",
    "H/O cough since 2 weeks",
    "H/O intake of Amoxicillin 2 days back",
    "History of present illness: see notes",
    "Tell your doctor if you have a history of allergy",
    "Antiallergic",
    "Case of 10 strips",
    "In case of allergy stop the medicine",
    "Known allergies, if any, to be told to the doctor",
    "C/O headache",
  ])("is not taken from: %s", (line) => expect(history(line)).toBeNull());
  it("is not what the model read as the reaction", () => {
    expect(history("H/O rash after Amoxicillin", { reaction: "rash" })).toBeNull();
  });
  it("adds only what the model did not already give", () => {
    expect(history("K/C/O DM, HTN since 10 years", { medicalHistory: "DM, HTN" })).toBe("DM, HTN");
    expect(history("K/C/O DM\nKnown allergy to Penicillin", { medicalHistory: "K/C/O DM" })).toBe(
      "K/C/O DM; Known allergy to Penicillin",
    );
    expect(history("K/C/O DM\nNKDA")).toBe("K/C/O DM; NKDA");
  });
  it("is never looked for on a pack", () => {
    const pack = blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name: "Dolo 650" })] });
    expect(reviseReading(pack, "Dolo 650\nKnown allergy to Paracetamol\nBatch No. A1").medicalHistory).toBeNull();
  });
});

describe("how often, beside a note on food", () => {
  const often = (line: string, frequency: string, name = "Tab. Pan 40") =>
    reviseReading(blank({ medicines: [medicine({ name, frequency })] }), `RX\n${line}`).medicines[0].frequency;
  it.each([
    ["1. Tab. Pan 40 - 1-0-0 A/F - 15 days", "A/F", "1-0-0 A/F"],
    ["2. Tab. Pan 40 - 1-0-0 B-F - 15 days", "B-F", "1-0-0 B-F"],
    ["Tab. Pan 40 OD before food x 5 days", "before food", "OD before food"],
    ["Tab. Pan 40 1-0-1 (after meals)", "after meals", "1-0-1 after meals"],
    ["Tab. Pan 40 A/F 1-0-1", "A/F", "1-0-1 A/F"],
  ])("is not lost: %s", (line, read, kept) => expect(often(line, read)).toBe(kept));
  it("is not known when only the food is written", () => {
    expect(often("Tab. Pan 40 - B/F - 15 days", "B/F")).toBeNull();
  });
  it.each(["0-1-1", "OD B/F", "weekly", "alternate days"])("stays as the model read it: %s", (read) =>
    expect(often("Tab. Pan 40 - 1-0-0 A/F - 15 days", read)).toBe(read),
  );
});

describe("a composition out of a table of supplement facts", () => {
  const FACTS = `SUPPLEMENT FACTS
Serving Size: One Tablet
Each film coated tablet contains (approx) :
Amount per Serving %RDA Value
Melatonin 5 mg. ***
%RDA Calculated based on ICMR guidelines.
***No RDA established.
Other Ingredients: Cellulose, Talc, Lactose, Starch
DIETARY SUPPLEMENT. NOT FOR MEDICINAL USE.`;
  const made = (composition: string | null, transcript = FACTS) =>
    reviseReading(blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ composition })] }), transcript)
      .medicines[0].composition;
  it.each([
    "Melatonin 5 mg. ***%RDA Calculated based on ICMR guidelines.",
    "Melatonin 5 mg. *** %RDA Calculated based on ICMR guidelines. ***No RDA established.",
    "Amount per Serving %RDA Value Melatonin 5 mg. ***",
    "Melatonin 5 mg. ***",
    null,
  ])("holds the ingredient and nothing of the table: %s", (read) => expect(made(read)).toBe("Melatonin 5 mg tablet"));
  it("keeps every ingredient and its amount", () => {
    const table = `Each tablet contains:
Vitamin C 40 mg 100
Zinc 10 mg 83
% Daily Value based on a 2,000 calorie diet
* Percent Daily Values not established.`;
    expect(made("Vitamin C 40 mg Zinc 10 mg % Daily Value based on a 2,000 calorie diet", table)).toMatch(
      /^Vitamin C 40 mg.* Zinc 10 mg(?: 83)? tablet$/,
    );
  });
  it("leaves an ordinary composition as it is", () => {
    expect(made("Hydrocortisone 1% w/w", "Hydrocortisone Cream\nHydrocortisone 1% w/w")).toContain("1% w/w");
  });
});
