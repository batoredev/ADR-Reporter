import { describe, expect, it } from "vitest";
import { confirmedBy, expandReading, reviseReading, type CompactReading } from "@/server/ai/two-step";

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

describe("the colours and fillers on a pack side", () => {
  const side = (...text: string[]) => ["Each film coated tablet contains:", ...text].join("\n");
  const read = (transcript: string, name: string | null = null, composition: string | null = null) =>
    reviseReading(blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name, composition })] }), transcript)
      .medicines[0];

  it.each([
    ["Sunset Yellow FCF & Titanium Dioxide IP)"],
    ["Brilliant Blue FCF, Titanium Dioxide IP)"],
    ["Quinoline Yellow Lake, Titanium Dioxide IP)"],
    ["Tartrazine & Titanium Dioxide IP)"],
    ["Erythrosine & Titanium Dioxide IP)"],
    ["Ponceau 4R & Titanium Dioxide IP)"],
    ["Yellow Iron Oxide & Titanium Dioxide IP)"],
  ])("never give the medicine its name: %s", (colours) => {
    const m = read(
      side("Cefuroxime Axetil IP", "eq. to Cefuroxime 250 mg", "Approved colours used: (Carmoisine,", colours),
    );
    expect(m.name).toBeNull();
    expect(m.composition).toContain("Cefuroxime 250 mg");
  });
  it("are known without their heading, when it was not read", () => {
    expect(read("Sunset Yellow FCF & Titanium Dioxide IP)\nMfd. by: Norvale Labs Limited").name).toBeNull();
  });
  it("include the fillers listed under their heading", () => {
    expect(read(side("Cefixime IP 200 mg", "Excipients:", "Lactose Monohydrate IP, Povidone IP")).name).toBeNull();
  });
  it.each(["Sunset Yellow FCF", "Sunset", "Tartrazine", "Quinoline Yellow", "Titanium Dioxide IP"])(
    "are not the name when the model takes them for it: %s",
    (name) => {
      const text = "Colours: Tartrazine, Quinoline Yellow,\nSunset Yellow FCF & Titanium Dioxide IP";
      expect(read(side("Cefixime IP 200 mg", text), name).name).toBeNull();
    },
  );
  it("leave a real brand that has such a word", () => {
    const colours = "Colours: Sunset Yellow FCF & Titanium Dioxide IP";
    expect(read(side("Cefixime IP 200 mg", colours, "Sunset 200"), "Sunset 200").name).toBe("Sunset 200");
    expect(read(`Sunset Cefixime Tablets IP\n${side("Cefixime IP 200 mg", colours)}`).name).toBe("Sunset");
  });
  it("do not hide the active ingredient of a sun cream", () => {
    const m = read("Helioveil Titanium Dioxide IP 5% w/w Cream\n30 g");
    expect(m.name).toBe("Helioveil");
    expect(m.composition).toContain("Titanium Dioxide IP 5% w/w");
  });
  it("leave their q.s. out of the composition", () => {
    const text = side("Cefalexin IP 250 mg", "eq. to Cefalexin q.s.", "Excipients");
    expect(read(text, null, "Cefalexin IP 250 mg eq. to Cefalexin q.s.").composition).toBe(
      "Cefalexin IP 250 mg eq. to Cefalexin tablet",
    );
    expect(read(text).composition).not.toMatch(/q\.?\s?s/i);
    const [colours, given] = ["Colours: Sunset Yellow FCF & Titanium Dioxide IP", "Cefixime IP 200 mg"];
    expect(read(side(given, colours), null, `${given} ${colours}`).composition).toBe(`${given} tablet`);
  });
  it("are no second medicine", () => {
    const text = side("Cefixime IP 200 mg", "Colour: Sunset Yellow FCF & Titanium Dioxide IP", "Norvacef 200");
    const medicines = [medicine({ name: "Norvacef 200" }), medicine({ name: "Sunset Yellow FCF" })];
    const read = reviseReading(blank({ documentType: "MEDICINE_PACK", medicines }), text).medicines;
    expect(read.map((m) => m.name)).toEqual(["Norvacef 200"]);
  });
  it("leave the brand read onto their line, and the lines after their list", () => {
    expect(read("Norvacef® 200 Excipients q.s.\nColour: Tartrazine", "Tartrazine").name).toBe("Norvacef 200");
    expect(read(side("Cefixime IP 200 mg", "Excipients q.s.", "Norvacef Cefixime Tablets IP")).name).toBe("Norvacef");
  });
});

describe("a strength joined to the brand by a hyphen", () => {
  const read = (name: string, front: string) =>
    reviseReading(
      blank({ documentType: "MEDICINE_PACK", medicines: [medicine({ name, composition: "Metformin IP 850 mg" })] }),
      `Metformin Hydrochloride Prolonged Release Tablets IP\n${front}\n10 x 10 Tablets`,
    ).medicines[0].name;

  it("is kept, with the letters that tell one product from another", () => {
    expect(read("Norvamet-850", "Norvamet®-850 S.R.")).toBe("Norvamet-850 SR");
    expect(read("Norvamet", "Norvamet®-850 S.R.")).toBe("Norvamet-850 SR");
    expect(read("Norvamet-850", "Norvamet®-850")).toBe("Norvamet-850");
    expect(read("Norvamet-850", "Norvamet-850 XR")).toBe("Norvamet-850 XR");
    // A digit that is not its strength.
    expect(read("Norvamin D3", "Norvamin D3 1000")).toBe("Norvamin D3 1000");
  });
  it.each([
    ["Norvamet 850 S.R.", "Norvamet 850 SR"],
    ["Norvamet X.R 850", "Norvamet XR 850"],
    ["Norvamet S. R. 850 mg", "Norvamet SR 850 mg"],
    ["Norvamet M.R.P. 850", "Norvamet M.R.P. 850"],
  ])("is written the same way on every paper and pack: %s", (written, name) => {
    const medicines = [medicine({ name: written, frequency: "BD" })];
    const read = reviseReading(blank({ patientName: "A. Example", medicines }), `A. Example\n${written} BD`);
    expect(read.medicines[0].name).toBe(name);
    const [m] = expandReading(read, `A. Example\n${written} BD`).medications;
    expect(m.name).toMatchObject({ sourceText: `${written} BD`, uncertain: false });
  });
  it("is certain when the second reading of the photo has it with or without the dots", () => {
    const text = "Norvamet®-850 S.R.";
    const medicines = [medicine({ name: "Norvamet-850" })];
    const read = reviseReading(blank({ documentType: "MEDICINE_PACK", medicines }), text);
    const uncertain = (second: string) => expandReading(read, text, confirmedBy(second)).medications[0].name.uncertain;
    expect(uncertain("Norvamet-850 S.R. 10 x 10")).toBe(false);
    expect(uncertain("Norvamet-850 SR")).toBe(false);
    expect(uncertain("Norvamet-850 XR")).toBe(true);
    expect(uncertain("Norvamet-500 S.R.")).toBe(true);
  });
  it("does not take in the unit or the words after it", () => {
    expect(read("Norvamet 850", "Norvamet 850 mg")).toBe("Norvamet 850");
    expect(read("Norvamet 850", "Norvamet 850 tablets")).toBe("Norvamet 850");
  });
});

describe("a stamped date or article number", () => {
  it.each(["MAN 07 2031", "MAN 07", "Man. 07/2031", "GTIN 00000000000000"])("is never the name: %s", (name) => {
    const text = "MAN 07 2031\nEXP 07 2034\nGTIN 00000000000000\nB.N. ZZ7Q";
    const medicines = [medicine({ name, batch: "ZZ7Q", expiryDate: "07 2034" })];
    const [m] = reviseReading(blank({ documentType: "MEDICINE_PACK", medicines }), text).medicines;
    expect(m).toMatchObject({ name: null, batch: "ZZ7Q", expiryDate: "07 2034" });
  });
  it("leaves a brand that begins with these letters", () => {
    const medicines = [medicine({ name: "Manforin 50" })];
    const read = reviseReading(blank({ documentType: "MEDICINE_PACK", medicines }), "Manforin 50\nMAN 07 2031");
    expect(read.medicines[0].name).toBe("Manforin 50");
  });
});

describe("how often and how long, written straight after the medicine", () => {
  const read = (written: string[], given: Partial<CompactReading["medicines"][number]>[]) =>
    reviseReading(
      blank({ patientName: "A. Example", medicines: given.map((m) => medicine(m)) }),
      ["Name: A. Example", ...written, "Dr. B. Sample"].join("\n"),
    ).medicines;

  it("is taken out of the name when the other medicines have theirs", () => {
    const [first] = read(
      ["1 Norvapan DSR OD", "2 Telvora 40 OD", "3 Dolvora 650 SOS"],
      [{ name: "Norvapan DSR OD" }, { name: "Telvora 40", frequency: "OD" }, { name: "Dolvora 650", frequency: "SOS" }],
    );
    expect(first).toMatchObject({ name: "Norvapan DSR", frequency: "OD" });
  });
  it.each(["BD", "TDS", "HS", "SOS", "1-0-1"])("is taken out of the name even alone: %s", (often) => {
    expect(read([`Norvapan DSR ${often}`], [{ name: `Norvapan DSR ${often}` }])[0]).toMatchObject({
      name: "Norvapan DSR",
      frequency: often,
    });
  });
  it("is taken out with the course after it", () => {
    const [first, second] = read(
      ["Norvapan DSR OD 5 days", "Telvora 40 BD 10 days"],
      [{ name: "Norvapan DSR OD" }, { name: "Telvora 40", frequency: "BD", duration: "10 days" }],
    );
    expect(first).toMatchObject({ name: "Norvapan DSR", frequency: "OD", duration: "5 days" });
    expect(second).toMatchObject({ name: "Telvora 40", frequency: "BD", duration: "10 days" });
  });
  it("stays in the name when OD may be part of the brand", () => {
    expect(read(["Levorin OD"], [{ name: "Levorin OD" }])[0]).toMatchObject({ name: "Levorin OD", frequency: null });
    // Its own line says how often as well.
    expect(
      read(["Levorin OD 1-0-0", "Telvora 40 OD"], [{ name: "Levorin OD" }, { name: "Telvora 40", frequency: "OD" }])[0],
    ).toMatchObject({ name: "Levorin OD", frequency: "1-0-0" });
    // No other medicine on the paper has its frequency in this place.
    expect(
      read(["Levorin OD", "Telvora 40"], [{ name: "Levorin OD" }, { name: "Telvora 40", frequency: null }])[0],
    ).toMatchObject({ name: "Levorin OD", frequency: null });
  });
  it.each([
    ["Rosuvora 10 mg - I OD", "I", "OD"],
    ["Rosuvora 10 mg - I BD", "I", "BD"],
    ["Rosuvora 10 mg - 1 TDS", "1", "TDS"],
    ["Rosuvora 10 mg - II HS", "ii", "HS"],
  ])("is not the number of tablets: %s", (line, given, often) => {
    expect(read([line], [{ name: "Rosuvora 10 mg", frequency: given }])[0].frequency).toBe(often);
  });
  it.each([
    ["Rosuvora 10 mg - I OD", "Rosuvora 10 mg", "1"],
    ["Rosuvora 10 mg - II HS", "Rosuvora 10 mg", "2"],
    ["Rosuvora - I OD", "Rosuvora", "1"],
    ["Rosuvora 10 mg 1 TDS", "Rosuvora 10 mg", "1"],
    // It may be the strength.
    ["Rosuvora 2 OD", "Rosuvora", null],
  ])("the number before it is the dose: %s", (line, name, dose) => {
    expect(read([line], [{ name, frequency: null }])[0].dose).toBe(dose);
  });
  it("shows the dose with the medicine's own line, not with a number elsewhere", () => {
    const text = "Name: A. Example\nRoom 2\nRosuvora 10 mg - II HS";
    const compact = reviseReading(blank({ medicines: [medicine({ name: "Rosuvora 10 mg" })] }), text);
    const [m] = expandReading(compact, text).medications;
    expect(m.dose).toMatchObject({ value: "2", sourceText: "Rosuvora 10 mg - II HS" });
    expect(m.frequency).toMatchObject({ value: "HS", sourceText: "Rosuvora 10 mg - II HS" });
  });
  it("is the right eye, not once a day, on eye drops", () => {
    const [drops] = read(
      ["Moxivora eye drops OD", "Telvora 40 OD"],
      [{ name: "Moxivora eye drops OD" }, { name: "Telvora 40", frequency: "OD" }],
    );
    expect(drops).toMatchObject({ name: "Moxivora eye drops OD", frequency: null });
  });
  it("leaves a number alone when nothing else says how often", () => {
    expect(read(["Rosuvora 10 mg - I"], [{ name: "Rosuvora 10 mg", frequency: "I" }])[0].frequency).toBe("I");
  });
  it.each([
    ["Telvora 40 OD 7 days", "OD", "7 days"],
    ["Telvora 40 1-0-1 10 days", "1-0-1", "10 days"],
    ["Telvora 40 OD - 2 weeks", "OD", "2 weeks"],
    ["Telvora 40 BD x 5 days", "BD", "x 5 days"],
  ])("gives the length of the course: %s", (line, often, course) => {
    expect(read([line], [{ name: "Telvora 40", frequency: often }])[0].duration).toBe(course);
  });
  it.each(["Telvora 40 OD, review after 7 days", "Telvora 40 OD every 7 days", "Telvora 40 OD since 7 days"])(
    "is not any number of days on the line: %s",
    (line) => {
      expect(read([line], [{ name: "Telvora 40", frequency: "OD" }])[0].duration).toBeNull();
    },
  );
});
