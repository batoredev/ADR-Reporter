import { describe, expect, it } from "vitest";
import {
  cannotTell,
  deathIn,
  deathTold,
  heldToDeathSaid,
  rightStatement,
  saysAlive,
} from "@/lib/domain/clear-statement";

// Whether the patient died, or the reaction was serious, decides whether a report may be approved. Only an answer that
// is clear as a whole settles it; anything else is asked again.

describe("which statement an answer says is right", () => {
  it.each([
    "Yes",
    "yes he died",
    "Yes, the patient died",
    "Patient expired on 22/10/2026",
    "She passed away",
    "died",
    "Expired",
    "Death confirmed",
    "He is dead",
    "yes she died",
    "expired yesterday",
    "passed away",
    "he is no more",
    "Yes, unfortunately he died last night.",
    "patient died on 14/12/2026 at 4 am in the ICU",
    "died of sepsis",
    "She died due to anaphylaxis on 3 May 2026",
    "Yes sir, expired",
    "he didn't survive",
    "declared dead at 5.30 pm",
    "Yes. He died.",
    "FATAL",
    "passed away yesterday at home",
  ])("the patient died: %s", (text) => expect(rightStatement("died", text)).toBe("YES"));
  it.each([
    "No",
    "no he is alive",
    "No, the patient did not die",
    "She is alive",
    "Alive",
    "He did not die",
    "Still alive and recovering",
    "The summary is wrong, she is alive",
    "nahi, patient is alive",
    "no, alive",
    "did not die",
    "didnt expire",
    "she is fine now",
    "No, she's alive and well.",
    "he is still recovering",
    "patient recovered",
    "not dead",
    "No, he is stable now",
    "alive and doing well at home",
    "No, recovered on 14/12/2026",
    "the summary is wrong, he did not die",
  ])("the patient did not die: %s", (text) => expect(rightStatement("died", text)).toBe("NO"));
  it.each([
    "OK",
    "No information",
    "No confirmation",
    "Possibly alive",
    "I cannot tell if she is alive",
    "Maybe he died",
    "Her father died",
    "The medicine expired",
    "Death not confirmed",
    "I do not know if he died",
    "She is not alive?",
    "no he expired",
    "yes recovered",
    "died?",
    "I will ask the ward",
    "was better, then died",
    "no idea about that patient sorry",
    "ok",
    "fine",
    "well",
    "better",
    "He may have died",
    "I think he died",
    "Yes, I think so",
    "maybe",
    "his mother is alive",
    "the strip expired",
    "No, he died",
    "Yes, alive",
    "Not died of this",
    "he did not die of sepsis",
    "He died or not I do not know",
    "no more",
    "no, maybe",
    "yes if the summary says so",
    "Not sure, she is alive",
    "nobody told me he died",
    "discharged",
    "He almost died",
    "no doubt he died",
  ])("settles nothing: %s", (text) => expect(rightStatement("died", text)).toBeNull());
  it.each<[string, string | null]>([
    ["it was serious", "SERIOUS"],
    ["not serious", "NOT_SERIOUS"],
    ["non-serious", "NOT_SERIOUS"],
    ["mild", "NOT_SERIOUS"],
    ["she was admitted", "SERIOUS"],
    ["she was not admitted", null],
    ["yes", null],
    ["no", null],
    ["serious?", null],
    ["OK", null],
    ["maybe serious", null],
    ["The doctor was serious", null],
    ["No, not serious", "NOT_SERIOUS"],
    ["Yes, it was serious", "SERIOUS"],
    ["no it was mild", "NOT_SERIOUS"],
    ["no, serious", null],
    ["it was not serious at all", "NOT_SERIOUS"],
    ["patient was admitted for 3 days", "SERIOUS"],
    ["serious", "SERIOUS"],
    ["SERIOUS", "SERIOUS"],
    ["NOT_SERIOUS", "NOT_SERIOUS"],
    ["admitted to icu", "SERIOUS"],
  ])("serious or not: %s", (text, right) => expect(rightStatement("seriousCheck", text)).toBe(right));
  it.each([
    ["I do not know if he died", true],
    ["No information, but the patient expired on 22/10", false],
    ["No information but he expired", false],
    ["I do not know if he died.", true],
    ["Not sure", true],
    ["We cannot confirm", true],
    ["No information", true],
    ["cannot tell", true],
    ["not confirmed", true],
    ["Nobody knows", true],
    ["I cannot tell if she is alive", true],
    ["No confirmation", true],
    ["No", false],
    ["not dead", false],
    ["no, alive", false],
    ["OK", false],
    ["Not sure", true],
  ])("nobody can tell: %s (%s)", (text, told) => expect(cannotTell(String(text))).toBe(told));
});

describe("a guess is no statement", () => {
  it.each([
    "died from what I heard",
    "Maybe, he died",
    "he died, not confirmed",
    "he died, I think",
    "possibly alive, yes",
    "seems alive",
    "he is alive, I think",
    "no, not confirmed",
    "reportedly alive",
  ])("%s", (text) => expect(rightStatement("died", text)).toBeNull());
});

describe("a death in a longer text", () => {
  it.each<[string, string | null]>([
    ["Patient expired on 22/10/2026", "YES"],
    ["He passed away yesterday", "YES"],
    ["death due to anaphylaxis", "YES"],
    [
      "Patient took cefixime 200 mg, developed rash and swelling of the face, went into shock and died the next day",
      "DOUBT",
    ],
    ["After the second dose she collapsed and expired in the ICU on 22/10/2026.", "DOUBT"],
    ["Cause of death: anaphylaxis", "YES"],
    ["Condition on discharge: Expired", "YES"],
    ["The child was brought dead", "DOUBT"],
    ["patient could not be saved", "YES"],
    ["outcome fatal", "YES"],
    ["He was given adrenaline but he died", "DOUBT"],
    ["Death summary. Patient expired at 5.30 pm", "DOUBT"],
    ["No pulse, declared dead, expired 5.30 pm", "DOUBT"],
    ["did not survive, died at 4 am", "DOUBT"],
    ["60 year old male with diabetes died of shock", "DOUBT"],
    ["Patient's mother says the child died", "DOUBT"],
    ["Maybe he died", "DOUBT"],
    ["He may have died", "DOUBT"],
    ["I think the patient expired", "DOUBT"],
    ["I do not know if he died", "DOUBT"],
    ["Death not confirmed", "DOUBT"],
    ["Heard that she passed away", "DOUBT"],
    ["died?", "DOUBT"],
    ["The mother died", "DOUBT"],
    ["Father died of MI", "DOUBT"],
    ["Her father died", "OTHER"],
    ["the patient's father expired last year", "OTHER"],
    ["The medicine expired", "OTHER"],
    ["the strip was already expired", "OTHER"],
    ["She was given expired tablets", "OTHER"],
    ["another patient died", "OTHER"],
    ["Family history: father died of MI", "OTHER"],
    ["She did not die", "NO"],
    ["no death", "NO"],
    ["not fatal", "NO"],
    ["the rash died down", null],
    ["dead skin peeling", null],
    ["risk of death explained", null],
    ["potentially fatal reaction", null],
    ["she nearly died", null],
    ["Not serious", null],
    ["Possibly expired at home", "DOUBT"],
    ["he may be dead", "DOUBT"],
    ["possibly fatal reaction", null],
    ["nobody died", "NO"],
    ["Death: No", "NO"],
    ["Death: Yes", "YES"],
    ["Outcome: (Expired)", "DOUBT"],
    ["not known allergic, died on table", "DOUBT"],
    ["not known if so, he died", "DOUBT"],
    ["the patient did not die but is still in the ICU", "NO"],
    ["she did not die of the rash but of sepsis", "DOUBT"],
    ["he is brain dead", "DOUBT"],
    ["recovering", "NO"],
    ["took the last tablets on 3/12, no more tablets", null],
    ["Ramesh died", "DOUBT"],
    ["he died, sorry he is alive", "DOUBT"],
    ["Patient died. Her father also died last year.", "DOUBT"],
    ["succumbed to sepsis", "DOUBT"],
    ["The patient was admitted, the tablets had expired", "OTHER"],
    ["he died in May 2026", "DOUBT"],
    // The doubt may stand beside the statement, and may be about the cause only.
    ["Maybe, he died", "DOUBT"],
    ["He died, not confirmed", "DOUBT"],
    ["Not sure, he died", "DOUBT"],
    ["He died. Not confirmed.", "DOUBT"],
    ["he died, I think", "DOUBT"],
    ["he died from what I heard", "DOUBT"],
    ["Patient reportedly died", "DOUBT"],
    ["he died but not confirmed", "DOUBT"],
    ["Patient expired due to suspected sepsis", "DOUBT"],
    ["Cause of death: probable anaphylaxis", "DOUBT"],
    ["death due to possible drug reaction", "DOUBT"],
    ["Patient had suspected anaphylaxis and expired", "DOUBT"],
    ["Probable rash due to amoxicillin was seen on day 2, later the patient died", "DOUBT"],
    ["No information from the ward, but the patient expired on 22/10", "DOUBT"],
    ["Possible DRESS. Patient expired on 14/12/2026.", "DOUBT"],
    ["The patient collapsed, cause not known, and died in the ICU", "DOUBT"],
    ["Patient died, cause not known", "DOUBT"],
    ["patient died, unknown cause", "DOUBT"],
    ["died", "YES"],
    ["he is dead", "YES"],
    ["Patient's relatives say he died", "DOUBT"],
    ["told by the son that the patient died", "DOUBT"],
    ["Relatives were not sure about the medicine. He died at home.", "DOUBT"],
  ])("%s: %s", (words, said) => expect(deathIn(words)).toBe(said));
  it.each([
    ["He is recovering now. Rash is gone.", true],
    ["The rash is better", false],
    ["He did not die. He recovered.", true],
  ])("says the patient is alive: %s (%s)", (text, alive) => expect(saysAlive(String(text))).toBe(alive));
  it.each([
    ["digits", `${"1".repeat(60)} x died`],
    ["ages", `${"12 year old ".repeat(300)}x died`],
    ["what may stand before it", `${"despite then ".repeat(300)}x died`],
    ["causes", `${"dead due to a of b ".repeat(300)}x`],
    ["spaces", `died${" ".repeat(3000)}x`],
  ])("takes no time on many %s", (_, words) => {
    const from = performance.now();
    deathIn(words);
    rightStatement("died", words);
    expect(performance.now() - from).toBeLessThan(2000);
  });
  it("takes no time on a very long text", () => {
    const from = performance.now();
    for (const text of [
      "died " + "on 3 may ".repeat(400) + "x",
      "she is " + "still now ".repeat(400) + "x",
      "the patient has had ".repeat(200) + "expired",
      "he died, ".repeat(450),
    ]) {
      rightStatement("died", text);
      deathIn(text);
    }
    expect(performance.now() - from).toBeLessThan(500);
  });
});

describe("the expiry of a pack is no death", () => {
  it.each(["batch AB12, expired 10/2026", "batch no 1234 expired 10/2026", "the strip had expired"])("%s", (text) => {
    expect(deathIn(text)).toBe("OTHER");
    expect(deathTold(text)).toBeNull();
  });
  // A month and nothing about a pack: the patient may have died in October.
  it.each(["Expired 10/2026", "expired 10/26", "expired in Oct 2026", "He took the tablets, expired 10/2026"])(
    "%s: asked about, unless the question was about the print on the pack",
    (text) => {
      expect(deathIn(text)).toBe("DOUBT");
      expect(deathIn(text, "medicine")).toBe("DOUBT");
      expect(deathTold(text)).toBeNull();
    },
  );
  it.each([
    "Expired",
    "It has expired",
    "Expired 10/2026",
    "Yes, expired 10/26",
    "expired last month",
    "AB12, expired in Oct 2026",
  ])("to the question about the print on the pack: %s", (text) => expect(deathIn(text, "pack")).toBe("OTHER"));
  it("the word alone is no expiry to any other question", () => {
    expect(deathIn("expired", "medicine")).toBe("DOUBT");
    expect(deathTold("expired", "medicine")).toBeNull();
    expect(deathIn("expired")).toBe("DOUBT");
    expect(deathIn("expired", "outcome")).toBe("YES");
    for (const asked of ["medicine", "pack"] as const) {
      expect(deathIn("patient expired on 22/10/2026", asked)).toBe("YES");
      expect(deathIn("expired after the injection", asked)).toBe("DOUBT");
    }
  });
  it("a day or an hour is a death", () => {
    for (const text of ["expired on 22/10/2026", "expired 5.30 pm", "patient expired on 12/10", "expired yesterday"])
      expect(deathIn(text, "outcome"), text).toBe("YES");
  });
});

describe("yes and no to another question say nothing of a death", () => {
  it.each(["yes", "Yes.", "y", "YES", "haan", "no", "No.", "n", "nahi", "yes, 200 mg", "Yes, it was given again"])(
    "%s",
    (text) => {
      expect(deathIn(text)).toBeNull();
      expect(deathTold(text)).toBeNull();
      const read = { entity: "case", field: "rechallenge", value: "YES", sourceText: text };
      const report = { outcome: "RECOVERING", seriousnessCriteria: [] };
      expect(heldToDeathSaid([read], text, report, "rechallenge")).toEqual({ updates: [read], unclear: null });
    },
  );
});

describe("a death told in so many words, with its day as written", () => {
  it.each<[string, string | null]>([
    ["Patient expired on 22/10/2026", "22/10/2026"],
    ["He died on 14 December 2026.", "14 December 2026"],
    ["Yes, she passed away yesterday", "yesterday"],
    ["She died in the ICU on 14/12/2026 at 4 am", "14/12/2026"],
    ["The patient died of sepsis on 3rd May 2026", "3rd May 2026"],
    ["Date of death: 14/12/2026. Cause of death: sepsis", "14/12/2026"],
    ["he died", null],
  ])("%s", (text, day) => {
    const told = deathTold(text);
    expect(told?.day).toBe(day);
    expect(text).toContain(told!.quote);
  });
  it.each([
    "Maybe he died on 14/12/2026",
    "her father died yesterday",
    "the child has a dead tooth",
    "the patient's insurance expired",
    "cause of death explained",
    "no death",
  ])("not from: %s", (text) => expect(deathTold(text)).toBeNull());
});

describe("what is read from an answer is held to it", () => {
  const alive = { outcome: "RECOVERING", seriousnessCriteria: [] as string[] };
  const dead = { outcome: "FATAL", seriousnessCriteria: ["DEATH"] };
  const read = (field: string, value: string, sourceText = "") => ({ entity: "case", field, value, sourceText });
  const fatal = [
    read("outcome", "FATAL"),
    read("seriousAnswer", "YES"),
    read("seriousnessCriteria", '["DEATH"]'),
    read("deathDate", "2026-12-14"),
  ];
  const fields = (updates: { field: string }[]) => updates.map((u) => u.field);

  it("records a death that is told", () => {
    const { updates, unclear } = heldToDeathSaid(fatal, "Patient expired on 14/12/2026", alive, "outcome");
    expect(updates).toEqual(fatal);
    expect(unclear).toBeNull();
  });
  it("records nothing of a doubtful one, and asks", () => {
    const { updates, unclear } = heldToDeathSaid(fatal, "She had a rash. Maybe she died.", alive, "outcome");
    expect(updates).toEqual([]);
    expect(unclear).toEqual({ field: "outcome", value: "FATAL", quote: "Maybe she died." });
  });
  it("records nothing of somebody else's, and asks nothing", () => {
    for (const text of ["Her father died", "The medicine expired"])
      expect(heldToDeathSaid(fatal, text, alive, "outcome")).toEqual({ updates: [], unclear: null });
  });
  it("asks nothing when the answer says that nobody died", () => {
    for (const text of ["She did not die", "no death", "He is recovering"])
      expect(heldToDeathSaid([read("outcome", "FATAL")], text, alive, "seriousness")).toEqual({
        updates: [],
        unclear: null,
      });
  });
  it("asks when a death was read from words that name none", () => {
    const { updates, unclear } = heldToDeathSaid([read("outcome", "FATAL")], "monitor went flat", alive, "outcome");
    expect(updates).toEqual([]);
    expect(unclear?.quote).toBe("monitor went flat");
  });
  it("keeps the other reasons it was serious", () => {
    const { updates } = heldToDeathSaid(
      [read("seriousnessCriteria", '["DEATH","HOSPITALISATION"]'), read("seriousAnswer", "YES")],
      "admitted, maybe died",
      alive,
      "seriousness",
    );
    expect(updates.map((u) => u.value)).toEqual(['["HOSPITALISATION"]', "YES"]);
  });
  it("takes the date alone where the date is asked", () => {
    const date = [read("deathDate", "2026-12-14")];
    expect(heldToDeathSaid(date, "14/12/2026", dead, "deathDate").updates).toEqual(date);
    expect(heldToDeathSaid(date, "maybe she died on 14/12/2026", dead, "deathDate").updates).toEqual(date);
    expect(heldToDeathSaid(date, "her father died on 14/12/2026", dead, "deathDate").updates).toEqual([]);
  });
  it("does not turn a recorded death into a recovery because a rash is better", () => {
    const better = [read("outcome", "RECOVERING"), read("dose", "200 mg")];
    const { updates, unclear } = heldToDeathSaid(better, "The rash is better", dead, "dose");
    expect(fields(updates)).toEqual(["dose"]);
    expect(unclear?.value).toBe("RECOVERING");
    expect(heldToDeathSaid(better, "He is alive. The rash is better", dead, "dose").updates).toEqual(better);
  });
  it("leaves the question itself to a clear answer", () => {
    const { updates, unclear } = heldToDeathSaid(
      [...fatal, read("reactionTerms", "Rash")],
      "with a rash and shock, he died",
      alive,
      "died",
    );
    expect(fields(updates)).toEqual(["reactionTerms"]);
    expect(unclear).toBeNull();
  });
  it("leaves a medicine alone", () => {
    const pack = [{ entity: "medicine", field: "expiryDate", value: "2026-10", sourceText: "expired 10/2026" }];
    expect(heldToDeathSaid(pack, "The strip expired 10/2026", alive, "outcome")).toEqual({
      updates: pack,
      unclear: null,
    });
  });
});

describe("only a clause that says it whole, and is not taken back, tells of a death", () => {
  it.each([
    "Patient has expired tablets",
    "Patient has expired medicine at home",
    "He died. Actually he survived.",
    "Patient died. Sorry, wrong patient.",
    "Patient died. Correction, the patient recovered.",
    "Can you confirm that she died",
    "Patient died according to an unverified report.",
    "No evidence of death",
    "Date of death: not recorded",
    "Death: Not reported",
    "Patient died. No, that was another patient.",
    "He expired. Correction: he was discharged.",
    "She died. Wrong report, ignore this.",
    "Patient expired. Sorry, typed by mistake.",
    "He died. I mean he was about to die.",
    "Patient died - entered in error",
    "She passed away. Please ignore, it was bed 12.",
    "Please check that he died",
    "Tell me when he died",
    "Find out when she died",
    "Let me know once he has died",
    "Ask the ward when the patient died",
    "Doctor will confirm he died",
    "Need to verify the patient died",
    "Waiting for confirmation that he died",
    "When the patient died is not known to me",
    "Patient had expired medicines at home",
    "Patient took expired tablets",
    "She was given an expired injection",
    "He used expired eye drops",
    "The patient's prescription expired",
    "Patient has an expired inhaler",
    "Child received expired syrup",
    "Patient expired tablets were taken",
    "His insurance has expired",
    "Patient's consent expired",
    "He was admitted after his wife died",
    "She became depressed when her husband died",
    "The patient's twin died",
    "Patient in the next bed died",
    "His dog died",
    "Roommate died",
    "A patient on the same drug died last year",
    "Other patients have died of this",
    "Many patients died of this drug",
    "Patient's father expired last year",
    "Death: ",
    "Death certificate not issued",
    "No deaths reported",
    "Cause of death: NA",
    "Date of death (if applicable):",
    "Death / Life threatening / Hospitalisation",
    "Outcome options: recovered, fatal, unknown",
    "Seriousness criteria: death, disability",
    "Outcome: fatal / recovered / unknown",
    "Mortality risk explained to relatives, death possible",
    "In case of death inform the PvPI",
    "Counselled about death",
    "Patient was afraid he had died",
    "Patient says he died inside",
    "He nearly died",
    "She almost passed away",
    "Patient was dead tired",
    "Pain died away",
    "Rash died down",
    "Brought dead cells",
    "Patient thought he had died",
    "He died and was revived",
    "Clinically dead for two minutes, then resuscitated",
    "Patient died on the table but was resuscitated and is now in ICU",
    "Deceased donor kidney transplant patient",
    "Patient received a kidney from a deceased donor",
    "Fatal if swallowed",
    "Not fatal",
    "Non-fatal reaction",
    "Patient does not have expired drugs",
    "DNR signed, death expected",
    "Expected to die soon",
    "He will be dead by tomorrow",
    "Patient to be declared dead?",
    "Wish she had died",
    "Rumour is that he died",
    "As per attender patient died, ward says alive",
    "The report says he died, but that is wrong",
    "The summary says the patient expired which is not correct",
    "It is false that he died",
    "It is not true that she died",
    "Nobody told us he died",
    "Why does it say he died",
    "The form says died",
    "Died: 0",
    "Deaths: 0",
    "Died 0",
    "Death from anaphylaxis is rare",
    "Death due to cefixime can occur",
    "Death within 24 hours is common",
    "Death due to anaphylaxis was ruled out",
    "If taken with alcohol, it is fatal",
    "This reaction is fatal in 10%",
    "Side effects: rash, shock, death",
    "She had taken tablets, expired",
    "He took tablets and capsules, expired",
    "The strip was open and expired",
    "Checked the strip and expired",
    "He died laughing",
    "Patient died in the previous report",
    "In my previous report the patient died",
    "Patient with a friend who died",
    "Patient with a nurse who had died",
    "The patient and her mother died",
    "Patient died ... not",
    "Patient died (not)",
    "Patient died no",
    "Outcome: Alive / Expired",
    "Outcome: Expired / Discharged",
    "Date of death: 00/00/0000",
    "Reason: death of husband",
    "Death in the family",
    "History of sudden death",
    "He died? No",
    "Patient died, not discharged",
    "She died, her baby survived",
    "Patient died. Ignore",
    "Patient died wait no",
    "Patient died. Oops",
    "Patient died. Not him",
    "He died. He is fine",
    "Patient died but later came back",
    "The report states: patient died",
    "Informed that he was ill and died",
    "John took it and died",
    "Cat ate it and died",
    "Patient found dead drunk",
    "Patient is dead against taking it",
    "She is no more in pain",
    "He had no more rash",
    "Patient died to know",
    "Death of brother last month",
    "Patient said, he died",
    "Patient died in the draft only",
    "Patient died yesterday is what I was told",
    "He must have died",
    "He should have died",
    "He will have died",
    "He could have died",
    "He was dying",
    "He had died once before",
    "Patient died in a dream",
    "Patient expired card",
    "Patient expired medicine",
    "Patient has expired paracetamol",
    "Patient expired cefixime",
    "He had expired cefixime 200",
    "Patient expired drug given",
    "Seriousness: Death / Life threatening",
    "Was the outcome death",
    "death or recovery",
    "Patient did not die, he expired the card",
    "None died",
    "Two died",
    "Someone died",
    "Everyone died",
    "Nobody died",
    "The nurse died",
    "Doctor died",
    "Who died",
    "Baby of the patient died",
    "Patient's baby died",
    "Donor died",
    "The donor was declared dead",
    "Patient's cat died",
    "Died? not sure",
    "Not died",
    "He never died",
    "Yet to die",
    "She died. Test entry",
    "Patient died. Just testing",
    "xyz patient died test",
    "The baby died",
    "Patient died in the form",
  ])("no death on its own: %s", (words) => {
    expect(deathIn(words)).not.toBe("YES");
    expect(deathTold(words)).toBeNull();
    expect(rightStatement("died", words)).not.toBe("YES");
  });
  it.each([
    "Patient expired on 22/10/2026",
    "He passed away yesterday",
    "Patient died due to anaphylaxis",
    "She died",
    "Patient expired",
    "The patient died on 3rd November",
    "He died in the ICU",
    "Death due to anaphylaxis",
    "Outcome: fatal",
    "Outcome: death",
    "Outcome: expired",
    "Date of death: 22/10/2026",
    "Cause of death: anaphylactic shock",
    "Patient was declared dead at 10:40 pm",
    "Brought dead",
    "Declared dead at 4.15 am in casualty",
    "Patient died due to sepsis and renal failure",
    "Sir, patient expired",
    "Patient expired sir",
    "Unfortunately the patient passed away",
    "Condition on discharge: Expired",
    "Patient expired on 22-Oct-2026 at 4:30 pm",
    "Pt died on 22 Oct 2026",
    "Seriousness: Death",
    "Patient could not be saved",
    "Patient passed away from cardiac arrest",
  ])("a death: %s", (words) => {
    expect(deathIn(words)).toBe("YES");
    expect(deathTold(words)).not.toBeNull();
  });
  it.each([
    "Expired",
    "Patient died two days later",
    "Developed rash, then shock and died",
    "Patient went into cardiac arrest and could not be revived",
    "CPR was given but patient expired",
    "Rash started on 20/10. Shifted to ICU. Patient expired on 22/10/2026.",
    "She had breathlessness after the injection and died within an hour",
    "Patient succumbed to sepsis on 14 Dec",
    "The child died the same day",
    "Patient died yesterday. He was taking amoxicillin 500 mg for 3 days",
    "Patient expired on 22/10. The rash started on 20/10",
    "After the second dose she collapsed and expired in the ICU on 22/10/2026.",
    "Death summary. Patient expired at 5.30 pm",
    "Outcome: (Expired)",
    "patient died, unknown cause",
    "A 60 year old man with diabetes died in the ICU",
    "65-year-old male developed anaphylaxis and expired",
    "On 22/10 patient expired",
    "At 4 am the patient died",
    "After 2 days the patient died",
    "Within an hour he died",
    "Despite treatment patient died",
    "She was given injection and died",
    "Took 2 tablets, collapsed, and she died",
    "Patient died. This is confirmed.",
    "He had fever, rash and later died",
    "The reaction was fatal",
    "It resulted in death",
    "Wrong dose given and patient died",
    "Medication error, patient died",
    "Patient died. Cause: anaphylaxis",
    "He took the tablet and expired within an hour",
    "Patient died after taking expired tablets",
    "Patient died on 22/10/2026. Reported by Dr Rao.",
    "A 2 month old baby died in the NICU",
  ])("a death in a story, or in a form that is not listed, is asked about: %s", (words) => {
    expect(deathIn(words)).toBe("DOUBT");
    expect(deathTold(words)).toBeNull();
  });
  it.each([
    "He did not make it",
    "We lost the patient",
    "Patient lost his life",
    "Patient demised",
    "Resuscitation failed",
    "Pt exp.",
    "Left for heavenly abode",
    "She did not die of sepsis but of anaphylaxis",
    "The mother died after delivery",
    "The baby died",
  ])("asked about, not passed over: %s", (words) => expect(deathIn(words)).toBe("DOUBT"));
  it.each([
    "Our patient is no longer alive.",
    "She has since passed on.",
    "They were unable to save the patient's life and he passed on.",
    "Patient passed on 22/10/2026",
    "No death certificate available, status awaited.",
    "No died yesterday",
    "He has not died of the rash but of sepsis",
    "Body sent for post mortem",
    "Patient expird",
    "Outcome: possibly fatal",
    "Patient at risk of bleeding died",
    "Patient died out of hospital",
    "My father died",
    "The baby died at 5 pm",
    "The baby expired on 22/10/2026",
    "Found dead by her husband",
    "Feeling of impending death, then he died, not confirmed",
    "Patient passed away from our care to another hospital.",
    "Expired, injection was given",
    "Expired injection was given at 5 pm",
    "Expired medicine stopped",
    "Patient had a rash. Batch AB123, expired.",
    "As per wife, her husband expired",
    "She took it in pregnancy, her son died",
  ])("asked about as well: %s", (words) => expect(deathIn(words)).toBe("DOUBT"));
  it("DOA and DOD on a hospital paper are the days of admission and discharge", () => {
    expect(deathIn("DOA: 12/10/2026 DOD: 15/10/2026")).toBeNull();
  });
  it.each([
    ["Date of death: 22/10/2026", "22/10/2026"],
    ["Patient expired on 22-Oct-2026 at 4:30 pm", "22-Oct-2026"],
    ["Died: 0", null],
  ])("the day of it: %s", (words, day) => expect(deathTold(words)?.day ?? null).toBe(day));
});

// Nobody is asked about what is taken for somebody or something else, so a death must never be. Every combination.
describe("a death is not passed over, whatever stands beside it", () => {
  const PATIENTS = [
    "Patient",
    "The patient",
    "He",
    "She",
    "Pt",
    "A 60 year old man",
    "Patient on this medicine",
    "Patient who took the drug",
    "Patient taking tablets",
    "The patient given this injection",
    "Patient with drug allergy",
    "Patient whose father is diabetic",
    "Our patient",
    "My father",
    "The mother",
    "",
    "Then",
    "After the injection",
    "After 2 tablets",
    "Following medicine",
    "IV injection given",
    "Took two tablets and",
    "Swallowed tablets,",
    "Post injection",
    "No improvement,",
    "Medicine stopped,",
    "No",
  ];
  const DEATHS = [
    "died",
    "expired",
    "has expired",
    "had expired",
    "passed away",
    "was declared dead",
    "is dead",
    "was found dead",
    "succumbed",
    "did not survive",
    "could not be saved",
    "is no longer alive",
    "has passed on",
  ];
  const BESIDE = [
    "",
    " after taking tablets",
    " after 2 tablets",
    " due to injection",
    " with drug reaction",
    " because of the drug",
    " after his wife gave the medicine",
    " in his brother's house",
    " as told by his son",
    ", informed by her husband",
    " in the arms of his wife",
    " at 5 pm after injection",
    " on 22/10/2026",
    " in October 2026",
    " 10/2026",
    " yesterday",
    " out of hospital",
    " in sleep",
    " down the stairs",
    " while on tablets",
    " despite injection",
    " and medicine was stopped",
    ", medicine was stopped",
    ". Tablets were given by his wife",
    " tablets stopped",
    " same day injection stopped",
    " within 2 hours of injection",
    " not due to the drug",
    " last month",
  ];
  const BEFORE = [
    "",
    "No expired tablets were used. ",
    "The strip was not expired. ",
    "No death in family. ",
    "The medicine had expired. ",
    "Family history: father died of MI. ",
    "Her father died last year. ",
  ];
  const passedOver = (befores: string[], asked: "medicine" | null) =>
    befores.flatMap((before) =>
      PATIENTS.flatMap((who) =>
        DEATHS.flatMap((death) =>
          BESIDE.map((beside) => `${before}${who} ${death}${beside}`)
            // "No expired tablets stopped" is no sentence.
            .filter((text) => !/\bNo expired (?:tablets|injection)\b(?! were)/.test(text))
            .filter((text) => !["YES", "DOUBT"].includes(deathIn(text, asked) ?? "")),
        ),
      ),
    );
  it("in one sentence", () => {
    expect(passedOver([""], null)).toEqual([]);
    expect(passedOver([""], "medicine")).toEqual([]);
  });
  it("after another sentence", () => expect(passedOver(BEFORE.slice(1), null)).toEqual([]), 60_000);
});

describe("things and other people are not asked about", () => {
  it.each([
    "The medicine was expired",
    "The strip was expired when he took it",
    "The tablets he took had expired",
    "Paracetamol tablets were expired",
    "The injection given was expired",
    "He took expired tablets",
    "She was given expired tablets by the pharmacy",
    "He used expired eye drops",
    "Reaction due to expired tablets",
    "Expired medicine was taken by mistake.",
    "Expired paracetamol tablets were given to the patient",
    "Batch AB123, expired.",
    "Patient has expired tablets at home",
    "No expired medicine was used",
    "The medicine expired last month",
    "The strip expired in Oct 2026",
    "His elder brother died last year",
    "Many patients have died of this drug",
    "Family history: father died of MI, mother died of stroke",
    "Family history of sudden death",
    "Depressed since the death of her husband",
    "The patient in the next bed died",
  ])("%s", (text) => expect(deathIn(text)).toBe("OTHER"));
  it.each([
    "No death reported",
    "The reaction was not fatal",
    "The strip was not expired",
    "The rash died down after 2 days",
    "This can be fatal",
    "Feeling of impending death during the reaction",
    "Dead feeling in the left hand",
    "The rash died out in two days",
    "The message was passed on to the ward",
    "I passed on the form to the doctor",
    "Unable to save the form",
    "He passed urine",
  ])("%s", (text) => expect(["NO", null]).toContain(deathIn(text)));
});

// Found by Codex on 27 December 2026: a line that nobody has filled in, an example, and a patient who left were stored
// as deaths, and "discharged alive yesterday" as proof that the patient is alive today.
describe("the answer to “Did the patient die?” is about today, and about dying", () => {
  it.each([
    "Patient passed away from our care",
    "She passed away from our service",
    "passed away from follow-up",
    "passed away from medical supervision",
    "He passed away from the clinic",
    "expired from our records",
    "Patient passed away from treatment",
    "passed away from cancer care",
    "passed away from the covid ward",
    "Patient died from our service",
    "he passed away from here",
    "passed away from dialysis",
    "passed away due to transfer",
    "passed away to another hospital",
    "He was discharged alive yesterday",
    "discharged alive",
    "Patient was discharged alive on 14/12/2026",
    "He survived yesterday",
    "recovered on 14/12/2026",
    "recovered last week",
    "Yes, discharged alive",
    "discharged alive and well",
    "got discharged alive",
    "He was discharged alive but came back",
    "She recovered two days later",
    "the summary is wrong, he was discharged alive",
    "yes, fine",
    "Yes passed away from our service",
    "died of ____",
    "expired on ____",
  ])("settles nothing: %s", (text) => expect(rightStatement("died", text)).toBeNull());
  it.each([
    "passed away from sepsis",
    "She passed away from cardiac arrest yesterday",
    "died from anaphylaxis",
    "expired due to septic shock",
    "passed away from sepsis in hospital",
    "Yes, she passed away from pneumonia",
    "died due to multi organ failure",
  ])("the patient died: %s", (text) => expect(rightStatement("died", text)).toBe("YES"));
  it.each([
    "No, he was discharged alive yesterday",
    "No he was discharged alive",
    "No, recovered on 14/12/2026",
    "He is alive and well",
    "No, she survived",
    "She recovered",
    "he has recovered completely",
    "No, discharged alive on 14/12/2026",
    "He is fine now, discharged alive last week",
  ])("the patient did not die: %s", (text) => expect(rightStatement("died", text)).toBe("NO"));
});

describe("a line left empty, an example or a transfer is no death", () => {
  it.each([
    "Cause of death: ____",
    "Cause of death: blank",
    "Cause of death: to be filled",
    "Cause of death: pending",
    "Cause of death: awaited",
    "Cause of death - pending",
    "Cause of death is awaited",
    "Cause of death: ...",
    "Cause of death: ?",
    "Cause of death: xx",
    "Cause of death: NK",
    "Cause of death: see below",
    "Cause of death: as per PM report",
    "Cause of death: not anaphylaxis",
    "Cause of death: tbd",
    "Cause of death: enter here",
    "Cause of death: under investigation",
    "Cause of death: later",
    "Cause of death: diagnosis",
    "Cause of death: (if any)",
    "Cause of death: -",
    "Cause of death: the medicine",
    "Death due to: ____",
    "Death due to ____",
    "Death due to pending",
    "Death on ____",
    "Death at",
    "Death on dd/mm/yyyy",
    "Date of death: dd/mm/yyyy",
    "Date of death: ____",
    "Date of death: pending",
    "Time of death: ____",
    "Patient died on ____",
    "Patient died on ...",
    "Patient died on __/__/____",
    "Patient expired at ____ on ____",
    "Patient died of",
    "The patient died due to ____",
    "Patient died on 00/00/0000",
    "Patient died on xx/xx/xxxx",
    "Patient died on <date>",
    "Patient died on -",
    "The patient expired on (date)",
    "Outcome: fatal / ____",
    "The following is just an example. The patient died.",
    "For example, the patient died.",
    "Example: the patient died",
    "This is an example. Patient expired on 22/10/2026.",
    "Just an example, the patient died",
    "Sample text. The patient died.",
    "This is a test. The patient died.",
    "Test. The patient died.",
    "Testing. Patient died on 22/10/2026",
    "Test entry: patient died",
    "Consider this. The patient died.",
    "Let us say the patient died.",
    "Let us say. The patient died.",
    "Imagine this. The patient died.",
    "Suppose. The patient died.",
    "For teaching. The patient died.",
    "For teaching, the patient died.",
    "This is not real. The patient died.",
    "How do I write this. The patient died.",
    "I want to see what happens. The patient died.",
    "The next sentence is made up. The patient died.",
    "The text below is a template. The patient died.",
    "Do not record this. The patient died.",
    "Option B. The patient died.",
    "I read this somewhere. The patient died.",
    "A story. He died.",
    "Here is what it could say. The patient died.",
    "Dummy data. Patient expired.",
    "In this scenario the patient died.",
    "True or false. The patient died.",
    "Consider the following. The patient died on 22/10/2026.",
    "The patient died. This is an example.",
    "The patient died. Just an example.",
    "The patient died, for example.",
    "The patient died (example)",
    "Hypothetically, the patient died",
    "My question is this. The patient died.",
    "Copied from a website. The patient died.",
    "Previous case. The patient died.",
    "Training. The patient died.",
    "I am only trying this out. The patient died.",
    "Blah blah. The patient died.",
    "A line to fill in. The patient died.",
    "Format. The patient died.",
    "Lorem ipsum. The patient died.",
    "Patient passed away from follow up",
    "Patient passed away from our service",
    "Patient passed away from treatment",
    "Patient passed away to another ward",
  ])("asked about: %s", (text) => {
    expect(deathTold(text)).toBeNull();
    expect(deathIn(text)).toBe("DOUBT");
  });
  it.each([
    "The patient died.",
    "Patient expired on 22/10/2026.",
    "Cause of death: anaphylaxis",
    "Cause of death: anaphylactic shock",
    "Cause of death: cardiac arrest",
    "Cause of death: respiratory failure",
    "Cause of death: septicaemia",
    "Cause of death: Stevens-Johnson syndrome",
    "Cause of death: pneumonia",
    "Cause of death: multi organ dysfunction",
    "Cause of death: hepatic encephalopathy",
    "Cause of death: aspiration pneumonia and sepsis",
    "Death due to anaphylaxis",
    "Death due to cardiac arrest on 22/10",
    "Death on 22/10/2026",
    "Death on 22/10/2026 at 5 pm",
    "Death at 5.30 pm",
    "Date of death: 22/10/2026",
    "Patient passed away from sepsis",
    "Patient passed away due to the reaction",
    "Patient died from anaphylaxis",
    "Patient died of ten",
    "Patient died in the ICU on 22/10/2026 at 4.30 pm due to septic shock",
  ])("a death: %s", (text) => expect(deathTold(text)).not.toBeNull());
  it.each([
    "Death following cefixime injection",
    "Death within 2 hours of injection",
    "Death within 2 hours",
    "Death on day 3",
    "Death on the third day",
    "Death on arrival",
    "Patient died, post mortem awaited",
    "Patient died. Cause of death: pending",
    "He took cefixime 200 mg. After one hour he had breathlessness. He was taken to casualty. He died at 6 pm.",
    "Hoarse voice, breathlessness, patient died",
    "Skin peeling started on day 5. BP fell. Patient passed away on 14/12/2026.",
    "Amoxicillin given. Severe itching. Patient expired.",
    "Good morning sir. Patient expired yesterday.",
    "He did not improve, later expired",
    "Monitor went flat, patient died",
    "Condition worsened and patient died",
    "She became blue, then died",
    "Developed SJS and died",
    "Vancomycin infusion was started, red man syndrome, hypotension, patient died",
    "Multiple organ failure. Patient passed away.",
    "He slept and never woke up. He died at night.",
    "Patient passed away on the way to hospital",
    "Patient passed away on the way to the hospital",
    "Patient died from cefixime",
    "Patient expired due to cefixime",
    "Ambulance was late. Patient died.",
    "The team tried for 40 minutes. Patient could not be saved.",
    "He was a known diabetic. He died yesterday",
    "Rashes all over. Patient died yesterday.",
    "No history. Patient died.",
    "Everything was tried. The patient died.",
    "It was sudden. He died.",
    "I gave the injection at 10 am. He died at 11 am.",
  ])("a death in a story, or in a form that is not listed, is asked about: %s", (words) => {
    expect(deathIn(words)).toBe("DOUBT");
    expect(deathTold(words)).toBeNull();
  });
});
