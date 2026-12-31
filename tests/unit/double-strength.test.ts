import { describe, expect, it } from "vitest";
import { productDifference, strengthDifference } from "@/lib/domain/medicines";

// A name shown with its contents says its strength twice: "Zorvix 20 (Amlodipine Tablets IP 20 mg)". The two were added
// up, as the parts of a combination are, so that "Zorvix 40" passed for the same product. The names are invented.

const STRENGTHS = [0.5, 1, 2, 2.5, 5, 10, 20, 40, 80, 100, 125, 150, 200, 250, 400, 500, 800, 1000];
const both = (a: string, b: string, differ: boolean) => {
  expect(strengthDifference(a, b), `${a} / ${b}`).toBe(differ);
  expect(strengthDifference(b, a), `${b} / ${a}`).toBe(differ);
  expect(productDifference(a, b), `${a} / ${b}`).toBe(differ ? "strength" : null);
};

describe("a name with its contents in brackets", () => {
  it.each(STRENGTHS)("tells %s mg from every other strength", (n) => {
    const shown = [
      `Zorvix ${n} (Amlodipine Tablets IP ${n} mg)`,
      `Zorvix ${n} mg (Amlodipine ${n} mg)`,
      `Zorvix ${n} (Amlodipine Besylate (as pellets) ${n} mg) tablet`,
      `Zorvix ${n} Amlodipine ${n} mg`,
      `Zorvix (Amlodipine ${n} mg)`,
    ];
    for (const m of STRENGTHS)
      for (const other of [`Zorvix ${m}`, `Zorvix ${m} mg`, `zorvix ${m} mg tablet`, `Amlodipine ${m} mg`])
        for (const name of shown) both(name, other, m !== n);
  });

  it.each([25, 50, 75, 88, 100, 125])("tells %s mcg from every other strength", (n) => {
    for (const m of [12.5, 25, 50, 75, 88, 100, 125, 150, 176, 200, 250])
      for (const other of [`Velnorm ${m}`, `Velnorm ${m} mcg`])
        both(`Velnorm ${n} (Thyroxine Sodium Tablets IP ${n} mcg)`, other, m !== n);
  });

  it.each([
    ["Zorclav 625 (Amoxicillin 500 mg + Clavulanic Acid 125 mg)", "Zorclav 625", false],
    ["Zorclav (Amoxicillin 500 mg + Clavulanic Acid 125 mg)", "Zorclav 625", false],
    ["Zorclav 500/125 mg", "Zorclav 625", false],
    ["Amoxicillin (as trihydrate) 500 mg + Clavulanic Acid (as potassium) 125 mg", "Zorclav 625", false],
    ["Velpair 100 (Losartan 50 mg + Atenolol 50 mg)", "Velpair 100", false],
    ["Velpair (Losartan 50 mg + Atenolol 50 mg)", "Velpair 100", false],
    ["Losartan 50 mg + Atenolol 50 mg", "Velpair 100", false],
    ["Velpair 100 (Losartan 50 mg + Atenolol 50 mg)", "Velpair 200", true],
    ["Zorclav 625 (Amoxicillin 500 mg + Clavulanic Acid 125 mg)", "Zorclav 1000", true],
    ["Zorclav 625 (Amoxicillin 500 mg + Clavulanic Acid 125 mg)", "Zorclav 1250", true],
    ["Zorclav 625 (Amoxicillin 500 mg + Clavulanic Acid 125 mg)", "Zorclav 375", true],
    ["Quelmar EZ 10 (Rosuvastatin 10 mg + Ezetimibe 10 mg)", "Quelmar EZ 10", false],
    ["Quelmar EZ 10 (Rosuvastatin 10 mg + Ezetimibe 10 mg)", "Quelmar EZ 20", true],
    ["Quelmar EZ 20 (Rosuvastatin 20 mg + Ezetimibe 10 mg)", "Quelmar EZ 10", true],
    ["Velcrate 300 (Sodium Valproate 200 mg + Valproic Acid 87 mg)", "Velcrate 300", false],
    ["Velcrate 300 (Sodium Valproate 200 mg + Valproic Acid 87 mg)", "Velcrate 500", true],
  ])("counts the parts of a combination once: %s / %s", (a, b, differ) => both(a, b, differ));
});

describe("the two numbers of a combination the other way round", () => {
  it.each([
    ["Zorvix 5/40", "Zorvix 40/5", true],
    ["Zorvix 5/10 tablet", "Zorvix 10/5", true],
    ["Zorvix 5 mg/40 mg", "Zorvix 40/5 mg", true],
    ["Zorvix 5/40", "Zorvix 40/5 (Telmisartan 40 mg + Amlodipine 5 mg)", true],
    ["Zorvix 40/5", "Zorvix 40/5 (Telmisartan 40 mg + Amlodipine 5 mg)", false],
    ["Zorvix 40/5", "Zorvix 40 mg/5 mg tablet", false],
    ["Zorvix 5/40 (Amlodipine 5 mg + Telmisartan 40 mg)", "Zorvix 40/5 (Telmisartan 40 mg + Amlodipine 5 mg)", false],
    ["Telmisartan 40 mg + Amlodipine 5 mg", "Zorvix 5/40", false],
    ["Zorvix 5/40 (Telmisartan 5 mg + Amlodipine 40 mg)", "Zorvix 40/5 (Telmisartan 40 mg + Amlodipine 5 mg)", true],
    ["Zorvix 40/40", "Zorvix 40/40 tablet", false],
    ["Zorvix syrup 250 mg/5 ml", "Zorvix syrup 250 mg/5 ml", false],
    ["Human Mixtard 30/70", "Human Mixtard 70/30", false],
  ])("may be another product, unless both say what each number is of: %s / %s", (a, b, differ) => {
    expect(strengthDifference(a, b)).toBe(differ);
    expect(strengthDifference(b, a)).toBe(differ);
  });
});
