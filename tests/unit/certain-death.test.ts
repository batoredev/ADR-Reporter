import { describe, expect, it, vi } from "vitest";
import { certainDeath } from "@/lib/domain/certain-death";
import { yearDoubt } from "@/lib/domain/chat-answers";
import { deathIn, deathTold, rightStatement } from "@/lib/domain/clear-statement";

// Only a whole message in a listed form records a death. Every other text that names one asks "Did the patient die?".
// The lists here grew out of four rounds in which a text that nobody had thought of was stored.

const asks = (words: string) => {
  expect([words, deathIn(words), deathTold(words)]).toEqual([words, "DOUBT", null]);
};

describe("the listed forms", () => {
  it.each<[string, string | null]>([
    ["The patient died.", null],
    ["Patient expired on 22/10/2026 at 5 pm in the ICU due to septic shock.", "22/10/2026"],
    ["Yes, he passed away yesterday.", "yesterday"],
    ["Sir, the patient has died.", null],
    ["Unfortunately she did not survive.", null],
    ["The patient could not be revived.", null],
    ["The patient was declared dead at 6:15 pm.", null],
    ["He was brought dead to casualty", null],
    ["Died in ICU on 25/12/2026.", "25/12/2026"],
    ["Pt. died of severe Stevens-Johnson syndrome", null],
    ["Outcome: Fatal", null],
    ["Date of death: 14/12/2026", "14/12/2026"],
    ["Cause of death: acute liver failure", null],
    ["Outcome: fatal\nDate of death: 14/12/2026\nCause of death: septic shock", "14/12/2026"],
    ["The patient died. Date of death: 14/12/2026.", "14/12/2026"],
    ["Seriousness: death", null],
  ])("%s", (words, day) => {
    if (words.endsWith("to casualty")) return asks(words);
    expect([words, deathIn(words)]).toEqual([words, "YES"]);
    expect(deathTold(words)).toEqual({ quote: words, day });
  });
  it("take no other word, wherever it stands", () => {
    const forms = ["The patient died", "He expired on 22/10/2026", "Outcome: fatal", "Date of death: 22/10/2026"];
    const words = [
      "zorble",
      "avatar",
      "sample",
      "not",
      "no",
      "never",
      "maybe",
      "almost",
      "father",
      "5",
      "(-)",
      "?",
      "*",
    ];
    for (const form of forms) {
      expect(certainDeath(form)).not.toBeNull();
      const parts = form.split(" ");
      for (const word of words)
        for (let at = 0; at <= parts.length; at++) {
          const text = [...parts.slice(0, at), word, ...parts.slice(at)].join(" ");
          expect([text, certainDeath(text)]).toEqual([text, null]);
        }
    }
  });
  it("take one day that exists and has been", () => {
    for (const day of ["31/02/2026", "99/99/9999", "22/10/2099", "00/00/0000", "32 Oct 2026"]) {
      expect([day, certainDeath(`The patient died on ${day}`)]).toEqual([day, null]);
      expect([day, certainDeath(`Date of death: ${day}`)]).toEqual([day, null]);
    }
    expect(certainDeath("The patient died on 20/10/2026. Date of death: 21/10/2026")).toBeNull();
    // A mark out of two, perhaps.
    expect(certainDeath("The patient died 1/2")).toBeNull();
  });
  it("name the patient where the question was about a medicine or a pack", () => {
    for (const asked of ["medicine", "pack"] as const) {
      expect(certainDeath("The patient died on 22/10/2026", asked)).toEqual({ day: "22/10/2026" });
      for (const words of ["Expired", "Expired on 22/10/2026", "Dead", "Died", "Outcome: fatal"])
        expect([words, certainDeath(words, asked)]).toEqual([words, null]);
    }
    expect(certainDeath("Expired")).toBeNull();
    expect(certainDeath("Expired", "outcome")).toEqual({ day: null });
  });
});

describe("what a fifth round of reading found stored", () => {
  // "No more" with a place, words that only end like an illness, and two statements that may be of two people.
  it.each([
    "Patient is no more in ICU.",
    "He is no more in ICU",
    "He is no more in the hospital",
    "He is no more at home",
    "He is no more in the ward",
    "He is no more at the clinic",
    "He is no more in the ambulance",
    "He is no more at the emergency department",
    "He is no more in our hospital",
    "He is no more at our clinic today",
    "She is no more in ICU",
    "She is no more in the hospital",
    "She is no more at home",
    "She is no more in the ward",
    "She is no more at the clinic",
    "She is no more in the ambulance",
    "She is no more at the emergency department",
    "She is no more in our hospital",
    "She is no more at our clinic today",
    "The patient is no more in ICU",
    "The patient is no more in the hospital",
    "The patient is no more at home",
    "The patient is no more in the ward",
    "The patient is no more at the clinic",
    "The patient is no more in the ambulance",
    "The patient is no more at the emergency department",
    "The patient is no more in our hospital",
    "The patient is no more at our clinic today",
    "Pt is no more in ICU",
    "Pt is no more in the hospital",
    "Pt is no more at home",
    "Pt is no more in the ward",
    "Pt is no more at the clinic",
    "Pt is no more in the ambulance",
    "Pt is no more at the emergency department",
    "Pt is no more in our hospital",
    "Pt is no more at our clinic today",
    "Patient is now no more in ICU",
    "Patient is now no more in the hospital",
    "Patient is now no more at home",
    "Patient is now no more in the ward",
    "Patient is now no more at the clinic",
    "Patient is now no more in the ambulance",
    "Patient is now no more at the emergency department",
    "Patient is now no more in our hospital",
    "Patient is now no more at our clinic today",
    "Cause of death: osmosis",
    "Cause of death: metamorphosis",
    "Cause of death: symbiosis",
    "Cause of death: anaphylaxisNo",
    "Cause of death: septicPending",
    "Cause of death: infarctUnknown",
    "Cause of death: septicScreen",
    "Cause of death: malignantNo",
    "Cause of death: infarctNotConfirmed",
    "Cause of death: anaphylaxisDenied",
    "Cause of death: notpneumonia",
    "Cause of death: nopneumonia",
    "Cause of death: ruleoutpneumonia",
    "Cause of the death is osmosis",
    "Cause of the death is metamorphosis",
    "Cause of the death is symbiosis",
    "Cause of the death is anaphylaxisNo",
    "Cause of the death is septicPending",
    "Cause of the death is infarctUnknown",
    "Cause of the death is septicScreen",
    "Cause of the death is malignantNo",
    "Cause of the death is infarctNotConfirmed",
    "Cause of the death is anaphylaxisDenied",
    "Cause of the death is notpneumonia",
    "Cause of the death is nopneumonia",
    "Cause of the death is ruleoutpneumonia",
    "He died. She died.",
    "He died. She died at home.",
    "The patient died at home. The patient died in the ICU.",
    "She died at 5 pm. She died at 9 am.",
    "Patient died at home.\nPatient died in hospital.",
    "Time of death: 06:00\nTime of death: 19:00",
    "Time of death: 03:00. Time of death: 17:00",
    "She died in hospital. He died at home.",
    "Patient died. She is no more in the ward.",
    "He died in ICU. She passed away at home.",
    "She passed away. He died.",
    "He died on 14/12/2026. She died on 14/12/2026.",
    "He died.\nHe is no more in ICU.",
    "Patient died of nonpneumonia",
  ])("is asked about: %s", asks);

  // Made of words that do belong to an illness.
  it.each([
    "Cause of death: sepsis the",
    "Cause of death: the the stroke",
    "Cause of death: a shock an",
    "Cause of death: stroke acute the",
    "Cause of death: a the an sepsis",
    "Cause of death: fever fever fever",
    "Cause of death: drug toxicity the",
    "Cause of death: cardiac reaction an",
    "Cause of death: stroke stage",
    "Cause of death: a sudden asthma the",
    "Cause of death: the end the shock",
    "Cause of death: cancer a",
    "Cause of death: sepsis and the a malaria",
    "Cause of death: a an acute cancer",
    "Cause of death: heart bite",
    "Cause of death: renal bite",
    "Cause of death: snake failure",
    "Cause of death: stevens-johnson attack",
    "Cause of death: heart disorder injury attack",
    "Cause of death: liver arrest the",
    "Cause of death: lung syndrome an",
    "Cause of death: anaphylactic bite",
    "Cause of death: snake attack",
    "Cause of death: ten ten ten",
    "Cause of death: septic bite",
    "Cause of death: renal attack attack",
    "Cause of death: heart injury heart injury",
    "Cause of death: drug dysfunction the",
    "Cause of death: sepsis trauma overdose bleeding",
    "Cause of death: a a drug reaction",
    "Cause of the death was sepsis the",
    "Cause of the death was the the stroke",
    "Cause of the death was a shock an",
    "Cause of the death was stroke acute the",
    "Cause of the death was a the an sepsis",
    "Cause of the death was fever fever fever",
    "Cause of the death was drug toxicity the",
    "Cause of the death was cardiac reaction an",
    "Cause of the death was stroke stage",
    "Cause of the death was a sudden asthma the",
    "Cause of the death was the end the shock",
    "Cause of the death was cancer a",
    "Cause of the death was sepsis and the a malaria",
    "Cause of the death was a an acute cancer",
    "Cause of the death was heart bite",
    "Cause of the death was renal bite",
    "Cause of the death was snake failure",
    "Cause of the death was stevens-johnson attack",
    "Cause of the death was heart disorder injury attack",
    "Cause of the death was liver arrest the",
    "Cause of the death was lung syndrome an",
    "Cause of the death was anaphylactic bite",
    "Cause of the death was snake attack",
    "Cause of the death was ten ten ten",
    "Cause of the death was septic bite",
    "Cause of the death was renal attack attack",
    "Cause of the death was heart injury heart injury",
    "Cause of the death was drug dysfunction the",
    "Cause of the death was sepsis trauma overdose bleeding",
    "Cause of the death was a a drug reaction",
  ])("asks about a cause that is not whole: %s", asks);

  it.each([
    "Cause of death: acute liver failure",
    "Cause of death: severe septic shock and multi-organ failure",
    "Cause of death: a massive heart attack",
    "Cause of death: snake bite",
    "He died of a stroke",
    "Patient died of toxic epidermal necrolysis",
    "She died due to anaphylaxis",
  ])("knows a whole one: %s", (words) => expect(deathIn(words)).toBe("YES"));

  it.each([
    "He died of osmosis",
    "Patient died due to shockNo",
    "Cause of death: ruleoutsepsis",
    "Cause of death: diagnosis",
  ])("takes no other word for an illness: %s", asks);

  it("takes no day after today, by the calendar in India", () => {
    vi.useFakeTimers();
    try {
      for (const [now, last, next] of [
        ["2026-12-27T18:45:00Z", "28/12/2026", "29/12/2026"], // 00:15 on the 28th
        ["2026-12-28T17:00:00Z", "28/12/2026", "29/12/2026"], // 22:30 on the 28th
        ["2026-12-28T18:29:00Z", "28/12/2026", "29/12/2026"],
        ["2026-12-28T18:31:00Z", "29/12/2026", "30/12/2026"],
      ]) {
        vi.setSystemTime(new Date(now));
        expect(certainDeath(`Date of death: ${last}`)).toEqual({ day: last });
        asks(`Date of death: ${next}`);
        asks(`The patient died on ${next}`);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a story of a death with its day, and a day that is another's", () => {
  // The day is asked for after "yes": in a story it was the expiry of a drug, or the day of a relative's death, too often.
  it.each([
    "She collapsed and died in the ICU on 14/12/2026 at 4 am",
    "He took one dose, went into shock and expired on 14/12/2026",
    "The patient said her husband died on 14/12/2026.",
    "The patient collapsed after his father died on 14/12/2026.",
    "The patient is in ICU after his brother died on 14/12/2026.",
    "The ward nurse died on 14/12/2026. The patient is alive.",
    "The doctor who treated the patient died on 14/12/2026.",
    "The first patient died on 14/12/2026. This report concerns the second patient.",
    "The patient took tablets that expired on 14/12/2026.",
    "The drug expired on 14/12/2026. She collapsed and did not survive.",
    "His father died on 14/12/2026. The patient did not survive the reaction.",
    "Mother died on 14/12/2026. Patient passed on yesterday.",
    "Patient did not survive. His wife died on 14/12/2026.",
    "Her son died on 14/12/2026. The patient succumbed this morning.",
    "His mother died on 14/12/2026. The patient was no longer alive when I arrived.",
    "She collapsed and died on 14/12/2026 or 15/12/2026.",
    "She collapsed and died on 14/12/2026 or perhaps on 16/12/2026.",
    "She died on 14/12/2026, sorry, I meant 15/12/2026.",
    "She died on 14/12/2026, correction: the date was 15/12/2026.",
    "She died on 14/12/2026, but that was the admission date.",
    "She died on 14/12/2026 is incorrect. She is alive.",
    "She was not dead on 14/12/2026.",
    "He was declared dead on 14/12/2026, but that was only when the doctor arrived.",
    "Her discharge sheet says she died on 14/12/2026, but that date is wrong.",
    "The patient died on 14/12/2026? No, that was the date of admission.",
    "Patient died on 14/12/2026 was the example in the form.",
    "If a patient died on 14/12/2026, what do I select?",
    "She collapsed and died on 14/12/2026 or 16/12.",
    "He died on 14/12/2026. The correct date is unknown.",
    "The patient was admitted on 15/12/2026 after his uncle died on 14/12/2026.",
    "She died on 14/12/2026 - no, this is the day of hospitalisation.",
    "The patient had a rash. The IV expired on 14/12/2026.",
    "Patient died on 14/12/2026 is a question, not the answer.",
  ])("stores neither: %s", (words) => {
    expect(deathIn(words)).not.toBe("YES");
    expect(deathTold(words)).toBeNull();
  });
  it.each([
    "The drug then expired on 14/12/2026.",
    "The drug later expired on 14/12/2026.",
    "The drug, expired on 14/12/2026.",
    "Drug was in the ward and expired on 14/12/2026.",
    "Drug was in ICU and expired on 14/12/2026.",
    "The drug was in the ICU, expired on 14/12/2026.",
    "A drug then expired on 14/12/2026.",
    "The patient had a rash and the drug then expired on 14/12/2026.",
    "She collapsed and the drug later expired on 14/12/2026.",
    "The patient developed a rash and the drug, expired on 14/12/2026.",
    "The patient had fever and the drug suddenly expired on 14/12/2026.",
    "The drug in my ward then expired on 14/12/2026.",
  ])("is no death where a drug expired: %s", (words) => {
    expect(deathIn(words)).not.toBe("YES");
    expect(deathTold(words)).toBeNull();
  });
});

describe("“no more”", () => {
  it.each([
    "Patient is no more this morning.",
    "Our patient is no more ever since the second dose.",
    "He is no more at present.",
    "The patient is no more this afternoon.",
    "She is no more on this earth.",
    "He is no more post injection.",
    "Patient's no more after the second dose.",
    "He is no more following the injection",
    "She's no more, what to do now",
    "The baby was no more by morning",
  ])("is asked about, whatever follows: %s", asks);
  it.each([
    "He is no more in pain",
    "Patient is no more on oxygen",
    "She is no more vomiting",
    "He's no more breathless",
    "The patient is no more having fever",
    "The child is no more drowsy",
    "She is no more admitted",
    "Patient is no more on the ventilator",
    "He is no more on IV antibiotics",
  ])("is no death where the trouble is over: %s", (words) => expect(deathIn(words)).toBeNull());
});

describe("a text with a word that no plain report has", () => {
  it.each([
    "Outcome: fatal (0/1)",
    "Simulated patient. Patient died.",
    "Patient died of shock in the simulation.",
    "He died of an asthma attack in the drill.",
    "Patient died on the screen in the training video.",
    "Standardized patient. Patient died.",
    "Standardised patient. Patient died.",
    "Virtual patient. The patient died.",
    "Training patient. The patient died.",
    "Outcome: fatal (1/0)",
    "Outcome: fatal (0 / 1)",
    "Outcome: fatal 0/1",
    "Patient died of embarrassment.",
    "He died of boredom.",
    "She died of laughter.",
    "Patient died of shame.",
    "He died from laughing.",
    "The patient died of laughter at home.",
    "Patient died of fright in the game.",
    "Mannequin session. Patient died.",
    "The patient died in the OSCE station.",
    "Patient died in my dream.",
    "He died in the serial last night.",
    "The patient died in the poster.",
    "Patient died in chapter 4.",
    "Patient died in the given exercise.",
    "The nurse received training. Patient died.",
    "Simulation 5 days. Patient died.",
    "Exam patient. He died after the injection.",
    "Outcome: fatal 1",
    "Outcome: 1. fatal",
    "1. Fatal 2. Recovered",
    "Outcome: fatal = 1",
    "Outcome: fatal, code 5",
    "Outcome: fatal (code 5)",
    "Outcome: fatal #",
    "Outcome: fatal {}",
    "Outcome: fatal <>",
    "Outcome: fatal __",
    "Outcome: fatal ...",
    "Outcome: fatal ____",
    "Outcome: fatal (A)",
    "Outcome: a. fatal",
    "Outcome: fatal (b)",
    "Outcome: fatal ( )",
    "Outcome: fatal (yes)",
    "Outcome: fatal %",
    "Patient died. LOL",
    "Patient died haha",
    "Patient died of love",
    "He died in the ward round presentation.",
    "Teaching round: patient died of sepsis.",
    "Webinar notes: patient died of shock.",
    "Actor patient. She died.",
    "The patient died in the skit.",
    "The patient died in the podcast.",
    "Patient died in the CPR class.",
    "The patient died in act two.",
    "Robot patient. Patient died.",
    "Software check. Patient died.",
    "Dry run. Patient died.",
    "Patient died (dry run).",
    "App check: patient died",
    "Patient died, just playing",
    "Patient died in the simulator at 4 pm.",
    "The patient died in the cartoon.",
    "Puzzle: the patient died of shock.",
    "Patient died of cuteness",
    "Patient died of a broken phone",
    "My phone died. Patient fine.",
    "He died of thirst for knowledge.",
    "Patient died a thousand deaths",
    "Patient died. Ha ha.",
    "Outcome: fatal (0) recovered (1)",
    "Outcome: fatal 1 recovered 2",
    "Outcome: fatal 0",
    "Patient code died",
    "Code: patient expired",
    "Patient died in level 3",
    "Patient expired, session expired",
    "Password expired. Patient fine.",
    "He died in the war game",
    "Patient died in the reel",
    "Patient died in the play",
    "Patient died in the book",
    "The patient died in the class activity.",
    "Pretend case: patient died",
    "The patient died in the comic.",
    "Patient died on TV.",
    "The patient died in the VR headset.",
    "The patient died in our workshop.",
    "Patient died in the tabletop session.",
    "The patient died on slide 5.",
    "The patient died in the exam paper.",
    "Outcome: fatal [1]",
    "Outcome: fatal 1=yes 2=no",
    "Outcome: fatal; recovered; unknown",
    "Outcome: fatal - code",
    "Outcome: fatal (F)",
    "Outcome: fatal (specify date)",
    "The patient died in the script.",
    "Trainee entry. The patient died.",
    "The patient died in the app.",
    "Bot patient. The patient died.",
    "AI patient. The patient died.",
    "The patient died in the vignette.",
    "Patient A died.",
    "Patient X died.",
    "Patient 3 died of shock.",
    "Patient died of the giggles.",
    "Patient died of old jokes.",
    "He died of FOMO.",
    "He died of cringe at home.",
    "She died of secondhand embarrassment.",
    "Patient died of heat in the memes.",
    "The patient died in the ad.",
    "The patient died in season two.",
    "The patient died in our WhatsApp forward.",
    "A patient died in the news.",
    "Outcome: fatal / 1",
    "Outcome: fatal, 0",
    "Outcome: fatal 0 1 2",
    "Outcome: fatal (1) (2)",
    "Outcome: fatal ,,,",
    "Outcome: fatal ~",
    "Fatal outcome: n",
    "Died: n",
    "Death: -",
    "Date of death: --",
    "Date of death: 00/00",
    "Date of death: 0/1",
    "Date of death: 1/0",
    "Death date: (0/1)",
    "Patient expired ( / )",
    "Patient died in the drama.",
    "The patient died in the prank.",
    "Theory paper: patient died of shock.",
    "Crash course: patient died.",
    "Mega code: patient died after CPR.",
  ])("asks, and never records a death: %s", asks);
  it.each([
    "Outcome: fatal (-)",
    "Patient died (-)",
    "Death confirmed (-)",
    "Patient expired (-)",
    "Death (-)",
    "Discharge status: expired (-)",
    "Patient died of shock (no)",
    "Patient died of shock confirmed no",
    "Patient died of shock not confirmed",
    "Patient died of shock in the history only",
    "Patient died of shock (not confirmed)",
    "She died in ICU (no)",
    "She died in ICU confirmed no",
    "She died in ICU in the history only",
    "Patient died of shock in the notes.",
    "Patient died of shock not confirmed.",
    "Patient died now well.",
  ])("a denial or a mark after the statement asks: %s", asks);
  it.each(["Outcome: fatal (0/1)", "Simulated patient. Patient died.", "Patient died of shock in the simulation."])(
    "does not answer whether the patient died: %s",
    (words) => expect(rightStatement("died", words)).toBeNull(),
  );
  it("keeps a direct answer to a plain one, where the illness may have any name", () => {
    for (const words of [
      "Yes, he died of kala azar",
      "yeah",
      "haan",
      "The photo is wrong, he died",
      "Expired on 14/10",
    ])
      expect([words, rightStatement("died", words)]).toEqual([words, "YES"]);
    for (const words of ["He died from shock in simulation", "Yes, he died of sepsis in training"])
      expect([words, rightStatement("died", words)]).toEqual([words, null]);
  });
});

describe("a second sentence", () => {
  const DEATHS = [
    ...["Patient died", "The patient died yesterday", "He died in the ICU", "Outcome: fatal"],
    ...["The patient expired", "The patient died of shock"],
  ];
  it.each([
    "Not my patient",
    "It was the next patient",
    "It was his father",
    "That was the patient in bed 5",
    "This was last year",
    "Patient is conscious",
    "Patient is eating well",
    "Still in the ward",
    "BP is normal now",
    "Did he",
    "He is still walking",
    "Outcome unknown",
    "Patient is at home now",
    "Patient is in OPD now",
    "Patient is speaking now",
    "Patient still in ICU",
    "Patient still on treatment",
    "She is still taking medicine",
    "The patient is having treatment now",
    "The patient is still at home",
    "The patient is still in hospital",
    "He had fever and rash",
    "CPR was given",
  ])("asks in both orders: %s", (other) => {
    for (const death of DEATHS) for (const words of [`${other}. ${death}.`, `${death}. ${other}.`]) asks(words);
  });
  it("asks about a death of long ago", () => {
    for (const words of ["Old patient died last year.", "The patient died 3 years ago."]) asks(words);
    expect(deathIn("The patient died last week.")).toBe("YES");
  });
});

describe("a plain report", () => {
  it.each([
    "Patient could not be revived.",
    "Patient passed away last night in the ICU.",
    "The patient died of severe Stevens-Johnson syndrome.",
    "Patient died on Friday at home.",
    "Died in ICU on 25/12/2026.",
    "Outcome: Fatal",
    "The patient died of dengue.",
    "The patient did not survive.",
    "Patient died on 14/10.",
    "Cause of death: acute liver failure",
    "Outcome - death",
  ])("in a listed form is recorded at once: %s", (words) => {
    expect(deathIn(words)).toBe("YES");
  });
  it.each([
    "Patient took Clavam 625 and died the next day.",
    "He took Dolo 650 and expired at home.",
    "72 year old male on warfarin had brain bleed and died.",
    "Pt developed anaphylaxis after inj ceftriaxone and expired within 30 minutes.",
    "She had fever, rash and liver failure and died on 12/12/2026.",
    "Child died in the PICU yesterday morning.",
    "Patient was put on ventilator but expired on 20 December 2026.",
    "BP 60/40, pulse not felt, patient declared dead at 6:15 pm.",
    "He had cardiac arrest after the injection, CPR was given for 30 minutes, declared dead at 11 pm.",
    "Sir, the patient expired today morning.",
    "He died after 2 days of treatment.",
    "Expired on 24/12/2026 at 03:15 hrs.",
    "Rash all over body, then kidney failure. Patient died on 23/12/2026.",
    "After Augmentin injection patient had breathing difficulty and died.",
    "Patient had vomiting and loose motions for 3 days and then died.",
    "She was treated with steroids but died.",
    "Patient died while on dialysis.",
    "The patient died before reaching the hospital.",
    "The lady died in her sleep.",
    "Patient died. Post-mortem is pending.",
    "He died of TEN on day 9.",
    "Patient became drowsy, then unconscious, and died after 4 hours.",
    "Pt took 10 tablets of paracetamol and died of liver failure.",
    "The patient got an allergic reaction to penicillin and died.",
    "SpO2 fell to 60% and patient died.",
    "Patient died at 4.30 am, cause cardiac arrest.",
    "The boy died the same evening.",
    "Unfortunately the patient died despite adrenaline.",
    "Patient died in the ambulance on the way to hospital.",
    "He had chest pain, died in emergency.",
    "Death due to anaphylactic shock after ceftriaxone.",
    "The patient died in ward 3.",
    "Reaction started 20 minutes after cefixime, patient expired in one hour.",
    "He was brought dead to casualty.",
    "Patient expired in bed 12 at 2 am.",
    "Patient found dead in bed.",
    "45/F admitted with rash after phenytoin, died on day 5.",
    "60 yr old woman, diabetic, took glimepiride 2 mg, sugar 30, died.",
    "Baby of 3 months died after vaccine.",
    "Inj. Monocef 1 g given at 9 am, patient collapsed and died at 9:20 am.",
    "My father took aspirin and died.",
    "Patient died due to low BP and shock.",
    "Patient died even after treatment.",
    "Patient has died. Family is with the body.",
    "She bled from the nose and mouth and died.",
    "The patient was shifted to ICU and died there.",
  ])("that tells a story is asked about, never passed over: %s", asks);
});

describe("the year of a day of death", () => {
  const today = "2026-12-27";
  it.each([
    ...["28/12", "28/12 at 1000 hrs", "28/12 after treatment", "28/12 before admission", "28/12 after 1000 mg"],
    ...["28/12 after the injection", "28/12 after discharge", "on 28/12, after the first injection"],
    ...["28/12 - after admission", "The patient died on 28/12", "28-12", "28/12."],
  ])("is asked for when the day would be long ago: %s", (words) => {
    const said = /28.12/.exec(words)?.[0];
    expect(yearDoubt(words, today)).toEqual({
      date: "2025-12-28",
      ask: `“${said}” would be a day in 2025. Type the date of death with its year.`,
    });
  });
  it("is asked for with the name of the month too", () => {
    for (const [words, date] of [
      ["The patient died on 3rd May", "2026-05-03"],
      ["3 May at 5 pm", "2026-05-03"],
      ["Dec 28", "2025-12-28"],
    ])
      expect([words, yearDoubt(words, today)?.date]).toEqual([words, date]);
  });
  it("is asked for from the 183rd day on", () => {
    expect(yearDoubt("28/06", today)).toBeNull(); // 182 days
    expect(yearDoubt("27/06", today)?.date).toBe("2026-06-27");
  });
  it.each([
    ...["14/10", "27/12", "28/12/2025", "28.12.25", "28 Dec 2025", "28th December, 2025", "Dec 28, 2025"],
    ...["8 months ago", "yesterday", "28/12 2025", "dose 28/12/1", "31/02"],
  ])("is not asked for: %s", (words) => expect(yearDoubt(words, today)).toBeNull());
});
