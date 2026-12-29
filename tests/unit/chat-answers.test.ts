import { describe, expect, it } from "vitest";
import {
  dayAnswered,
  givenAgainOnly,
  madeNotExpiry,
  medicineDetails,
  medicinesNamed,
  namesInList,
  nameTyped,
  nameWithContents,
  onlyKind,
  packDetails,
  pressedLabel,
  reactionAndStart,
  suspectsDenied,
  suspectsNamed,
  treatmentStated,
  writtenDate,
} from "@/lib/domain/chat-answers";
import { describeReaction } from "@/lib/domain/reaction-description";
import { emptySuspectedMedicine } from "@/lib/domain/case-form";
import { causeStated, needsEvidenceCheck, namesMedicine, roleStated } from "@/lib/domain/report-chat";
import { form } from "../fixtures/form";

const read = (text: string, known = {}) => {
  const { found, complete } = medicineDetails(text, known);
  return <Record<string, string | boolean | undefined>>{
    ...Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v!.value])),
    complete,
  };
};

describe("the reaction and its start read by fixed rules", () => {
  const anchors = { today: "2026-11-24" };
  const said = (text: string) => {
    const r = reactionAndStart(text, anchors);
    return r && [r.reaction, r.date];
  };
  it.each([
    ["Rash on face and neck on 20/11/2026", "Rash on face and neck", "2026-11-20"],
    ["Itchy red rash all over the body, started on 20/11/2026", "Itchy red rash all over the body", "2026-11-20"],
    ["Fever, chills, rigors from 12/11/2026", "Fever, chills, rigors", "2026-11-12"],
    ["Itching, rash and swelling since yesterday", "Itching, rash and swelling", "2026-11-23"],
    ["urticaria since 2 days", "urticaria", "2026-11-22"],
    ["rash yesterday", "rash", "2026-11-23"],
    ["Muscle pain and weakness for 2 weeks", "Muscle pain and weakness", "2026-11-10"],
    ["Pt developed itching since yesterday", "itching", "2026-11-23"],
    ["He had vomiting on 12/11/2026", "vomiting", "2026-11-12"],
    ["Noticed rash on 20/11/2026", "rash", "2026-11-20"],
    ["Developed rash on 20/11/2026", "rash", "2026-11-20"],
    ["c/o itching since 3 days", "itching", "2026-11-21"],
    ["Rash over back since yesterday", "Rash over back", "2026-11-23"],
    ["Itching at night since 3 days", "Itching at night", "2026-11-21"],
    ["Itching in the night from 20/11/2026", "Itching in the night", "2026-11-20"],
    ["fever since the day before yesterday", "fever", "2026-11-22"],
    ["skin peeling started 2 days ago", "skin peeling", "2026-11-22"],
    ["Nausea, vomiting from yesterday evening", "Nausea, vomiting", "2026-11-23"],
    ["generalised rash, 20 Nov", "generalised rash", "2026-11-20"],
  ])("%s", (text, reaction, date) => expect(said(text)).toEqual([reaction, date]));
  it.each([
    "She developed facial puffiness and itching about 2 hours after taking the first dose of ciprofloxacin on 21/11/2026",
    "Rash, she stopped the tablet on 20/11/2026",
    "Rash on 20/11/2026, fever on 21/11/2026",
    "Rash since yesterday, now spreading to the legs",
    "Patient is a known diabetic with rash since yesterday",
    "It started yesterday",
    "Started on 20/11/2026",
    "Not sure, yesterday",
    "She, since yesterday",
    "No rash since yesterday",
    "May be rash since yesterday",
    "Rash?, since yesterday",
    "Reaction since yesterday",
    "rash after amoxicillin on 20/11/2026",
  ])("leaves to the full reading: %s", (text) => expect(said(text)).toBeNull());
});

describe("'was it given again, and did the reaction come back'", () => {
  it.each([
    "yes",
    "Yes.",
    "YES.",
    "YES",
    "y",
    "yes it was",
    "Yes, given again",
    "given again",
    "it was restarted",
    "yes, it did",
  ])("'%s' says only that it was given again", (text) => expect(givenAgainOnly(text)).toBe(true));
  it.each([
    "REAPPEARED",
    "Yes, effect not known",
    "yes, it came back",
    "Yes, the reaction reappeared",
    "no",
    "not given again",
    "yes but no rash",
  ])("'%s' says more, or is the button", (text) => expect(givenAgainOnly(text)).toBe(false));
});

describe("a medicine's details read by fixed rules", () => {
  it("takes a condition named after a substance as the reason, not as another medicine", () => {
    for (const reason of ["iron deficiency", "vitamin D deficiency", "vitamin B12 deficiency"]) {
      const read = medicineDetails(`200 mg intravenous infusion once daily, from 18/11/2026, for ${reason}`);
      if (!/\d/.test(reason)) expect(read.found.indication?.value).toBe(reason);
      expect(medicinesNamed(`for ${reason}`), reason).toEqual([]);
    }
    expect(medicinesNamed("paracetamol for iron deficiency")).toHaveLength(1);
    expect(medicinesNamed("200 mg intravenous infusion once")).toEqual([]);
  });

  it("reads a single dose in full, and 'once' only as a frequency when nothing follows it", () => {
    const read = medicineDetails("200 mg intravenous infusion once, from 18/11/2026, for iron deficiency");
    expect(read.found).toMatchObject({
      dose: { value: "200 mg" },
      route: { value: "Intravenous" },
      frequency: { value: "once" },
      startDate: { value: "2026-11-18" },
      indication: { value: "iron deficiency" },
    });
    expect(medicineDetails("once the rash appeared, stopped on 18/11/2026").found.frequency).toBeUndefined();
  });

  it("reads the answers hospital staff type, in full", () => {
    expect(read("1 tablet twice daily from 08/11/2026 to 11/11/2026 for throat infection")).toEqual({
      dose: "1 tablet",
      frequency: "twice daily",
      startDate: "2026-11-08",
      stopDate: "2026-11-11",
      indication: "throat infection",
      complete: true,
    });
    expect(read("started 20/09/2022, stopped 22/09/2022")).toEqual({
      startDate: "2022-09-20",
      stopDate: "2022-09-22",
      complete: true,
    });
    expect(read("started on 22/10/2026, stopped on 24/10/2026, for allergic rhinitis")).toMatchObject({
      indication: "allergic rhinitis",
      complete: true,
    });
    expect(read("22/10/26 to 24/10/26")).toEqual({ startDate: "2026-10-22", stopDate: "2026-10-24", complete: true });
    expect(read("500 mg 1-0-1 orally since 3rd October 2026 for fever")).toEqual({
      dose: "500 mg",
      frequency: "1-0-1",
      route: "Oral",
      startDate: "2026-10-03",
      indication: "fever",
      complete: true,
    });
    expect(read("1/2 tablet OD")).toEqual({ dose: "1/2 tablet", frequency: "OD", complete: true });
  });

  it("counts 'the same day' from the prescription date the question shows, and leaves it alone without one", () => {
    const said = "started the same day, stopped on 24/10/2026, for allergic rhinitis";
    expect(read(said, { prescribed: "2026-10-22" })).toMatchObject({ startDate: "2026-10-22", complete: true });
    expect(read(said)).toMatchObject({ stopDate: "2026-10-24", complete: false });
  });

  it("takes bare dates and a bare reason only for what was asked", () => {
    const asked = ["startDate", "stopDate"];
    expect(read("22/10/2026, 24/10/2026", { asked })).toEqual({
      startDate: "2026-10-22",
      stopDate: "2026-10-24",
      complete: true,
    });
    expect(read("22/10/2026", { asked }).complete).toBe(false);
    expect(read("24/10/2026", { asked: ["stopDate"] })).toEqual({ stopDate: "2026-10-24", complete: true });
    expect(read("sore throat", { asked: ["indication"] })).toEqual({ indication: "sore throat", complete: true });
  });

  it("leaves anything it cannot account for to the full reading", () => {
    expect(read("started 22/10/2026 along with cetirizine 10 mg").complete).toBe(false);
    expect(read("not stopped yet").complete).toBe(false);
    expect(read("started 22/10/2026 for 5 days").complete).toBe(false);
    expect(read("for two weeks")).toEqual({ complete: false });
    expect(read("from the chemist")).toEqual({ complete: false });
    expect(read("22/10/2026 tablets").dose).toBeUndefined();
  });
});

describe("a medicine's details in words the rules were not written from", () => {
  const anchors = {
    today: "2026-12-19",
    prescriptions: ["2026-10-22"],
    medicineStarts: [],
    reactionStart: "2026-10-24",
  };
  const asked = ["startDate", "stopDate", "indication"];
  it("are read in full where they are clear", () => {
    const dates = { startDate: "2026-10-22", stopDate: "2026-10-24", complete: true };
    expect(read("stopped on 24/10/2026, started 22/10/2026", { asked })).toEqual(dates);
    expect(read("start 22-10-2026 stop 24-10-2026 for nose allergy", { asked })).toEqual({
      ...dates,
      indication: "nose allergy",
    });
    expect(read("since 2019 for BP", { asked })).toEqual({ startDate: "2019", indication: "BP", complete: true });
    expect(read("started yesterday, stopped today", { asked, anchors })).toEqual({
      startDate: "2026-12-18",
      stopDate: "2026-12-19",
      complete: true,
    });
    expect(read("for cough since 3 days", { asked, anchors })).toMatchObject({
      indication: "cough",
      startDate: "2026-12-16",
    });
    expect(read("100 mg/5 ml, 3 ml tds").dose).toBe("3 ml");
  });
  it("give nothing where they are denied, a choice or about someone else", () => {
    expect(read("not started on 22/10/2026", { asked })).toEqual({ complete: false });
    expect(read("started 22/10/2026 or 23/10/2026", { asked })).toEqual({ complete: false });
    expect(read("he was given for pain by dr sharma", { asked })).toEqual({ complete: false });
    expect(read("for rash", { asked, reaction: "Itchy rash" })).toEqual({ complete: false });
    expect(read("started 22/10/2026 and stopped after rash appeared", { asked }).complete).toBe(false);
    expect(read("started 22/10/2026 at 10 am, stopped 24/10/2026", { asked }).complete).toBe(false);
  });
});

describe("dates the reporter typed", () => {
  it("are never changed by the AI", () => {
    expect(writtenDate("startDate", "started 20/09/2022", "2026-09-20")).toBe("2022-09-20");
    expect(writtenDate("reactionStartDate", "rash on 22/09/2022", "2026-09-22")).toBe("2022-09-22");
    expect(writtenDate("stopDate", "from 8/11/2026 to 11/11/2026", "2026-11-08")).toBe("2026-11-11");
    expect(writtenDate("startDate", "started 20/09/2022", "2022-09-20")).toBeNull();
  });
  it("are left alone where the words need counting", () => {
    expect(writtenDate("stopDate", "started on 22/10/2026 for 5 days", "2026-10-26")).toBeNull();
    expect(writtenDate("reactionStartDate", "2 days after 22/10/2026", "2026-10-24")).toBeNull();
  });
  it("need no check when a range holds the date", () => {
    expect(needsEvidenceCheck("stopDate", "2026-11-11", "from 08/11/2026 to 11/11/2026")).toBe(false);
    expect(needsEvidenceCheck("stopDate", "2026-12-10", "stopped 10/11/2026")).toBe(true);
  });
});

describe("a medicine given to treat the reaction", () => {
  const stated = (message: string, name: string, reaction = "", suspected = false) =>
    treatmentStated(message, (part) => namesMedicine(part, name), reaction, suspected);
  it("is recorded only when the reporter says so", () => {
    expect(stated("She was given cetirizine 10 mg for the rash.", "Cetirizine 10 mg")).toBe(true);
    expect(stated("Amox stopped, given T. Cetirizine 10mg HS.", "Cetirizine")).toBe(true);
    expect(stated("Inj. Avil 1 amp IM stat", "Avil")).toBe(true);
    expect(stated("The itchy rash started on 14 Oct, she was given cetirizine tablets for it", "cetirizine")).toBe(
      true,
    );
    expect(stated("started the same day, stopped on 24/10/2026, for allergic rhinitis", "Flutifer")).toBe(false);
    expect(stated("Amoxicillin given for sore throat", "Amoxicillin")).toBe(false);
    expect(stated("She takes amlodipine", "Amlodipine")).toBe(false);
  });
  it("never takes a suspected medicine away without the reaction being named", () => {
    expect(stated("Flutifer was given on 22/10/2026", "Flutifer", "nose bleed", true)).toBe(false);
    expect(stated("Cetirizine was for the rash", "Cetirizine", "rash", true)).toBe(true);
  });
});

it("shows a pressed button in words", () => {
  expect(pressedLabel("seriousness", "NOT_SERIOUS")).toBe("Not serious");
  expect(pressedLabel("actionTaken", "DRUG_WITHDRAWN")).toBe("Drug withdrawn");
  expect(pressedLabel("rechallenge", "DID_NOT_REAPPEAR")).toMatch(/did not come back/);
  expect(pressedLabel("rechallenge", "REAPPEARED")).toMatch(/and the reaction came back/);
  expect(pressedLabel("rechallenge", "YES")).toBeNull();
  expect(pressedLabel("reaction", "rash")).toBeNull();
});

describe("the description of the reaction", () => {
  const date = (value: string) => ({ value, approx: false });
  const flutifer = () =>
    form({
      patientInitials: "A.K.",
      ageValue: "24",
      ageUnit: "YEARS" as const,
      gender: "MALE" as const,
      weightKg: "54",
      reactionTerms: "Nose bleed",
      reactionStartDate: date("2026-10-24"),
      reactionStopDate: date("2026-10-25"),
      reactionManagement: "Flutifer Nasal spray stopped; no other treatment given.",
      medicalHistory: "None",
      seriousAnswer: "NO" as const,
      outcome: "RECOVERED" as const,
      suspectedMedicines: [
        {
          ...emptySuspectedMedicine(),
          name: "Flutifer Nasal spray",
          dose: "2 sprays every nostril",
          route: "Nasal",
          frequency: "0-0-1",
          startDate: date("2026-10-22"),
          stopDate: date("2026-10-24"),
          indication: "allergic rhinitis",
          actionTaken: "DRUG_WITHDRAWN" as const,
          rechallenge: "NOT_REINTRODUCED" as const,
        },
      ],
    });
  it("states the form's facts and nothing else", () => {
    expect(describeReaction(flutifer())).toBe(
      "A 24-year-old male patient weighing 54 kg was given Flutifer Nasal spray (2 sprays every nostril, nasal, 0-0-1) " +
        "for allergic rhinitis from 22 October 2026 to 24 October 2026. The patient developed nose bleed on 24 October 2026, " +
        "2 days after Flutifer Nasal spray was started. Management: Flutifer Nasal spray stopped; no other treatment given. " +
        "The reaction was not serious. The patient recovered on 25 October 2026. Flutifer Nasal spray was not given again. " +
        "No relevant medical history.",
    );
  });
  it("adds the reporter's words only when they say more, without the patient's initials", () => {
    expect(describeReaction(flutifer(), ["nose bleed on 24/10/2026"])).not.toMatch(/reporter's words/);
    const more = describeReaction(flutifer(), ["A.K. 24 M, profuse nose bleed from left nostril while sleeping"]);
    expect(more).toContain(`In the reporter's words: "profuse nose bleed from left nostril while sleeping".`);
    expect(more).not.toContain("A.K.");
  });
  it("reads as whole sentences, whatever the name looks like", () => {
    const plain = (name: string, more = {}) => {
      const v = flutifer();
      Object.assign(v.suspectedMedicines[0], { name, ...more });
      v.reactionManagement = "";
      return describeReaction(v);
    };
    expect(plain("metronidazole")).toContain("Metronidazole was not given again.");
    expect(plain("metronidazole")).toContain("after metronidazole was started");
    const tablets = plain("Amoxicillin 250 mg tablets", { dose: "250 mg" });
    expect(tablets).toContain("after Amoxicillin 250 mg tablets were started");
    expect(tablets).toContain("Amoxicillin 250 mg tablets were stopped.");
    // A strength the name already gives is not said twice.
    expect(tablets).toContain("Amoxicillin 250 mg tablets (nasal, 0-0-1)");
    expect(plain("Amoxicillin 250 mg tablets", { dose: "50 mg" })).toContain("(50 mg, nasal, 0-0-1)");
  });
  it("says once that there is no history", () => {
    for (const medicalHistory of [
      "None",
      "No relevant history",
      "no medical history.",
      "No significant past history",
    ]) {
      const text = describeReaction({ ...flutifer(), medicalHistory });
      expect(text, medicalHistory).toContain("No relevant medical history.");
      expect(text, medicalHistory).not.toContain("Relevant history:");
    }
    expect(describeReaction({ ...flutifer(), medicalHistory: "no history of asthma, known diabetic" })).toContain(
      "Relevant history: No history of asthma, known diabetic.",
    );
  });
  it("says that it is not known which of several medicines caused it", () => {
    const sentence = "It is not known which of these medicines caused the reaction.";
    const two = flutifer();
    two.suspectedMedicines.push({ ...emptySuspectedMedicine(), name: "Combiflam" });
    expect(describeReaction(two, [], true)).toContain(
      `The patient was also given Combiflam. The patient developed nose bleed on 24 October 2026. ${sentence} `,
    );
    expect(describeReaction(two)).not.toContain(sentence);
    expect(describeReaction(flutifer(), [], true)).not.toContain(sentence);
  });
  it("is empty until the reaction is known", () => {
    expect(describeReaction(form({ reactionTerms: "" }))).toBe("");
  });
});

const both = ["batchLot", "expiryDate"];
const pack = (text: string, fields = both) => Object.fromEntries(packDetails(text, fields));

describe("a batch number and an expiry typed from the pack", () => {
  it.each([
    ["NND0361A, 10/2027", "NND0361A", "2027-10"],
    ["10/2027, NND0361A", "NND0361A", "2027-10"],
    ["NND0361A exp 10/27", "NND0361A", "2027-10"],
    ["NND0361A 10/27", "NND0361A", "2027-10"],
    ["nnd0361a 10/2027", "NND0361A", "2027-10"],
    ["B.No NND0361A Exp 10/27", "NND0361A", "2027-10"],
    ["B.No.NND0361A EXP.10/27", "NND0361A", "2027-10"],
    ["batch NND0361A expiry 10/2027", "NND0361A", "2027-10"],
    ["the batch is NND0361A and the expiry is 10/2027", "NND0361A", "2027-10"],
    ["exp 10/27 batch NND0361A", "NND0361A", "2027-10"],
    ["No, it is NND0361B, Oct 2027", "NND0361B", "2027-10"],
    ["GT24001\n08/2027", "GT24001", "2027-08"],
    ["BN 1234 EXP MAR 28", "1234", "2028-03"],
    ["1234 mar 2028", "1234", "2028-03"],
    ["Batch no. AE 2305, expiry date 31/10/2027", "AE 2305", "2027-10-31"],
    ["T/123/24 exp DEC28", "T/123/24", "2028-12"],
    ["B.No. 1234 Mfg 04/2026 Exp 03/2028", "1234", "2028-03"],
    ["1234, mfd 04/26, exp 03/28", "1234", "2028-03"],
  ])("%s", (text, batchLot, expiryDate) => expect(pack(text)).toEqual({ batchLot, expiryDate }));

  it.each([
    ["NND0361B", { batchLot: "NND0361B" }],
    ["batch no 1234", { batchLot: "1234" }],
    ["no, A-123/B", { batchLot: "A-123/B" }],
    ["BN1234", { batchLot: "BN1234" }],
    ["mfg 04/2026, GT24001", { batchLot: "GT24001" }],
    ["03/2028", { expiryDate: "2028-03" }],
    ["EXP: MAR.28", { expiryDate: "2028-03" }],
    ["exp 2028", { expiryDate: "2028" }],
    ["Mfg 04/2026 Exp 03/2028", { expiryDate: "2028-03" }],
  ])("only one of the two: %s", (text, want) => expect(pack(text)).toEqual(want));

  it("never takes the manufacturing date for the expiry", () => {
    for (const text of ["MFG 04/2026", "mfd 04/26", "Mfg. date 04/2026", "manufactured 04/2026", "pkd 04/2026"]) {
      expect(pack(text), text).toEqual({});
      expect(pack(text, ["expiryDate"]), text).toEqual({});
      expect(madeNotExpiry(text), text).toBe(true);
    }
    expect(madeNotExpiry("Exp 03/2028")).toBe(false);
    expect(madeNotExpiry("Mfg 04/2026 Exp 03/2028")).toBe(false);
  });

  it("never takes other words for a batch number", () => {
    for (const text of [
      "exp in 3 months",
      "exp 2 years",
      "1 month left",
      "2 strips",
      "10 tablets",
      "500 mg",
      "500mg",
      "Rs 45.50",
      "MRP 45.50",
      "45.50",
      "see photo 2",
      "photo 2",
      "same as photo 1",
      "2nd one",
      "the 2nd",
      "1st",
      "option 2",
      "not 10/27",
      "not clear, maybe 1234",
      "batch not printed, exp 03/28",
      "not visible",
      "expired",
      "torn",
      "1234 or 1284",
      "1234?",
    ])
      expect(pack(text), text).toEqual({});
  });

  it("leaves two dates with no label, or two batch numbers, to the full reading", () => {
    expect(pack("04/26 03/28")).toEqual({});
    expect(pack("batch 1234 batch 5678")).toEqual({});
    expect(pack("12 34 56")).toEqual({});
  });

  it("reads what was not asked for only beside what was", () => {
    expect(pack("NND0361A exp 10/27", ["batchLot"])).toEqual({ batchLot: "NND0361A", expiryDate: "2027-10" });
    expect(pack("10/27", ["batchLot"])).toEqual({});
    expect(pack("1234", ["expiryDate"])).toEqual({});
    expect(pack("exp 10/27", ["batchLot"])).toEqual({ expiryDate: "2027-10" });
  });
});

describe("the day something happened, when the answer says nothing else", () => {
  // Sunday 20 December 2026; the medicine was started on the 13th and the rash began on the 15th.
  const anchors = {
    today: "2026-12-20",
    now: "11:30",
    prescriptions: ["2026-12-12"],
    reactionStart: "2026-12-15",
    medicineStarts: [{ name: "Amoxicillin", date: "2026-12-13" }],
  };
  const day = (field: string, text: string) => dayAnswered(field, text, anchors, "Itchy rash")?.date ?? null;

  it.each([
    ["reactionStopDate", "yesterday", "2026-12-19"],
    ["reactionStopDate", "18/12/2026", "2026-12-18"],
    ["reactionStopDate", "resolved on 18/12", "2026-12-18"],
    ["reactionStopDate", "It went away 2 days ago", "2026-12-18"],
    ["reactionStopDate", "rash gone since yesterday", "2026-12-19"],
    ["reactionStopDate", "completely fine since 2 days", "2026-12-18"],
    ["reactionStopDate", "after 3 days of the rash", "2026-12-18"],
    ["reactionStopDate", "2 days after it started", "2026-12-17"],
    ["reactionStopDate", "patient recovered yesterday evening", "2026-12-19"],
    ["reactionStartDate", "this morning", "2026-12-20"],
    ["reactionStartDate", "started last night", "2026-12-19"],
    ["reactionStartDate", "two days after starting amoxicillin", "2026-12-15"],
    ["reactionStartDate", "30 minutes after the tablet", "2026-12-13"],
    ["reactionStartDate", "after 2 days of taking the medicine", "2026-12-15"],
    ["reactionStartDate", "2 days after the first dose", "2026-12-15"],
    ["reactionStartDate", "3 days after the prescription", "2026-12-15"],
    ["deathDate", "died yesterday", "2026-12-19"],
    ["startDate", "about 3 days back", "2026-12-17"],
    ["stopDate", "stopped 2 days after the rash", "2026-12-17"],
    ["stopDate", "he took it till yesterday", "2026-12-19"],
  ])("%s: %s", (field, text, date) => expect(day(field, text)).toBe(date));

  it.each([
    ["reactionStopDate", "still has rash today"],
    ["reactionStopDate", "still present today"],
    ["reactionStopDate", "still there but less since yesterday"],
    ["reactionStopDate", "not yet stopped, was better yesterday"],
    ["reactionStopDate", "not gone till today"],
    ["reactionStopDate", "improving since 2 days"],
    ["reactionStopDate", "slight itching today"],
    ["reactionStopDate", "itching stopped yesterday but rash still there"],
    ["reactionStopDate", "it started 2 days ago"],
    ["reactionStopDate", "yesterday, after Combiflam"],
    ["reactionStopDate", "today or yesterday"],
    ["reactionStopDate", "maybe yesterday"],
    ["stopDate", "not stopped till today"],
    ["stopDate", "still taking, last dose today"],
    ["startDate", "started yesterday, stopped today"],
    ["startDate", "took it once last month and again 3 days ago"],
    ["startDate", "not yesterday, the day before"],
    ["startDate", "stopped yesterday"],
    ["reactionStartDate", "resolved yesterday"],
    ["reactionStartDate", "2 days after combiflam"],
  ])("leaves to the full reading: %s: %s", (field, text) => expect(day(field, text)).toBeNull());

  it("keeps 'about' with the date", () =>
    expect(dayAnswered("reactionStartDate", "about 3 days ago", anchors)).toEqual({
      date: "2026-12-17",
      approximate: true,
    }));
});

describe("the medicine typed when its name was hard to read", () => {
  it.each([
    ["Cefaprime 500", "Cefaprime 500"],
    ["its Yees D", "Yees D"],
    ["it's Yees D", "Yees D"],
    ["No, the name is Yees D", "Yees D"],
    ["name is Yees-D.", "Yees-D"],
    ["no its cefaprime", "cefaprime"],
    ["the tablet is Dolo 650", "Dolo 650"],
    ["wrong, Dolo 650", "Dolo 650"],
    ["correct spelling is Cefaprim", "Cefaprim"],
    ["Tab. Dolo-650 mg", "Tab. Dolo-650 mg"],
    ["No-Spa 40 mg", "No-Spa 40 mg"],
    ["Yees D tablet", "Yees D tablet"],
    ["COVID vaccine", "COVID vaccine"],
    // How old the patient is, typed before the name.
    ["40 yrs old, Zorvix 10", "Zorvix 10"],
    ["40 years old female, Zorvix 10", "Zorvix 10"],
    ["aged 40, Zorvix 10", "Zorvix 10"],
    ["Zorvix 40", "Zorvix 40"],
  ])("%s", (text, name) => expect(nameTyped(text)).toBe(name));
  it.each([
    "same",
    "same as before",
    "not Yees D",
    "see the photo",
    "yes but 500 not 250",
    "Yees D or Yees P",
    "Yees D?",
    "both",
    "none of these",
    "the antibiotic",
    "the injection given yesterday",
    "500 mg",
    "tablet",
    "not clear",
    "maybe Yees D",
    "40 years",
    "aged 40",
    "he is 40 years old",
    "6 months old",
    "for 3 months",
    "for 3 days",
    "after 2 days",
    "10 days ago",
    "for two weeks now",
  ])("gives no name: %s", (text) => expect(nameTyped(text)).toBeNull());
  it("tells a kind of medicine from a name, in any script", () => {
    for (const kind of ["the antibiotic", "a painkiller tablet", "none of these"])
      expect(onlyKind(kind), kind).toBe(true);
    for (const name of ["क्रोसिन", "ORS", "5-FU", "Iron"]) expect(onlyKind(name), name).toBe(false);
  });
});

describe("the suspected medicine, typed instead of tapped", () => {
  const offered = ["Amoxicillin", "Paracetamol"];
  it.each([
    ["Amoxicillin", ["Amoxicillin"]],
    ["amoxycillin 500 mg", ["Amoxicillin"]],
    ["Cap Amox", ["Amoxicillin"]],
    ["I think it is amoxicillin", ["Amoxicillin"]],
    ["the rash was caused by amoxicillin", ["Amoxicillin"]],
    ["Dolo 650", ["Paracetamol"]],
    ["both", ["Amoxicillin", "Paracetamol"]],
    ["both of them", ["Amoxicillin", "Paracetamol"]],
    ["All are suspected", ["Amoxicillin", "Paracetamol"]],
    ["paracetamol and amoxicillin", ["Amoxicillin", "Paracetamol"]],
    ["paracetamol, not amoxicillin", ["Paracetamol"]],
    ["not amoxicillin but paracetamol", ["Paracetamol"]],
  ])("%s", (text, names) => expect(suspectsNamed(text, offered)).toEqual(names));
  it.each([
    "not amoxicillin",
    "Amoxicillin was not the cause",
    "anything but amoxicillin",
    "none of these",
    "the antibiotic",
    "amoxicillin was stopped",
    "amoxicillin or paracetamol",
    "amoxicillin and ibuprofen",
    "not amoxicillin and paracetamol",
    "not amoxicillin & paracetamol",
    "not sure",
    "yes",
  ])("is read in full: %s", (text) => expect(suspectsNamed(text, offered)).toBeNull());
  it("takes 'both' only for two, and keeps a combination whole", () => {
    expect(suspectsNamed("both", ["Amoxicillin", "Paracetamol", "Ibuprofen"])).toBeNull();
    expect(suspectsNamed("amoxicillin and clavulanic acid", ["Amoxicillin and Clavulanic Acid", "Ibuprofen"])).toEqual([
      "Amoxicillin and Clavulanic Acid",
    ]);
  });
});

describe("the offered medicines that are said not to be the suspected one", () => {
  const offered = ["Amoxicillin 500 mg", "Paracetamol", "Ibuprofen"];
  it.each([
    ["not amoxicillin", ["Amoxicillin 500 mg"]],
    ["Not paracetamol.", ["Paracetamol"]],
    ["paracetamol is not suspected", ["Paracetamol"]],
    ["it was not the paracetamol", ["Paracetamol"]],
    ["Amoxicillin was not the cause", ["Amoxicillin 500 mg"]],
    ["it wasn't ibuprofen", ["Ibuprofen"]],
    ["not paracetamol or ibuprofen", ["Paracetamol", "Ibuprofen"]],
    ["not paracetamol, not ibuprofen", ["Paracetamol", "Ibuprofen"]],
    ["neither paracetamol nor ibuprofen", ["Paracetamol", "Ibuprofen"]],
    ["none of these", offered],
    ["none of them", offered],
    ["None", offered],
    ["none of the above", offered],
    ["not these", offered],
    ["it isn't any of these", offered],
    ["No, none of them.", offered],
    ["No, it was not paracetamol", ["Paracetamol"]],
    ["I don't think it was paracetamol", ["Paracetamol"]],
    ["paracetamol did not cause it", ["Paracetamol"]],
    ["not paracetamol and not ibuprofen", ["Paracetamol", "Ibuprofen"]],
  ])("%s", (text, names) => expect(suspectsDenied(text, offered)).toEqual(names));
  it.each([
    "paracetamol",
    "not paracetamol but ibuprofen",
    "not paracetamol, amoxicillin",
    "paracetamol, not ibuprofen",
    "not paracetamol and ibuprofen",
    "not paracetamol, ibuprofen or amoxicillin",
    "not paracetamol but ibuprofen or amoxicillin",
    "not sure",
    "no",
    "not only paracetamol",
    "not cetirizine",
    "paracetamol was not given",
    "not known",
    "anything but amoxicillin",
    "",
  ])("says something else: %s", (text) => expect(suspectsDenied(text, offered)).toBeNull());
  it("takes no, and neither, only for the number of medicines they fit", () => {
    expect(suspectsDenied("no", ["Paracetamol"])).toEqual(["Paracetamol"]);
    for (const text of ["No, it is not", "it isn't", "not suspected", "I don't think so"])
      expect(suspectsDenied(text, ["Paracetamol"]), text).toEqual(["Paracetamol"]);
    for (const text of ["it is not", "I don't think so", "not suspected"])
      expect(suspectsDenied(text, offered), text).toBeNull();
    expect(
      suspectsDenied("not amoxicillin and clavulanic acid", ["Amoxicillin and Clavulanic Acid", "Ibuprofen"]),
    ).toEqual(["Amoxicillin and Clavulanic Acid"]);
    expect(suspectsDenied("neither", ["Paracetamol", "Ibuprofen"])).toEqual(["Paracetamol", "Ibuprofen"]);
    expect(suspectsDenied("neither", offered)).toBeNull();
    expect(suspectsDenied("none", [])).toBeNull();
  });
});

describe("a role or a treatment that is denied", () => {
  const given = (text: string) => treatmentStated(text, (part) => /cetirizine/i.test(part), "Rash");
  it("is not a treatment of the reaction", () => {
    for (const text of [
      "cetirizine was not given for the rash",
      "no cetirizine given for rash",
      "patient refused cetirizine",
      "cetirizine has not been started",
      "didn't take cetirizine for the itching",
    ])
      expect(given(text), text).toBe(false);
    for (const text of [
      "cetirizine given for the rash",
      "given cetirizine for the itching, no relief",
      "cetirizine given for rash but not relieved",
      "not admitted, cetirizine given",
    ])
      expect(given(text), text).toBe(true);
  });
  it("is not a suspicion", () => {
    for (const text of [
      "amoxicillin is not suspected",
      "rash was not caused by amoxicillin",
      "rash not due to amoxicillin",
      "amoxicillin was not the cause",
      "amoxicillin was not stopped",
    ])
      expect(roleStated("SUSPECTED", text, "Amoxicillin"), text).toBe(false);
    for (const text of [
      "rash after amoxicillin",
      "developed rash, not itching, after amoxicillin",
      "amoxicillin stopped, not given again",
      "amoxicillin suspected",
    ])
      expect(roleStated("SUSPECTED", text, "Amoxicillin"), text).toBe(true);
    expect(roleStated("CONCOMITANT", "not on metformin regularly", "Metformin")).toBe(false);
    expect(roleStated("CONCOMITANT", "takes metformin regularly", "Metformin")).toBe(true);
  });
  it("is the one medicine that caused it only when the words say so", () => {
    for (const text of [
      "It was amoxicillin that caused it",
      "amoxicillin is the suspected medicine",
      "The doctor now suspects amoxicillin",
      "rash due to amoxicillin",
      "It was a reaction to amoxicillin",
      "amoxicillin is responsible",
    ])
      expect(causeStated(text, "Amoxicillin"), text).toBe(true);
    for (const text of [
      "amoxicillin stopped",
      "amoxicillin was stopped because of the rash",
      "amoxicillin stopped due to itching",
      "rash after amoxicillin",
      "amoxicillin is suspected too",
      "amoxicillin or ibuprofen caused it",
      "amoxicillin may have caused it",
      "amoxicillin was not the cause",
      "ibuprofen caused it",
      "Amoxicillin was given for fever. The cause is not known.",
      // What happened before is the history, not the cause of this reaction.
      "She is allergic to amoxicillin",
      "known reaction to amoxicillin",
      "h/o rash due to amoxicillin",
      "She had a reaction to amoxicillin in 2019",
      "amoxicillin caused a rash in childhood",
      "a rash caused by amoxicillin two years ago",
    ])
      expect(causeStated(text, "Amoxicillin"), text).toBe(false);
  });
});

describe("several names typed in one answer", () => {
  it.each([
    ["Zorvix 80 and Nuvix 10", ["Zorvix 80", "Nuvix 10"]],
    ["Zorvix 80, Nuvix 10", ["Zorvix 80", "Nuvix 10"]],
    ["zorvix 80 & nuvix 10.", ["zorvix 80", "nuvix 10"]],
    ["Zorvix 80, Nuvix 10 and Velpran SR 20", ["Zorvix 80", "Nuvix 10", "Velpran SR 20"]],
    ["Zorvix 40/5 and Nuvix 10mg", ["Zorvix 40/5", "Nuvix 10mg"]],
  ])("%s", (answer, names) => {
    expect(namesInList(answer)).toEqual(names);
  });

  // One product, or not clearly several: as typed, as before.
  it.each([
    "Zorvix 80",
    "Zorvix 40 + 5",
    "Telmisartan 40 + Amlodipine 5",
    "Zorvix 80 and 40",
    "Zorvix and Nuvix 10",
    "Zorvix 80, not Nuvix 10",
    "Zorvix 80 but not Nuvix 10",
    "Zorvix 80 or Nuvix 10",
    "Zorvix 80, Nuvix 10 or Velpran 20",
    "Zorvix 80 and then 10",
    "Zorvix 80 and day 3",
  ])("stays one: %s", (answer) => {
    expect(namesInList(answer)).toEqual([answer]);
  });
});

describe("a brand typed with its contents in brackets", () => {
  it.each([
    ["Zorvix 40 (Telmisartan 40 mg)", "Zorvix 40 (Telmisartan 40 mg)"],
    ["Crocin 500 (Paracetamol 500 mg)", "Crocin 500 (Paracetamol 500 mg)"],
    ["Zorvix (telmisartan) 40 mg", "Zorvix (telmisartan) 40 mg"],
    ["Tab Zorvix 40 (Telmisartan)", "Zorvix 40 (Telmisartan)"],
    ["Zorvix AM (Telmisartan 40 mg + Amlodipine 5 mg)", "Zorvix AM (Telmisartan 40 mg + Amlodipine 5 mg)"],
    ["Zorvix 500 (Paracetamol Tablets IP 500 mg)", "Zorvix 500 (Paracetamol Tablets IP 500 mg)"],
  ])("is one name: %s", (answer, name) => {
    expect(nameWithContents(answer)).toBe(name);
  });
  it.each([
    "Zorvix 40",
    "Zorvix 40 (stopped)",
    "Zorvix 40 (since Monday)",
    "Zorvix 40 (not Telmisartan)",
    "Zorvix 40 (with Telmisartan)",
    "Zorvix 40 (stopped Telmisartan)",
    "Zorvix 40 (Telmisartan stopped)",
    "Zorvix 40 (instead of Telmisartan)",
    "Zorvix 40 (allergic to Telmisartan)",
    "Zorvix 650 (Dolo 650)",
    "Zorvix 40 and Nuvix 10 (Telmisartan)",
    "(Telmisartan 40 mg)",
  ])("is not read into: %s", (answer) => {
    expect(nameWithContents(answer)).toBeNull();
  });
});
