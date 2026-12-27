import { describe, expect, it } from "vitest";
import {
  hidePatientName,
  monthYearOnly,
  onlyPatientWords,
  parseIndianDate,
  parsePackDate,
  parsePatientLine,
  patientLead,
  resolveRelativeDate,
  type PatientLine,
} from "@/lib/domain/clinical-text";

describe("chat answers seen in the conversation test", () => {
  it("keeps a month-and-year date as the month", () => {
    expect(monthYearOnly("from September 2026")).toBe("2026-09");
    expect(monthYearOnly("Jaundice noticed in October 2026")).toBe("2026-10");
    expect(monthYearOnly("since 09/2026")).toBe("2026-09");
    expect(monthYearOnly("on 12 October 2026")).toBeNull();
    expect(monthYearOnly("12/10/2026")).toBeNull();
    expect(monthYearOnly("3 days ago")).toBeNull();
    expect(parseIndianDate("in October 2026")).toBe("2026-10");
  });

  it("reads a baby's line, without 'Baby' in the initials", () => {
    expect(onlyPatientWords("Baby P.D., 8 months old girl, 7.5 kg")).toBe(true);
    expect(parsePatientLine("Baby P.D., 8 months old girl, 7.5 kg")).toEqual({
      initials: "P.D.",
      age: "8",
      ageUnit: "MONTHS",
      gender: "FEMALE",
      weightKg: "7.5",
    });
    expect(parsePatientLine("A.K. 24 M")).toMatchObject({ initials: "A.K.", age: "24", gender: "MALE" });
  });
});

describe("dates as written in Indian hospitals", () => {
  const today = new Date("2026-11-24");
  it("reads numeric dates day first, with two-digit years", () => {
    expect(parseIndianDate("10/11/26", today)).toBe("2026-11-10");
    expect(parseIndianDate("14-10-2026", today)).toBe("2026-10-14");
    expect(parseIndianDate("14.10.2026", today)).toBe("2026-10-14");
    expect(parseIndianDate("on 12/11/26", today)).toBe("2026-11-12");
  });
  it("reads month names and partial dates", () => {
    expect(parseIndianDate("14 Oct 2026", today)).toBe("2026-10-14");
    expect(parseIndianDate("14th October 2026", today)).toBe("2026-10-14");
    expect(parseIndianDate("Oct 14, 2026", today)).toBe("2026-10-14");
    expect(parseIndianDate("Oct 2026", today)).toBe("2026-10");
    expect(parseIndianDate("10/2026", today)).toBe("2026-10");
    expect(parseIndianDate("2026", today)).toBe("2026");
  });
  it("rejects impossible dates and anything that is not just a date", () => {
    expect(parseIndianDate("31/02/2026", today)).toBeNull();
    expect(parseIndianDate("yesterday", today)).toBeNull();
    expect(parseIndianDate("rash on 14/10/2026", today)).toBeNull();
  });
});

describe("a patient typed in one line", () => {
  it("reads initials, age, gender and weight however they are written", () => {
    expect(parsePatientLine("R.K., 34, female")).toEqual({
      initials: "R.K.",
      age: "34",
      ageUnit: "YEARS",
      gender: "FEMALE",
    });
    expect(parsePatientLine("RK 34/F")).toEqual({ initials: "R.K.", age: "34", ageUnit: "YEARS", gender: "FEMALE" });
    expect(parsePatientLine("Pt R.K, 34/F")).toMatchObject({ initials: "R.K.", age: "34", gender: "FEMALE" });
    expect(parsePatientLine("A.K, 24 yrs, M, 54 kg")).toEqual({
      initials: "A.K.",
      age: "24",
      ageUnit: "YEARS",
      gender: "MALE",
      weightKg: "54",
    });
    expect(parsePatientLine("8 months, male")).toEqual({ age: "8", ageUnit: "MONTHS", gender: "MALE" });
  });
  it("returns nothing for text that is not a patient line", () => {
    expect(parsePatientLine("rash")).toEqual({});
  });
});

describe("dates written in words", () => {
  const anchors = {
    today: "2026-11-25",
    prescriptions: ["2026-11-20"],
    medicineStarts: [{ name: "Amoxicillin 500 mg", date: "2026-11-21" }],
    reactionStart: "2026-11-23",
  };
  const date = (text: string) => resolveRelativeDate(text, anchors)?.date ?? null;
  it("counts from the day the words were written", () => {
    expect(date("today")).toBe("2026-11-25");
    expect(date("yesterday")).toBe("2026-11-24");
    expect(date("last night")).toBe("2026-11-24");
    expect(date("day before yesterday")).toBe("2026-11-23");
    expect(date("3 days ago")).toBe("2026-11-22");
    expect(date("two days back")).toBe("2026-11-23");
    expect(date("since 3 days")).toBe("2026-11-22");
    expect(date("last Monday")).toBe("2026-11-23");
    expect(date("2 weeks ago")).toBe("2026-11-11");
    expect(date("3 months ago")).toBe("2026-08");
    expect(date("last year")).toBe("2025");
  });
  it("counts from the prescription, a medicine's start or the reaction", () => {
    expect(date("2 days from the day of prescription")).toBe("2026-11-22");
    expect(date("2 days after the prescription")).toBe("2026-11-22");
    expect(date("the next day after the prescription")).toBe("2026-11-21");
    expect(date("same day as the prescription")).toBe("2026-11-20");
    expect(date("a day after starting amoxicillin")).toBe("2026-11-22");
    expect(date("on day 3 of amoxicillin")).toBe("2026-11-23");
    expect(date("2 days after the rash started")).toBe("2026-11-25");
    expect(date("a week before the rash")).toBe("2026-11-16");
  });
  it("gives a day and month with no year the most recent such date", () => {
    expect(date("on 14/10")).toBe("2026-10-14");
    expect(date("28 Dec")).toBe("2025-12-28");
  });
  it("marks approximate words and refuses what cannot be worked out", () => {
    expect(resolveRelativeDate("about 4 days ago", anchors)).toMatchObject({ date: "2026-11-21", approximate: true });
    expect(date("a few days ago")).toBeNull();
    expect(date("the next day")).toBeNull();
    expect(date("2 days after the prescription")).not.toBeNull();
    expect(
      resolveRelativeDate("2 days after the prescription", { ...anchors, prescriptions: ["2026-11-20", "2026-11-22"] }),
    ).toBeNull();
    expect(resolveRelativeDate("2 days after the prescription", { today: "2026-11-25" })).toBeNull();
  });
});

describe("a patient line that says nothing else", () => {
  it("is read directly only when it holds patient details alone", () => {
    for (const line of ["R.K., 34, female", "RK 34/F", "A.K, 24 yrs, M, 54 kg", "8 months, male", "Pt A.K. 24 M"])
      expect(onlyPatientWords(line), line).toBe(true);
    for (const line of ["A.K. 24 M, nose bleed after flutifer", "R.K. 34 F rash", "34 F on amoxicillin"])
      expect(onlyPatientWords(line), line).toBe(false);
  });
});

describe("a boy written the Indian way", () => {
  it("reads 'Master R.V.' as a boy with initials R.V.", () => {
    expect(onlyPatientWords("Master R.V., 6 years, boy, 20 kg")).toBe(true);
    expect(parsePatientLine("Master R.V., 6 years, 20 kg")).toEqual({
      initials: "R.V.",
      age: "6",
      ageUnit: "YEARS",
      gender: "MALE",
      weightKg: "20",
    });
  });
});

/** A patient line in short: "R.K. 45 YEARS MALE 52 kg" as an object. */
const patient = (
  initials: string | undefined,
  age?: number,
  ageUnit?: PatientLine["ageUnit"],
  gender?: PatientLine["gender"],
  weightKg?: string,
): PatientLine => ({
  ...(initials ? { initials } : {}),
  ...(age === undefined ? {} : { age: String(age) }),
  ...(ageUnit ? { ageUnit } : {}),
  ...(gender ? { gender } : {}),
  ...(weightKg ? { weightKg } : {}),
});

describe("patient lines as hospital staff type them", () => {
  const now = new Date("2026-12-19T06:30:00Z");
  const check = (lines: [string, PatientLine][]) => {
    for (const [line, expected] of lines) {
      expect(parsePatientLine(line, now), line).toEqual(expected);
      expect(onlyPatientWords(line), line).toBe(true);
    }
  };
  it("keeps the initials after a title, and takes the gender from the title", () => {
    check([
      ["Mr R.K., 45 yrs", patient("R.K.", 45, "YEARS", "MALE")],
      ["Mr. R.K. 45/M", patient("R.K.", 45, "YEARS", "MALE")],
      ["Mrs S.K. 45", patient("S.K.", 45, "YEARS", "FEMALE")],
      ["Ms AB 23", patient("A.B.", 23, "YEARS", "FEMALE")],
      ["MR RK 45 M", patient("R.K.", 45, "YEARS", "MALE")],
      ["MRS SK 45 F", patient("S.K.", 45, "YEARS", "FEMALE")],
      ["Smt. S.K., 60 yrs", patient("S.K.", 60, "YEARS", "FEMALE")],
      ["Shri R.K. 60", patient("R.K.", 60, "YEARS", "MALE")],
      ["PATIENT RK 45 M", patient("R.K.", 45, "YEARS", "MALE")],
      ["PT RK 45 M", patient("R.K.", 45, "YEARS", "MALE")],
      ["MR 45 M", patient("M.R.", 45, "YEARS", "MALE")],
    ]);
  });
  it("reads the details in any order", () => {
    check([
      ["45 yr old male RK", patient("R.K.", 45, "YEARS", "MALE")],
      ["34F RK", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["45/F, RK", patient("R.K.", 45, "YEARS", "FEMALE")],
      ["Female, 34 years, R.K.", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["M/45 RK", patient("R.K.", 45, "YEARS", "MALE")],
      ["RK/45/M", patient("R.K.", 45, "YEARS", "MALE")],
      ["RK-45-M", patient("R.K.", 45, "YEARS", "MALE")],
    ]);
  });
  it("reads initials in small letters, spaced, or run into the age", () => {
    check([
      ["R K 45/M", patient("R.K.", 45, "YEARS", "MALE")],
      ["Rk 34 f", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["rk 34 f", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["r.k 34 f", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["r k 34 f", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["R.K.34/F", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["(RK) 34 F", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["K.V.S. 45 M", patient("K.V.S.", 45, "YEARS", "MALE")],
      ["S. 34 F", patient("S.", 34, "YEARS", "FEMALE")],
      ["ABC", patient("A.B.C.")],
      ["R.K", patient("R.K.")],
      ["RK34F", patient("R.K.", 34, "YEARS", "FEMALE")],
    ]);
  });
  it("takes a clinical short form for initials only where initials are expected", () => {
    check([
      ["S.R. 34 F", patient("S.R.", 34, "YEARS", "FEMALE")],
      ["S.R.", patient("S.R.")],
      ["DM 45 M", patient("D.M.", 45, "YEARS", "MALE")],
    ]);
    for (const line of ["34 M HTN", "34 M DM", "HTN 45 M", "NA 34 M", "34 M RT leg swelling"])
      expect(onlyPatientWords(line), line).toBe(false);
  });
  it("tells a gender letter from an initial", () => {
    check([
      ["R.K. M 45", patient("R.K.", 45, "YEARS", "MALE")],
      ["R K M 45", patient("R.K.", 45, "YEARS", "MALE")],
      ["M K 45 F", patient("M.K.", 45, "YEARS", "FEMALE")],
      ["M.F. 34 M", patient("M.F.", 34, "YEARS", "MALE")],
      ["R. K. M. 34 F", patient("R.K.M.", 34, "YEARS", "FEMALE")],
    ]);
  });
  it("never takes a label for initials", () => {
    check([
      ["AGE 45 M", patient(undefined, 45, "YEARS", "MALE")],
      ["Age/Sex: 34/F", patient(undefined, 34, "YEARS", "FEMALE")],
      ["Name: RK, Age: 34 yrs, Sex: F, Wt: 52 kg", patient("R.K.", 34, "YEARS", "FEMALE", "52")],
      ["Patient is a 45 year old woman, initials N.G., weighing 65 kg", patient("N.G.", 45, "YEARS", "FEMALE", "65")],
      ["J.P., male, age not known", patient("J.P.", undefined, undefined, "MALE")],
      ["34", patient(undefined, 34, "YEARS")],
    ]);
  });
  it("reads a child's age in months, weeks or days, never as years", () => {
    check([
      ["SK 6m F", patient("S.K.", 6, "MONTHS", "FEMALE")],
      ["SK 6 m F", patient("S.K.", 6, "MONTHS", "FEMALE")],
      ["SK 8 mths M", patient("S.K.", 8, "MONTHS", "MALE")],
      ["SK 3/12 M", patient("S.K.", 3, "MONTHS", "MALE")],
      ["SK 3 weeks F", patient("S.K.", 3, "WEEKS", "FEMALE")],
      ["SK 10 days old F", patient("S.K.", 10, "DAYS", "FEMALE")],
      ["SK six months old boy", patient("S.K.", 6, "MONTHS", "MALE")],
      ["SK 1.5 yrs M", patient("S.K.", 18, "MONTHS", "MALE")],
      ["SK 1½ yr M", patient("S.K.", 18, "MONTHS", "MALE")],
      ["SK 2.5 years F", patient("S.K.", 30, "MONTHS", "FEMALE")],
      ["SK 2 yrs 6 months M", patient("S.K.", 30, "MONTHS", "MALE")],
      ["SK 2y6m M", patient("S.K.", 30, "MONTHS", "MALE")],
    ]);
  });
  it("gives completed years from the age of five", () => {
    check([
      ["SK 5 yrs 6 months F", patient("S.K.", 5, "YEARS", "FEMALE")],
      ["RK 45Y 3M 10D/F", patient("R.K.", 45, "YEARS", "FEMALE")],
      ["RK 45Y/M", patient("R.K.", 45, "YEARS", "MALE")],
    ]);
  });
  it("leaves out an age that could be months or a boy's years, and the unit of a child's age, so that they are asked", () => {
    for (const line of ["SK 6m", "sk 8 m"]) {
      expect(parsePatientLine(line, now), line).toEqual({ initials: "S.K." });
    }
    expect(parsePatientLine("SK 6 M", now)).toEqual(patient("S.K.", 6, undefined, "MALE"));
    expect(parsePatientLine("SK, 6, M, 20", now)).toEqual(patient("S.K.", 6, undefined, "MALE", "20"));
    expect(parsePatientLine("SK 17/F", now)).toEqual(patient("S.K.", 17, undefined, "FEMALE"));
    expect(parsePatientLine("SK 18/F", now)).toEqual(patient("S.K.", 18, "YEARS", "FEMALE"));
    expect(parsePatientLine("sk 45 m", now)).toEqual(patient("S.K.", 45, "YEARS", "MALE"));
  });
  it("reads a newborn written as 'baby of' the mother", () => {
    check([
      ["B/O S.K. 3 days F", patient("S.K.", 3, "DAYS", "FEMALE")],
      ["Baby of SK, 3 days, M", patient("S.K.", 3, "DAYS", "MALE")],
      ["B/O Mrs S.K., 3 days, M, 2.8 kg", patient("S.K.", 3, "DAYS", "MALE", "2.8")],
      ["B/O Mrs S.K., 3 days", patient("S.K.", 3, "DAYS")],
      ["B/O SK 3 days F 2800 g", patient("S.K.", 3, "DAYS", "FEMALE", "2.8")],
    ]);
  });
  it("reads the weight in full, with or without its unit", () => {
    check([
      ["SK 34 y F 52.5 kg", patient("S.K.", 34, "YEARS", "FEMALE", "52.5")],
      ["SK, 34, F, 52kg", patient("S.K.", 34, "YEARS", "FEMALE", "52")],
      ["SK 60 kg 34 F", patient("S.K.", 34, "YEARS", "FEMALE", "60")],
      ["SK 34 F wt 52", patient("S.K.", 34, "YEARS", "FEMALE", "52")],
      ["SK 34 F, weight: 52.5", patient("S.K.", 34, "YEARS", "FEMALE", "52.5")],
      ["SK 4 yr F 13.25 kg", patient("S.K.", 4, "YEARS", "FEMALE", "13.25")],
      ["SK, 34, F, 60", patient("S.K.", 34, "YEARS", "FEMALE", "60")],
      ["SK 34 years female 60", patient("S.K.", 34, "YEARS", "FEMALE", "60")],
    ]);
  });
  it("reads a date of birth as a date of birth, not as an age", () => {
    check([
      ["DOB 12/03/1990", { dateOfBirth: "1990-03-12" }],
      ["RK DOB 12/03/1990 F", { initials: "R.K.", gender: "FEMALE", dateOfBirth: "1990-03-12" }],
      ["RK, D.O.B: 12-03-90, F", { initials: "R.K.", gender: "FEMALE", dateOfBirth: "1990-03-12" }],
      ["RK 12/03/1990 F", { initials: "R.K.", gender: "FEMALE", dateOfBirth: "1990-03-12" }],
      ["RK born 12 March 1990, male", { initials: "R.K.", gender: "MALE", dateOfBirth: "1990-03-12" }],
      ["RK 1990 F", { initials: "R.K.", gender: "FEMALE", dateOfBirth: "1990" }],
      ["RK DOB 12/03/30 F", { initials: "R.K.", gender: "FEMALE", dateOfBirth: "1930-03-12" }],
    ]);
  });
  it("ignores hospital numbers", () => {
    check([
      ["IP 45678 RK 34 M", patient("R.K.", 34, "YEARS", "MALE")],
      ["OPD 1234 RK 34 M", patient("R.K.", 34, "YEARS", "MALE")],
      ["UHID: 123456789, RK, 34/M", patient("R.K.", 34, "YEARS", "MALE")],
      ["RK 34 M, MRD No. 12345", patient("R.K.", 34, "YEARS", "MALE")],
      ["Bed 12 RK 34 F", patient("R.K.", 34, "YEARS", "FEMALE")],
    ]);
  });
  it("ignores whose child or wife the patient is", () => {
    check([
      ["A.B. S/O R.K. 12 M", patient("A.B.", 12, undefined, "MALE")],
      ["S.D. W/O R.K. 40 F", patient("S.D.", 40, "YEARS", "FEMALE")],
      ["SK wife of RK 34 F", patient("S.K.", 34, "YEARS", "FEMALE")],
      ["Sunita wife of Ramesh 40 F", patient("S.", 40, "YEARS", "FEMALE")],
      ["wife of RK 34 F", { age: "34", ageUnit: "YEARS", gender: "FEMALE" }],
      ["daughter of R.K. 6 yrs", { age: "6", ageUnit: "YEARS", gender: "FEMALE" }],
    ]);
  });
  it("never takes the word for a relative for initials", () => {
    check([
      ["wife RK 34 F", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["my wife RK 34 F", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["husband RK 45 M", patient("R.K.", 45, "YEARS", "MALE")],
      ["mother S.K. 60 F", patient("S.K.", 60, "YEARS", "FEMALE")],
      ["father RK 70 M", patient("R.K.", 70, "YEARS", "MALE")],
      ["daughter SK 6 yrs F", patient("S.K.", 6, "YEARS", "FEMALE")],
      ["son AK 8 yrs M", patient("A.K.", 8, "YEARS", "MALE")],
      ["brother RK 34 M", patient("R.K.", 34, "YEARS", "MALE")],
      ["self RK 34 M", patient("R.K.", 34, "YEARS", "MALE")],
      ["SK wife 34 F", patient("S.K.", 34, "YEARS", "FEMALE")],
      ["wife S 34 F", patient("S.", 34, "YEARS", "FEMALE")],
      ["self 34 F", { age: "34", ageUnit: "YEARS", gender: "FEMALE" }],
      ["wife 34 F", { age: "34", ageUnit: "YEARS", gender: "FEMALE" }],
    ]);
  });
  it("takes the gender from who the patient is, when it is not written", () => {
    check([
      ["wife RK 34", patient("R.K.", 34, "YEARS", "FEMALE")],
      ["my father RK 70", patient("R.K.", 70, "YEARS", "MALE")],
      ["AK S/O RK 12 yrs", patient("A.K.", 12, "YEARS", "MALE")],
      ["AK D/O RK 12 yrs", patient("A.K.", 12, "YEARS", "FEMALE")],
      ["SK W/O RK 40", patient("S.K.", 40, "YEARS", "FEMALE")],
      ["self RK 34", { initials: "R.K.", age: "34", ageUnit: "YEARS" }],
    ]);
    // The mother is not the patient here.
    expect(parsePatientLine("SK 6 yrs, mother noticed a rash", now).gender).toBeUndefined();
    expect(patientLead("mother noticed rash on SK 6 yrs", now).details.gender).toBeUndefined();
    expect(patientLead("Son 8 yrs had fever after Crocin", now).details).toEqual({
      age: "8",
      ageUnit: "YEARS",
      gender: "MALE",
    });
  });
  it("still hides a full name written after the word for a relative", () => {
    check([
      ["Wife Sunita 34 F", patient("S.", 34, "YEARS", "FEMALE")],
      ["my father Ramesh Kumar 70 M", patient("R.K.", 70, "YEARS", "MALE")],
      ["husband Mr Anil 45 M", patient("A.", 45, "YEARS", "MALE")],
    ]);
    expect(hidePatientName("my wife Sunita Devi 34 F has rash")).toBe("my wife S.D. 34 F has rash");
    expect(hidePatientName("wife of Ramesh Kumar 34 F has rash")).toBe("wife of R.K. 34 F has rash");
  });
  it("leaves a line with anything else in it to the full reading", () => {
    for (const line of [
      "RK 150 F",
      "RK 34 M BP 140/90",
      "RK 34 M HTN",
      "RK 34 M k/c/o asthma",
      "34 F, T. Cetirizine",
      "RK 34 F 14/10/2026",
      "RK 34 F 70-75 kg",
      "SK 13.256 kg 4 yrs F",
      "RK 34 M/F",
      "no",
      "NA",
      "rash",
      "Skin rash 34 M",
      "Urticaria 34 M",
      "Amoxicillin 34 M",
      "34 M को दाने",
    ])
      expect(onlyPatientWords(line), line).toBe(false);
  });
  it("reads every usual way of writing the same patient alike", () => {
    const initials = ["R.K.", "R.K", "RK", "R K", "Rk", "rk", "r.k."];
    const ages = ["34", "34 yrs", "34y", "34 years old", "34-year-old", "aged 34"];
    const genders: [string, "MALE" | "FEMALE"][] = [
      ["M", "MALE"],
      ["male", "MALE"],
      ["F", "FEMALE"],
      ["female", "FEMALE"],
      ["f", "FEMALE"],
    ];
    const weights = ["", "52.5 kg", "wt 52.5 kg"];
    const orders = [
      [0, 1, 2, 3],
      [1, 2, 0, 3],
      [0, 2, 1, 3],
      [2, 1, 3, 0],
      [3, 0, 1, 2],
    ];
    const wrong: string[] = [];
    let tried = 0;
    for (const i of initials)
      for (const a of ages)
        for (const [g, gender] of genders)
          for (const w of weights)
            for (const order of orders)
              for (const gap of [" ", ", ", " / "]) {
                const line = order
                  .map((n) => [i, a, g, w][n])
                  .filter(Boolean)
                  .join(gap);
                const got = parsePatientLine(line, now);
                const want = patient("R.K.", 34, "YEARS", gender, w ? "52.5" : undefined);
                tried++;
                if (JSON.stringify(Object.entries(got).sort()) !== JSON.stringify(Object.entries(want).sort()))
                  wrong.push(`${line} -> ${JSON.stringify(got)}`);
                else if (!onlyPatientWords(line)) wrong.push(`${line} -> left to the full reading`);
              }
    expect(tried).toBe(9450);
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

describe("a full name typed instead of initials", () => {
  it("becomes initials", () => {
    for (const [line, expected] of [
      ["Ravi Kumar 34 M", patient("R.K.", 34, "YEARS", "MALE")],
      ["RAVI KUMAR, 34, M", patient("R.K.", 34, "YEARS", "MALE")],
      ["ravi kumar 34 m", patient("R.K.", 34, "YEARS", "MALE")],
      ["R. Kumar 34 M", patient("R.K.", 34, "YEARS", "MALE")],
      ["S K Sharma 45 M", patient("S.K.S.", 45, "YEARS", "MALE")],
      ["Sunita 28 F", patient("S.", 28, "YEARS", "FEMALE")],
      ["Mrs Lakshmi Devi, 60 yrs", patient("L.D.", 60, "YEARS", "FEMALE")],
      ["Name: Ravi Kumar, Age: 34 yrs, Sex: M", patient("R.K.", 34, "YEARS", "MALE")],
      ["Master Rohan 6 yrs", patient("R.", 6, "YEARS", "MALE")],
      ["Ravi Kumar/34/M", patient("R.K.", 34, "YEARS", "MALE")],
      ["R.K. Sharma 45 M", patient("R.K.S.", 45, "YEARS", "MALE")],
      ["RK Sharma 45 M", patient("R.K.S.", 45, "YEARS", "MALE")],
      ["raj 34 m", patient("R.", 34, "YEARS", "MALE")],
      ["Ravi Kumar 34", patient("R.K.", 34, "YEARS")],
      ["Ravi, 34 yrs", patient("R.", 34, "YEARS")],
      ["Sunita W/O Ramesh 40 F", patient("S.", 40, "YEARS", "FEMALE")],
    ] as [string, PatientLine][]) {
      expect(parsePatientLine(line), line).toEqual(expected);
      expect(onlyPatientWords(line), line).toBe(true);
    }
  });
  it("is replaced by initials wherever the message is kept", () => {
    for (const [text, hidden] of [
      ["Ravi Kumar 34 M developed itching", "R.K. 34 M developed itching"],
      ["Ravi Kumar, 34, M, itching. Ravi was given Avil", "R.K., 34, M, itching. R. was given Avil"],
      ["Mrs Lakshmi Devi, 60 yrs, swelling of lips", "Mrs L.D., 60 yrs, swelling of lips"],
      ["Mr Ravi ate fish and got a rash", "Mr R. ate fish and got a rash"],
      ["Name: Ravi Kumar, Age: 34", "Name: R.K., Age: 34"],
      ["Patient Ravi Kumar has rash", "Patient R.K. has rash"],
      ["Sunita Devi W/O Ramesh Kumar 40 F, rash. Sunita Devi is better", "S.D. W/O R.K. 40 F, rash. S.D. is better"],
    ])
      expect(hidePatientName(text), text).toBe(hidden);
    // Only an answer about the patient makes one word before an age a name: elsewhere it can be a medicine.
    expect(hidePatientName("Ravi, 34 yrs", true)).toBe("R., 34 yrs");
    expect(hidePatientName("Telmikind 15 years")).toBe("Telmikind 15 years");
  });
  it("is never seen in a reaction, a medicine or initials", () => {
    for (const text of [
      "R.K. 34 M",
      "Skin rash 34 M",
      "Severe vomiting 34 F",
      "Giddiness 34 M",
      "Diarrhoea 34 M",
      "Palpitations 34 F",
      "Conjunctivitis 34 F",
      "Loose motions 2 months",
      "Back pain 2 years",
      "Cetirizine 10 mg",
      "Amoxicillin 34 M",
      "Telmikind 40 mg since 2 years",
      "itching all over the body in a 34 year old man",
      "34 year old male developed rash",
      "s/o Stevens Johnson syndrome in a 34 year old",
      "Stevens Johnson syndrome 34 M",
      "Farmer 45 M",
      "Sixty male",
      "Hello 34 M",
    ])
      for (const asked of [false, true]) expect(hidePatientName(text, asked), text).toBe(text);
  });
});

describe("the patient's details at the start of a longer message", () => {
  const lead = (text: string) => {
    const { details, end } = patientLead(text);
    return { details, rest: text.slice(end) };
  };
  it("are read up to the first word about something else", () => {
    expect(lead("A.K. 24 M, nose bleed after Flutifer nasal spray, started 3 days ago")).toEqual({
      details: patient("A.K.", 24, "YEARS", "MALE"),
      rest: "nose bleed after Flutifer nasal spray, started 3 days ago",
    });
    expect(lead("pt S.T. 33F k/c/o asthma on salbutamol inhaler")).toEqual({
      details: patient("S.T.", 33, "YEARS", "FEMALE"),
      rest: "k/c/o asthma on salbutamol inhaler",
    });
    expect(lead("SK 2 yrs 6 months M, rash after Calpol").details).toEqual(patient("S.K.", 30, "MONTHS", "MALE"));
    expect(lead("Ravi Kumar 34 M developed itching")).toEqual({
      details: patient("R.K.", 34, "YEARS", "MALE"),
      rest: "developed itching",
    });
    expect(lead("RK 34 M with rash since yesterday").rest).toBe("with rash since yesterday");
    expect(lead("SK 6 yrs mother noticed rash after Crocin")).toEqual({
      details: { initials: "S.K.", age: "6", ageUnit: "YEARS" },
      rest: "mother noticed rash after Crocin",
    });
    expect(lead("A.K. 24 M,rash since 2 days")).toEqual({
      details: patient("A.K.", 24, "YEARS", "MALE"),
      rest: "rash since 2 days",
    });
    expect(lead("DOB 12/03/1990 F, rash after Dolo")).toEqual({
      details: { gender: "FEMALE", dateOfBirth: "1990-03-12" },
      rest: "rash after Dolo",
    });
  });
  it("never take a clinical short form for initials", () => {
    expect(lead("34 M RT leg swelling")).toEqual({
      details: patient(undefined, 34, "YEARS", "MALE"),
      rest: "RT leg swelling",
    });
    expect(lead("34 M I.V. ceftriaxone given").rest).toBe("I.V. ceftriaxone given");
    expect(patientLead("RT leg swelling since 2 days")).toEqual({ details: {}, end: 0 });
  });
  it("never take a dose for a weight, or how long something lasted for an age", () => {
    expect(lead("RK 34 F 60 mg prednisolone since 2 days")).toEqual({
      details: patient("R.K.", 34, "YEARS", "FEMALE"),
      rest: "60 mg prednisolone since 2 days",
    });
    expect(lead("RK F 3 days fever")).toEqual({
      details: patient("R.K.", undefined, undefined, "FEMALE"),
      rest: "3 days fever",
    });
    expect(lead("B/O SK 3 days, jaundice").details).toEqual(patient("S.K.", 3, "DAYS"));
  });
  it("are nothing when the message starts with something else", () => {
    for (const text of [
      "T. Cetirizine 10 mg caused rash",
      "Rash after amoxicillin in a 34 year old man",
      "nose bleed after flutifer",
    ])
      expect(patientLead(text), text).toEqual({ details: {}, end: 0 });
  });
});

describe("typed dates", () => {
  const today = new Date("2026-12-19T06:30:00Z");
  it("are read in every usual way of writing them", () => {
    for (const text of [
      "14/10/26",
      "14-Oct-2026",
      "14-Oct-26",
      "14/Oct/2026",
      "14.Oct.2026",
      "14.10.26",
      "14oct2026",
      "14th of October 2026",
      "14th October, 2026",
      "October 14th, 2026",
      "14 Oct '26",
      "2026/10/14",
      "14 / 10 / 2026",
      "14 10 2026",
    ])
      expect(parseIndianDate(text, today), text).toBe("2026-10-14");
    for (const text of ["10/26", "Oct-2026", "Oct '26", "October, 2026", "Oct 26"])
      expect(parseIndianDate(text, today), text).toBe("2026-10");
  });
  it("never take the day for the year", () => {
    for (const text of ["Oct 14", "Dec 15", "Nov 10", "Dec 28"]) expect(parseIndianDate(text, today), text).toBeNull();
    const read = (text: string) => resolveRelativeDate(text, { today: "2026-12-19" })?.date;
    expect(read("Oct 14")).toBe("2026-10-14");
    expect(read("Dec 15")).toBe("2026-12-15");
    expect(read("December 15th")).toBe("2026-12-15");
    expect(read("Nov 10")).toBe("2026-11-10");
    expect(read("Dec 28")).toBe("2025-12-28");
    expect(read("14-Oct")).toBe("2026-10-14");
    expect(read("14th of October")).toBe("2026-10-14");
  });
  it("are marked for a look when the number could be the day or the year", () => {
    expect(resolveRelativeDate("Oct 25", { today: "2026-12-19" })).toMatchObject({
      date: "2026-10-25",
      uncertain: true,
    });
    expect(resolveRelativeDate("Oct 14", { today: "2026-12-19" })?.uncertain).toBeUndefined();
    // 25 December 2025 and December 2025 agree on the month, so only the month is kept.
    expect(parseIndianDate("Dec 25", today)).toBe("2025-12");
  });
  it("with a two-digit year are never a century out", () => {
    expect(parseIndianDate("31/12/28", today)).toBe("2028-12-31");
    expect(parseIndianDate("12/03/90", today)).toBe("1990-03-12");
    expect(parseIndianDate("Oct 98", today)).toBe("1998-10");
  });
  it("come back the same for every day of a year, however they are written", () => {
    const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const long = "January February March April May June July August September October November December".split(" ");
    const wrong: string[] = [];
    for (let at = Date.UTC(2025, 11, 20); at <= Date.UTC(2026, 11, 19); at += 86_400_000) {
      const iso = new Date(at).toISOString().slice(0, 10);
      const [y, m, d] = iso.split("-").map(Number);
      const dd = String(d).padStart(2, "0"),
        mm = String(m).padStart(2, "0"),
        yy = String(y).slice(2);
      for (const text of [
        `${d}/${m}/${y}`,
        `${dd}-${mm}-${yy}`,
        `${dd}.${mm}.${y}`,
        `${d} ${names[m - 1]} ${y}`,
        `${dd}-${names[m - 1]}-${yy}`,
        `${d} ${long[m - 1].toUpperCase()} ${y}`,
        `${long[m - 1]} ${d}, ${y}`,
        `${y}/${mm}/${dd}`,
      ])
        if (parseIndianDate(text, today) !== iso) wrong.push(`${text} -> ${parseIndianDate(text, today)}`);
      for (const text of [`${d} ${names[m - 1]}`, `${d}/${m}`, `${d}-${names[m - 1]}`]) {
        const got = resolveRelativeDate(text, { today: "2026-12-19" })?.date;
        if (got !== iso) wrong.push(`${text} -> ${got}`);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

describe("dates stamped on a pack", () => {
  const today = new Date("2026-12-19T06:30:00Z");
  it("read the number after the month as the year", () => {
    for (const text of [
      "DEC 28",
      "DEC-28",
      "DEC.28",
      "Dec/28",
      "DEC'28",
      "DEC28",
      "DEC 2028",
      "DEC.2028",
      "12/28",
      "12-28",
      "12/2028",
      "12 / 2028",
      "2028-12",
      "2028/12",
      "EXP DEC 28",
      "EXP. 12/28",
      "EXP:12/2028",
      "EXPIRY DATE: DEC 2028",
      "Exp.Dt. 12/2028",
      "USE BEFORE DEC 2028",
    ])
      expect(parsePackDate(text, today), text).toBe("2028-12");
    expect(parsePackDate("MAY 30", today)).toBe("2030-05");
    expect(parsePackDate("MAY29", today)).toBe("2029-05");
    expect(parsePackDate("MFG. JUN 2026", today)).toBe("2026-06");
    // A zero stamped or read for the letter O.
    expect(parsePackDate("0CT 28", today)).toBe("2028-10");
    expect(parsePackDate("N0V.2027", today)).toBe("2027-11");
  });
  it("keep a printed day", () => {
    for (const text of ["31/12/28", "31-12-2028", "31 DEC 28", "31-DEC-2028", "31DEC2028", "2028-12-31"])
      expect(parsePackDate(text, today), text).toBe("2028-12-31");
    expect(parsePackDate("30-NOV-28", today)).toBe("2028-11-30");
  });
  it("are refused when they cannot be a pack's date", () => {
    for (const text of [
      "13/28",
      "28/12",
      "DEC 82",
      "DEC 2082",
      "12/1928",
      "NND0361A",
      "06/26 05/28",
      "MFG 06/26 EXP 05/28",
      "",
    ])
      expect(parsePackDate(text, today), text).toBeNull();
  });
  it("come back the same for every month, however they are stamped", () => {
    const names = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    const wrong: string[] = [];
    for (let y = 2022; y <= 2032; y++)
      for (let m = 1; m <= 12; m++) {
        const iso = `${y}-${String(m).padStart(2, "0")}`,
          yy = String(y).slice(2),
          mm = iso.slice(5);
        for (const text of [
          `${names[m - 1]} ${yy}`,
          `${names[m - 1]}.${y}`,
          `${names[m - 1]}-${yy}`,
          `${names[m - 1]}${y}`,
          `EXP ${names[m - 1]} ${yy}`,
          `${mm}/${yy}`,
          `${mm}/${y}`,
          `${m}-${y}`,
        ])
          if (parsePackDate(text, today) !== iso) wrong.push(`${text} -> ${parsePackDate(text, today)}`);
      }
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

describe("dates said in words", () => {
  const anchors = {
    today: "2026-12-19", // a Saturday
    prescriptions: ["2026-12-10"],
    medicineStarts: [{ name: "Amoxicillin 500 mg", date: "2026-12-12" }],
    reactionStart: "2026-12-15",
  };
  /** "~" before the date when it is marked approximate. */
  const said = (text: string, extra = {}) => {
    const r = resolveRelativeDate(text, { ...anchors, ...extra });
    return r ? `${r.approximate ? "~" : ""}${r.date}` : null;
  };
  const check = (cases: Record<string, string | null>) => {
    for (const [text, expected] of Object.entries(cases)) expect(said(text), text).toBe(expected);
  };
  it("count hours and parts of the day", () => {
    check({
      "since morning": "2026-12-19",
      "today morning": "2026-12-19",
      "yesterday night": "2026-12-18",
      "last evening": "2026-12-18",
      "2 hours ago": "2026-12-19",
      "few hours back": "2026-12-19",
      "half an hour ago": "2026-12-19",
      "20 minutes back": "2026-12-19",
      "24 hours ago": "2026-12-18",
      "48 hours back": "2026-12-17",
    });
    // Ten hours ago is today or yesterday, depending on the time now.
    expect(said("10 hours ago")).toBeNull();
    expect(said("10 hours ago", { now: "15:30" })).toBe("2026-12-19");
    expect(said("10 hours ago", { now: "08:00" })).toBe("2026-12-18");
  });
  it("count days, weeks, months and years back", () => {
    check({
      "for the last 2 days": "2026-12-17",
      "past 3 days": "2026-12-16",
      "from last 3 days": "2026-12-16",
      "from 2 days": "2026-12-17",
      "2-3 days ago": "~2026-12-16",
      "2 to 3 days back": "~2026-12-16",
      "2 or 3 days ago": "~2026-12-16",
      "a fortnight ago": "~2026-12-05",
      "1.5 months ago": "~2026-11",
      "2 years ago": "~2024",
      "since 5 years": "~2021",
      "for the last 10 years": "~2016",
    });
  });
  it("read a weekday as the last such day", () => {
    check({
      Monday: "2026-12-14",
      "since Monday": "2026-12-14",
      "on Thu": "2026-12-17",
      "last week Monday": "2026-12-07",
      "next Monday": null,
      "coming Monday": null,
      Saturday: null,
    });
  });
  it("count from a medicine, hours or days later", () => {
    check({
      "30 minutes after the injection": "2026-12-12",
      "1 hour after taking amoxicillin": "2026-12-12",
      "within an hour of the first dose": "2026-12-12",
      "immediately after the first dose": "2026-12-12",
      "soon after taking amoxicillin": "2026-12-12",
      "8 hours after the first dose": "~2026-12-12",
      "24 hours after the first dose": "2026-12-13",
      "3rd day of amoxicillin": "2026-12-14",
      "on the 3rd day of amoxicillin": "2026-12-14",
      "on the third day of treatment": "2026-12-14",
      "after 3 days of amoxicillin": "2026-12-15",
      "within 2 days of starting amoxicillin": "~2026-12-14",
      "2 days after 22/10/2026": "2026-10-24",
    });
  });
  it("do not count from the start what happened after the end or a later dose", () => {
    check({
      "2 days after stopping amoxicillin": null,
      "2 days after the last dose": null,
      "an hour after the second dose": null,
      "2 days after completing the course": null,
    });
  });
  it("keep only the month when only the month is said", () => {
    check({
      October: "2026-10",
      "in November": "2026-11",
      "since January": "2026-01",
      "first week of October": "~2026-10",
      "last week of October": "~2026-10",
      "mid November": "~2026-11",
      "end of October 2026": "~2026-10",
      "last week": "~2026-12-12",
    });
  });
  it("keep 'around' and drop the time of day", () => {
    check({
      "around 14/10/2026": "~2026-10-14",
      "approx 14 Oct 2026": "~2026-10-14",
      "about October 2026": "~2026-10",
      "14/10/2026 morning": "2026-10-14",
      "14/10/2026 at 5 pm": "2026-10-14",
      "on 14/10/2026 at around 5:30 pm": "2026-10-14",
    });
    expect(parseIndianDate("around 14/10/2026")).toBeNull();
  });
  it("are not mistaken for the day the patient was seen", () => {
    check({
      "came today with rash since 3 days": "2026-12-16",
      "rash since 3 days, seen today": "2026-12-16",
      "better now": null,
      "just now": "2026-12-19",
      tomorrow: null,
    });
  });
});
