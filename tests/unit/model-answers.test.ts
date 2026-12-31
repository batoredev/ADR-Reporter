// What the AI read from a typed answer, held to the words of that answer. The readings here are ones the chat model
// really gave in the live test of 20 December 2026; it often quotes the whole message, so its quotes prove little.
import { describe, expect, it } from "vitest";
import { heldToWords, type ReadValue } from "@/lib/domain/model-answers";

const anchors = { today: "2026-12-20", now: "12:00" };
/** The AI's reading of a message: [field, value], or [field, value, quote]; the whole message is the usual quote. */
function read(message: string, values: [string, string, string?][], asked: string[] = [], entityName = "Amoxicillin") {
  const CASE = /^(?:reaction|medicalHistory|deathDate|outcome|additional)/;
  const given = values.map(([field, value, sourceText = message]): ReadValue => ({
    entity: CASE.test(field) ? "case" : "medicine",
    entityName: CASE.test(field) ? "" : entityName,
    field,
    value,
    sourceText,
    approximate: false,
    uncertain: false,
  }));
  return Object.fromEntries(heldToWords(message, given, { anchors, asked }).map((u) => [u.field, u.value]));
}
const TREATMENT = ["reactionManagement", "medicalHistory"];

describe("treatment and history are written in the reporter's words", () => {
  it.each<[string, string, string, string, string]>([
    [
      "no treatment. CKD stage 3.",
      "Amlodipine 10 mg dose reduced; no other treatment given for the reaction (as per latest message: 'no treatment')",
      "Chronic kidney disease (CKD) stage 3",
      "No treatment given",
      "CKD stage 3",
    ],
    [
      "No specific treatment. He also takes Tab Clopidogrel 75 mg daily.",
      "Atorvastatin 40 mg stopped; No specific treatment.",
      "Clopidogrel (for anticoagulation)",
      "No specific treatment",
      "He also takes Tab Clopidogrel 75 mg daily",
    ],
    [
      "patient refused cetirizine, no allergies",
      "Patient refused cetirizine (treatment for reaction)",
      "No allergies, no long-term illnesses (as per patient)",
      "patient refused cetirizine",
      "no allergies",
    ],
    [
      "cetirizine was advised but not given, known diabetic",
      "Cetirizine (oral) was advised but not given for the reaction; no treatment administered",
      "Diabetes mellitus (known)",
      "cetirizine was advised but not given",
      "known diabetic",
    ],
    [
      "We gave her Tab Cetirizine 10 mg. She has asthma.",
      "Ciprofloxacin stopped; Tab Cetirizine 10 mg given for reaction management (oral, once daily)",
      "Bronchial asthma (known case of)",
      "We gave her Tab Cetirizine 10 mg",
      "She has asthma",
    ],
    [
      "Inj Avil 1 amp IM stat. Known hypertensive.",
      "Augmentin stopped; Inj Avil 1 amp IM stat. Known hypertensive.",
      "Known hypertensive.",
      "Inj Avil 1 amp IM stat",
      "Known hypertensive",
    ],
    [
      "Inj Promethazine given. No past illness.",
      "Domperidone stopped; Inj Promethazine given (treatment for reaction).",
      "No past illness",
      "Inj Promethazine given",
      "No past illness",
    ],
    [
      "Adrenaline, IV fluids and CPR were given. CKD on dialysis.",
      "Iron sucrose stopped; Adrenaline, IV fluids and CPR were given.",
      "CKD on dialysis",
      "Adrenaline, IV fluids and CPR were given",
      "CKD on dialysis",
    ],
    [
      "Oral glucose given. Known diabetic for 10 years, also on metformin 500 mg twice daily; allergic to sulfa drugs.",
      "Oral glucose given",
      "Type 2 diabetes for 10 years on metformin; sulfa allergy",
      "Oral glucose given",
      "Known diabetic for 10 years, also on metformin 500 mg twice daily; allergic to sulfa drugs",
    ],
    [
      "Supportive care only. Occasional alcohol.",
      "Supportive care only",
      "Occasional alcohol",
      "Supportive care only",
      "Occasional alcohol",
    ],
    [
      "k/c/o HTN on T. Amlodipine; given avil",
      "Avil given",
      "Hypertension",
      "given avil",
      "k/c/o HTN on T. Amlodipine",
    ],
  ])("%s", (message, management, history, treated, known) =>
    expect(
      read(
        message,
        [
          ["reactionManagement", management],
          ["medicalHistory", history],
        ],
        TREATMENT,
      ),
    ).toEqual({ reactionManagement: treated, medicalHistory: known }),
  );
  it("keeps a reading made of the reporter's words", () => {
    const message = "Pt RK 34 F known diabetic, amoxicillin stopped on 4/11, Avil IM given, recovered";
    expect(read(message, [["reactionManagement", "Amoxicillin stopped; Avil IM given"]])).toEqual({
      reactionManagement: "Amoxicillin stopped; Avil IM given",
    });
    expect(read(message, [["medicalHistory", "Diabetic"]])).toEqual({ medicalHistory: "Diabetic" });
  });
  it("keeps the history out of the treatment when the AI read no history", () => {
    const value = "Cetirizine 10 mg given";
    expect(read("Cetirizine 10 mg given. No other illness.", [["reactionManagement", value]], TREATMENT)).toEqual({
      reactionManagement: value,
    });
    expect(read("She is asthmatic. Avil given.", [["reactionManagement", "Avil"]], TREATMENT)).toEqual({
      reactionManagement: "Avil given",
    });
  });
  it("keeps the treatment out of the history when the AI read only the history", () => {
    for (const [message, value, known] of [
      ["T. Cetrizine 10mg HS x 3 days. Allergic to penicillin.", "Allergic to penicillin", "Allergic to penicillin"],
      ["Tab Levocetirizine 5 mg OD given; k/c/o epilepsy", "Epilepsy", "k/c/o epilepsy"],
      ["We gave her Tab Cetirizine 10 mg. She has asthma.", "Bronchial asthma", "She has asthma"],
      ["Sugar patient. Avil given.", "Diabetes mellitus", "Sugar patient"],
    ])
      expect(read(message, [["medicalHistory", value]], TREATMENT), message).toEqual({ medicalHistory: known });
  });
  it("finds the history told in words the AI did not repeat", () => {
    const both = (message: string, management: string, history: string) =>
      read(
        message,
        [
          ["reactionManagement", management],
          ["medicalHistory", history],
        ],
        TREATMENT,
      );
    expect(both("Avil given. Sugar patient.", "Avil given", "Diabetes mellitus")).toEqual({
      reactionManagement: "Avil given",
      medicalHistory: "Sugar patient",
    });
    expect(both("Known diabetic, also on metformin 500 mg. Avil given", "Avil", "Diabetes")).toEqual({
      reactionManagement: "Avil given",
      medicalHistory: "Known diabetic, also on metformin 500 mg",
    });
  });
  it("keeps an illness the AI put in its own words, with what stands beside it", () => {
    const message = "Got loose motions, ORS given. He is a sugar patient, kidney stone in 2019";
    expect(
      read(message, [
        ["reactionManagement", "ORS given", "ORS given"],
        ["medicalHistory", "Diabetic, kidney stone in 2019", "He is a sugar patient, kidney stone in 2019"],
      ]),
    ).toEqual({ reactionManagement: "ORS given", medicalHistory: "He is a sugar patient, kidney stone in 2019" });
  });

  it("does not take the reaction for a treatment because it names a medicine", () => {
    const message = "swelling of lips with ibuprofen, inj hydrocort and avil given stat, no past illness";
    expect(
      read(
        message,
        [
          ["reactionTerms", "Swelling of lips", "swelling of lips"],
          ["reactionManagement", "Inj hydrocortisone and Avil given stat", "inj hydrocort and avil given stat"],
          ["medicalHistory", "No past illness", "no past illness"],
        ],
        TREATMENT,
      ),
    ).toEqual({
      reactionTerms: "Swelling of lips",
      reactionManagement: "inj hydrocort and avil given stat",
      medicalHistory: "no past illness",
    });
  });

  it("keeps a treatment in unusual words that stands after the reaction", () => {
    expect(
      read(
        "swelling of lips with ibuprofen, kept in the ward overnight",
        [
          ["reactionTerms", "Swelling of lips", "swelling of lips"],
          ["reactionManagement", "Hospitalised"],
        ],
        TREATMENT,
      ).reactionManagement,
    ).toBe("kept in the ward overnight");
  });

  it("never turns a denial round", () => {
    expect(read("not allergic to penicillin", [["medicalHistory", "Allergic to penicillin"]])).toEqual({
      medicalHistory: "not allergic to penicillin",
    });
    expect(read("no diabetes", [["medicalHistory", "Diabetes"]])).toEqual({ medicalHistory: "no diabetes" });
  });
  it("leaves out a history nobody gave", () => {
    expect(read("rash on arms", [["medicalHistory", "No known allergies"]])).toEqual({});
  });
});

describe("the reaction is stored without the medicine and the date", () => {
  it.each([
    [
      "Vomiting and metallic taste after metronidazole and ciprofloxacin, from 21/11/2026",
      "Vomiting and metallic taste",
    ],
    ["high fever and excessive crying after vaccination yesterday", "high fever and excessive crying"],
    ["Itchy rash since 3 days", "Itchy rash"],
    ["rash within 20 minutes of the injection", "rash"],
    ["swelling of lips 2 hours after taking Brufen", "swelling of lips"],
    ["Rash on arms", "Rash on arms"],
    ["Rash over back since yesterday", "Rash over back"],
    ["itching at night", "itching at night"],
    ["pain on walking", "pain on walking"],
    ["blood sugar 42 mg/dl", "blood sugar 42 mg/dl"],
    ["bleeding from gums", "bleeding from gums"],
    ["breathlessness with swelling of face", "breathlessness with swelling of face"],
    ["vomiting after food", "vomiting after food"],
  ])("%s", (said, reaction) => expect(read(said, [["reactionTerms", said]])).toEqual({ reactionTerms: reaction }));
});

describe("dose, frequency, route and reason", () => {
  it.each<[string, string, string, string | undefined]>([
    [
      "dose",
      "2 sprays in each nostril at night since 15/11/2026 for allergic rhinitis",
      "2 sprays in each nostril at night since 15/11/2026 for allergic rhinitis",
      "2 sprays in each nostril",
    ],
    ["dose", "400 mg orally thrice daily for diarrhoea", "400 mg orally thrice daily", "400 mg"],
    ["dose", "1 amp IM stat", "1 amp IM stat", "1 amp"],
    ["dose", "one tablet twice daily", "1 tablet", "1 tablet"],
    ["dose", "half tablet OD", "half tablet", "half tablet"],
    ["dose", "for fever", "500 mg", undefined],
    ["dose", "at night", "at night", undefined],
    ["frequency", "400 mg once orally today for headache", "OD", "once"],
    ["frequency", "500 mg single dose", "OD", "once"],
    ["frequency", "10 mg once daily", "OD", "OD"],
    ["frequency", "5 mg every morning", "OD", "OD"],
    ["frequency", "5 mg for headache", "OD", undefined],
    ["frequency", "200 mg IV infusion once on 18/11/2026 for iron deficiency anaemia", "once", "once"],
    ["frequency", "0.5 ml IM, single dose", "Single dose", "Single dose"],
    ["frequency", "1-0-1 for 5 days", "twice a day", "twice a day"],
    ["frequency", "morning and evening", "BD", "BD"],
    ["indication", "75 mg daily", "anticoagulation", undefined],
    ["indication", "10 mg OD for HTN", "Hypertension", "HTN"],
    ["indication", "for type 2 diabetes", "Type 2 diabetes", "Type 2 diabetes"],
    ["route", "75 mg daily", "Oral", undefined],
    ["route", "1 tablet daily", "Oral", "Oral"],
    ["route", "by mouth daily", "Oral", "Oral"],
    ["manufacturer", "batch NND0361A", "Cipla Ltd", undefined],
    ["manufacturer", "made by cipla", "Cipla", "Cipla"],
  ])("%s from %j, read as %j", (field, message, value, kept) =>
    expect(read(message, [[field, value]])).toEqual(kept === undefined ? {} : { [field]: kept }),
  );
  it("never cuts a dose of two amounts in the middle", () => {
    expect(read("1 tab in morning and 2 at night", [["dose", "1 tablet in morning and 2 at night"]])).toEqual({
      dose: "1 tablet in morning and 2 at night",
    });
    expect(read("1 tab at night since 15/11/2026", [["dose", "1 tab at night since 15/11/2026"]])).toEqual({
      dose: "1 tab",
    });
  });

  it("takes the route from the medicine's own form", () =>
    expect(read("twice daily", [["route", "Oral"]], [], "Cap Amoxicillin 500")).toEqual({ route: "Oral" }));
});

describe("a date must be one the reporter gave", () => {
  it.each<[string, [string, string][], Record<string, string>, string[]?]>([
    // Live: no word about stopping, and the AI gave today.
    [
      "2 mg orally once daily before breakfast, since 12/11/2026, for type 2 diabetes",
      [
        ["startDate", "2026-11-12"],
        ["stopDate", "2026-12-20"],
      ],
      { startDate: "2026-11-12" },
    ],
    ["2 sprays at night since 15/11/2026", [["stopDate", "2026-11-15"]], {}],
    ["500 mg TDS for fever", [["startDate", "2026-12-20"]], {}],
    // One dose begins and ends on its day.
    ...["1 g IV once daily, given only on", "0.5 ml intramuscular, single dose on", "200 mg IV infusion once on"].map(
      (said): [string, [string, string][], Record<string, string>] => [
        `${said} 24/11/2026, for infection`,
        [
          ["startDate", "2026-11-24"],
          ["stopDate", "2026-11-24"],
        ],
        { startDate: "2026-11-24", stopDate: "2026-11-24" },
      ],
    ),
    ["500 mg once daily from 12/11/2026", [["stopDate", "2026-11-12"]], {}],
    // The end is told by the other date; the AI's date is kept and marked for a look.
    [
      "One tablet twice a day, started 21/11/2026, for a urinary infection; stopped after the first dose",
      [["stopDate", "2026-11-21"]],
      { stopDate: "2026-11-21" },
    ],
    ["Amoxicillin stopped. Rash started on 12/12/2026", [["stopDate", "2026-12-12"]], {}],
    ["rash all over the body", [["reactionStartDate", "2026-12-20"]], {}],
    ["patient died", [["deathDate", "2026-12-20"]], {}],
    ["patient died on 18/11/2026", [["deathDate", "2026-11-18"]], { deathDate: "2026-11-18" }],
    [
      "Itching started 3 days ago and stopped yesterday",
      [
        ["reactionStartDate", "2026-12-17"],
        ["reactionStopDate", "2026-12-19"],
      ],
      { reactionStartDate: "2026-12-17", reactionStopDate: "2026-12-19" },
    ],
    // The AI's own arithmetic is not used.
    [
      "Itching started 3 days ago and stopped yesterday",
      [
        ["reactionStartDate", "2026-12-16"],
        ["reactionStopDate", "2026-12-18"],
      ],
      { reactionStartDate: "2026-12-17", reactionStopDate: "2026-12-19" },
    ],
    [
      "500 mg TDS from 8/11/2026 to 11/11/2026",
      [
        ["startDate", "2026-11-08"],
        ["stopDate", "2026-11-11"],
      ],
      { startDate: "2026-11-08", stopDate: "2026-11-11" },
    ],
    [
      "20/11/2026 - 23/11/2026",
      [
        ["startDate", "2026-11-20"],
        ["stopDate", "2026-11-23"],
      ],
      { startDate: "2026-11-20", stopDate: "2026-11-23" },
    ],
    ["rash resolved on 12/12/2026", [["reactionStartDate", "2026-12-12"]], {}],
    [
      "stopped amoxicillin on 12/12/2026 when the rash appeared",
      [
        ["reactionStartDate", "2026-12-12"],
        ["stopDate", "2026-12-12"],
      ],
      { reactionStartDate: "2026-12-12", stopDate: "2026-12-12" },
    ],
    // Words no fixed rule can read are left to the AI; the app marks such a date for a look.
    ["rash started on Diwali", [["reactionStartDate", "2026-11-08"]], { reactionStartDate: "2026-11-08" }],
    ["started a few days back", [["startDate", "2026-12-17"]], { startDate: "2026-12-17" }],
    ["from 20/11/2026 for 5 days", [["stopDate", "2026-11-25"]], { stopDate: "2026-11-25" }],
    ["she was seen by the doctor on 18/12/2026", [["reactionStopDate", "2026-12-18"]], {}],
    [
      "doctor saw it was clear on 18/12/2026",
      [["reactionStopDate", "2026-12-18"]],
      { reactionStopDate: "2026-12-18" },
      ["reactionStopDate"],
    ],
  ])("%s %j", (message, values, kept, asked = []) => expect(read(message, values, asked)).toEqual(kept));
});

describe("the words that gave a value are kept with it", () => {
  const quotes = (message: string, values: [string, string][], asked: string[] = []) =>
    heldToWords(
      message,
      values.map(([field, value]) => ({
        entity: "case",
        entityName: "",
        field,
        value,
        sourceText: message,
        approximate: false,
        uncertain: false,
      })),
      { anchors, asked },
    ).map((u) => u.sourceText);
  it("is each date's own words, not the whole message", () => {
    expect(
      quotes("Itching started 3 days ago and stopped yesterday", [
        ["reactionStartDate", "2026-12-17"],
        ["reactionStopDate", "2026-12-19"],
      ]),
    ).toEqual(["3 days ago", "yesterday"]);
    expect(
      quotes("from 20/11/2026 to 23/11/2026", [
        ["reactionStartDate", "2026-11-20"],
        ["reactionStopDate", "2026-11-23"],
      ]),
    ).toEqual(["from 20/11/2026", "to 23/11/2026"]);
  });
  it("marks a date that is told by another one", () => {
    const [u] = heldToWords(
      "started 21/11/2026; stopped after the first dose",
      [
        {
          entity: "medicine",
          entityName: "Ciprofloxacin",
          field: "stopDate",
          value: "2026-11-21",
          sourceText: "started 21/11/2026; stopped after the first dose",
          approximate: false,
          uncertain: false,
        },
      ],
      { anchors },
    );
    expect([u.value, u.uncertain]).toEqual(["2026-11-21", true]);
  });
  it("is the part that tells the treatment, and the part that tells the history", () =>
    expect(
      quotes(
        "Avil given. Known diabetic.",
        [
          ["reactionManagement", "Avil injected"],
          ["medicalHistory", "Type 2 diabetes mellitus"],
        ],
        TREATMENT,
      ),
    ).toEqual(["Avil given", "Known diabetic"]));
});

describe("what is still there has no end date", () => {
  it.each([
    "still has slight rash today",
    "still slight itching today",
    "slight rash present today",
    "rash not fully gone today",
    "itching persists today",
    "rash hasn't resolved today",
    "rash resolved but itching is still there today",
    "recovering since yesterday",
  ])("%s", (message) =>
    expect(read(message, [["reactionStopDate", "2026-12-20"]], ["reactionStopDate"])).toEqual({
      reactionOngoing: "true",
    }),
  );
  it.each([
    ["still had rash on 14/12/2026, resolved on 16/12/2026", "2026-12-16"],
    ["slight rash, resolved today", "2026-12-20"],
    ["rash was there till yesterday", "2026-12-19"],
    ["no longer present since yesterday", "2026-12-19"],
  ])("but %s", (message, date) =>
    expect(read(message, [["reactionStopDate", date]], ["reactionStopDate"])).toEqual({ reactionStopDate: date }),
  );
  it("is the same for a medicine", () => {
    expect(read("he is still taking it today", [["stopDate", "2026-12-20"]], ["stopDate"])).toEqual({
      ongoing: "true",
    });
    expect(read("not stopped yet", [["stopDate", "2026-12-20"]], ["stopDate"])).toEqual({ ongoing: "true" });
    expect(read("not continued after 16/12/2026", [["stopDate", "2026-12-16"]], ["stopDate"])).toEqual({
      stopDate: "2026-12-16",
    });
  });
});

describe("an age is one that the reporter gave", () => {
  const NAME = ["name"];
  const aged = (message: string, age: string, asked: string[], medicines: string[] = [], unit = "YEARS") =>
    heldToWords(
      message,
      [
        ["ageValue", age],
        ["ageUnit", unit],
      ].map(([field, value]) => ({
        entity: "case",
        entityName: "",
        field,
        value,
        sourceText: message,
        approximate: false,
        uncertain: false,
      })),
      { anchors, asked, medicines },
    ).map((u) => u.field);

  it.each([
    ["20", "20"],
    ["5", "5"],
    ["40 mg", "40"],
    ["2 tablets", "2"],
    ["Zorvix 20", "20"],
    ["Dolo 650", "650"],
    ["10 ml twice daily", "10"],
    ["for 3 days", "3"],
    ["rash for 10 years", "10"],
    ["Room 12", "12"],
  ])("a number in answer to which medicine it was is none: %s", (message, age) =>
    expect(aged(message, age, NAME)).toEqual([]),
  );

  it.each([
    ["aged 40", "40", "YEARS"],
    ["40 years", "40", "YEARS"],
    ["he is 40", "40", "YEARS"],
    ["40 M", "40", "YEARS"],
    ["40/F", "40", "YEARS"],
    ["40 yrs old, Zorvix 10", "40", "YEARS"],
    ["6 months old", "6", "MONTHS"],
    ["age 7 months", "7", "MONTHS"],
  ])("the words say it, whatever was asked: %s", (message, age, unit) =>
    expect(aged(message, age, NAME, [], unit)).toEqual(["ageValue", "ageUnit"]),
  );

  it("is a number alone when the age was asked for", () => {
    expect(aged("40", "40", ["patient"])).toContain("ageValue");
    expect(aged("R.K. 40", "40", ["patient"])).toContain("ageValue");
  });

  it.each([
    ["40 mg", "40", []],
    ["2 tablets", "2", []],
    ["for 3 days", "3", []],
    ["Zorvix 20", "20", ["Zorvix 20"]],
  ])("is no amount of a medicine even then: %s", (message, age, medicines) =>
    expect(aged(message, age, ["patient"], medicines)).toEqual([]),
  );

  it("leaves everything else of the answer as it was read", () =>
    expect(read("Zorvix 20, 1 tablet daily", [["dose", "1 tablet"]], NAME, "Zorvix 20")).toMatchObject({
      dose: "1 tablet",
    }));
});

describe("a very long message does not keep the server busy", () => {
  it.each([
    ["a story", "she had some itching and redness over arms since 2 days and then ".repeat(60)],
    ["hundreds of short parts", "rash, itching, ".repeat(260)],
    ["over a thousand parts", "a, ".repeat(1300)],
    ["a run of spaces", `rash${" ".repeat(3900)}on 14/12/2026`],
  ])("%s", (_, message) => {
    // The fastest of three tries: a slow rule is slow each time, a processor shared with other work is not.
    let fastest = Infinity;
    for (let i = 0; i < 3 && fastest >= 1500; i++) {
      const started = performance.now();
      read(
        message,
        [
          ["reactionTerms", message],
          ["reactionStartDate", "2026-12-18"],
          ["reactionStopDate", "2026-12-20"],
          ["reactionManagement", message],
          ["medicalHistory", message],
        ],
        TREATMENT,
      );
      fastest = Math.min(fastest, performance.now() - started);
    }
    expect(fastest).toBeLessThan(1500);
  });
});
