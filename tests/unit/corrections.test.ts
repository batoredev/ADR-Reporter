import { describe, expect, it } from "vitest";
import { correctedName } from "@/lib/domain/corrections";

// "It was Cefixime 200 mg tablet, not 400": the strength in the name is put right. Before, the name kept 400 mg and
// the dose became 200 mg, so the report held a medicine that nobody took.
const FIRST = "Cefixime 400 mg tablet";
describe("the strength of a medicine, corrected by the reporter", () => {
  it.each([
    [FIRST, "It was Cefixime 200 mg tablet, not 400", "Cefixime 200 mg tablet"],
    [FIRST, "Cefixime 200 mg, not 400 mg", "Cefixime 200 mg tablet"],
    [FIRST, "Cefixime 200mg not Cefixime 400mg", "Cefixime 200 mg tablet"],
    [FIRST, "Actually it was cefixime 200 not 400", "Cefixime 200 mg tablet"],
    [FIRST, "The strength is 200 mg not 400 mg", "Cefixime 200 mg tablet"],
    [FIRST, "It was not 400 mg, it was 200 mg", "Cefixime 200 mg tablet"],
    [FIRST, "not Cefixime 400 mg but Cefixime 200 mg", "Cefixime 200 mg tablet"],
    [FIRST, "He took Cefixime 200 mg tablet, not 400", "Cefixime 200 mg tablet"],
    [FIRST, "Sorry. It was 200 mg, not 400 mg", "Cefixime 200 mg tablet"],
    [FIRST, "No, the strength is 200, not 400", "Cefixime 200 mg tablet"],
    [FIRST, "Sorry, the medicine was Cefixime 200 mg tablet", "Cefixime 200 mg tablet"],
    [FIRST, "That is wrong. It was Cefixime 200 mg tablet.", "Cefixime 200 mg tablet"],
    [FIRST, "Correction: Tab. Cefixime 200 mg", "Cefixime 200 mg tablet"],
    [FIRST, "The rash is better. It was Cefixime 200 mg, not 400 mg.", "Cefixime 200 mg tablet"],
    ["Dolo 650", "It was Dolo 500, not 650", "Dolo 500"],
    ["Taxim-O 400 (Cefixime 400 mg)", "It was Taxim-O 200, not 400", "Taxim-O 200 (Cefixime 200 mg)"],
    ["Telmisartan 40 mg + Amlodipine 5 mg", "telmisartan was 80 mg not 40 mg", "Telmisartan 80 mg + Amlodipine 5 mg"],
    ["Augmentin 625 Duo (Amoxycillin 500 mg + Clavulanic Acid 125 mg)", "Augmentin 375, not 625", "Augmentin 375 Duo"],
    ["Cefixime 100 mg/5 ml syrup", "It was Cefixime 50 mg, not 100 mg", "Cefixime 50 mg/5 ml syrup"],
    ["Ceftriaxone 500 mg injection", "It was 1 g, not 500 mg", "Ceftriaxone 1 g injection"],
    ["Vitamin B12 500 mcg", "It was 1500 mcg not 500 mcg", "Vitamin B12 1500 mcg"],
  ])("%s: %s", (name, words, corrected) => expect(correctedName(words, name, true)?.name).toBe(corrected));

  it.each([
    // Another medicine, or none.
    [FIRST, "He also took Cefixime 200 mg tablet, not only 400"],
    [FIRST, "He did not take Cefixime 200 mg"],
    [FIRST, "He was not given Cefixime 200 mg tablet"],
    [FIRST, "Cefixime 200 mg, not serious"],
    [FIRST, "T. Cefixime 200 mg BD"],
    // The dose, not the tablet.
    [FIRST, "The dose was 200 mg, not 400 mg"],
    [FIRST, "Cefixime dose was 200 mg not 400"],
    [FIRST, "He took 200 mg instead of 400 mg"],
    [FIRST, "She was given 200 mg, not 400 mg"],
    [FIRST, "It was 200 mg twice daily, not 400 mg"],
    [FIRST, "He was taking 200 mg not 400 mg of cefixime"],
    // What happened to the patient, not what the report says.
    [FIRST, "He should have been given 200 mg, not 400 mg"],
    [FIRST, "It should be Cefixime 200 mg, not 400 mg"],
    [FIRST, "After the rash he was given 200 mg instead of 400 mg"],
    [FIRST, "He took Cefixime 200 mg tablets instead of 400 mg"],
    [FIRST, "The doctor prescribed Cefixime 200 mg, not 400 mg"],
    [FIRST, "The pharmacy gave Cefixime 200 mg, not 400 mg"],
    [FIRST, "It was changed to Cefixime 200 mg, not 400 mg"],
    [FIRST, "He was switched to Cefixime 200 mg, not 400 mg"],
    [FIRST, "It was restarted as Cefixime 200 mg, not 400"],
    [FIRST, "Now it is Cefixime 200 mg, not 400 mg"],
    [FIRST, "Next time Cefixime 200 mg, not 400 mg"],
    [FIRST, "Last year it was Cefixime 200 mg, not 400 mg"],
    [FIRST, "I am not sure it was Cefixime 200 mg, not 400 mg"],
    [FIRST, "Maybe it was Cefixime 200 mg, not 400 mg"],
    [FIRST, "Was it Cefixime 200 mg, not 400 mg?"],
    [FIRST, "Actually the doctor changed Cefixime 200 mg"],
    [FIRST, "The prescription is wrong. It was Cefixime 200 mg"],
    [FIRST, "The sugar was 200 mg, not 400 mg"],
    [FIRST, "The sugar was high. It was 200 mg, not 400 mg."],
    [FIRST, "The batch is 200, not 400"],
    // Nothing to do with a strength.
    [FIRST, "Her age is 34, not 43"],
    ["Metoprolol 60 mg", "The weight was 50 kg not 60 kg"],
    ["Metoprolol 60 mg", "She is 50, not 60"],
    [FIRST, "Sorry for the delay, he took Cefixime 200 mg"],
    [FIRST, "It was Cefixime 200 mg, not 100"],
    [FIRST, "It was Cefixime 400 mg, not 200"],
    [FIRST, "Sorry, it was Cefixime 400 mg"],
    [FIRST, "Sorry, he took Azithromycin 500 mg"],
    [FIRST, "Azithromycin 500 mg, not 400 mg"],
    ["Cefixime", "It was 200 mg, not 400 mg"],
    // Which of the two amounts was wrong is not said.
    ["Augmentin 625 (Amoxycillin 500 mg + Clavulanic Acid 125 mg)", "Augmentin was 250 mg, not 500 mg"],
  ])("%s is not renamed by: %s", (name, words) => expect(correctedName(words, name, true)).toBeNull());

  it("needs the name when the report has other medicines", () => {
    expect(correctedName("It was 200 mg, not 400 mg", FIRST, false)).toBeNull();
    expect(correctedName("Cefixime was 200 mg, not 400 mg", FIRST, false)?.name).toBe("Cefixime 200 mg tablet");
  });
  it("says which words it was read from", () => {
    expect(correctedName("Rash is better. It was Cefixime 200 mg, not 400.", FIRST, true)?.quote).toBe(
      "It was Cefixime 200 mg, not 400.",
    );
  });
});
