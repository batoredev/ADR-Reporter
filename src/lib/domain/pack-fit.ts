import { packDifference, productDifference, strengthDifference, strengthOf } from "./medicines";

/** Doctors write "Tab." for a capsule too, so that alone does not tell two products (the report still says so). */
export const capsuleAsTablet = (name: string) => name.replace(/\b(?:cap|caps|capsules?)\b/gi, "tablet");
/** "Tablet" or "capsule" written out; the short "Tab." is used for both. */
const saidForm = (text: string) => text.match(/\b(tablet|capsule)s?\b/i)?.[1].toLowerCase();

/** "Each 5 ml contains Paracetamol 120 mg" is 120 mg/5 ml: the amount it is in, written where a name has it. */
const withBasis = (text: string) => {
  const each = text.match(/\beach\s+(\d+(?:\.\d+)?\s*ml)\b.*?\bcontains?\b\s*:?/i);
  return each ? `${text.slice(0, each.index)}${text.slice(each.index! + each[0].length)} per ${each[1]}`.trim() : text;
};
/**
 * Two strengths of one medicine. Another form ("250 mg/5 ml" syrup, "250 mg" tablet, "1%" gel) has its own note, so
 * there only the amounts themselves count.
 */
export const differInStrength = (a: string, b: string) => {
  const [x, y] = [withBasis(a), withBasis(b)];
  if (productDifference(x, y) !== "form") return strengthDifference(x, y);
  const plain = (text: string) => text.replace(/\s*(?:\/|\bper\b)\s*[\d.]*\s*ml\b/gi, "");
  return /%/.test(x) === /%/.test(y) && strengthDifference(plain(x), plain(y));
};

const INJECTED = /\b(?:inj|injections?|infusions?|insulin|vials?|amp(?:oule)?s?|iv|i\.v|im|i\.m|sc|s\.c)\b/i;
/** How many were taken or given at a time, which is no strength: "2 puffs". */
const TAKEN_AT_A_TIME = /\b\d{1,2}\s*(?:puffs?|sprays?|drops?|sachets?|vials?|amp(?:oule)?s?)\b/gi;
const LIQUID_TAKEN = /\b(?:syr|syp|syrup|suspension|solution|elixir|liquid|drops?)\b/i;
/** A volume that stands alone: the "5 ml" taken of a syrup, or the "3 ml" in a vial of 25 mg/ml. */
const VOLUME = /(?<!(?:\/|\bper|\bin|\beach)\s*)(?<![\d.])(\d+(?:\.\d+)?)\s*ml\b/i;
const TO_MG: Record<string, number> = { mcg: 0.001, ug: 0.001, µg: 0.001, mg: 1, g: 1000, gm: 1000, gms: 1000 };
/** "40 mg/ml", "60 mg/0.6 ml" or "1 g", with the volume it is in. */
const amountsIn = (text: string) =>
  [
    ...text.matchAll(
      /(?<![\d.])(\d[\d,]*(?:\.\d+)?)\s*(mcg|ug|µg|mg|gms?|g|iu|units?|u)\b(?:\s*(?:\/|\bper\b|\bin\b)\s*(\d+(?:\.\d+)?)?\s*(ml)\b)?/gi,
    ),
  ].map(([, number, unit, volume, ml]) => {
    const mass = TO_MG[unit.toLowerCase()];
    return {
      amount: Number(number.replace(/,/g, "")) * (mass ?? 1),
      unit: mass ? "mass" : "units",
      per: ml ? Number(volume ?? 1) : undefined,
    };
  });
const volumeIn = (text: string) => {
  const [, volume] = text.match(VOLUME) ?? [];
  return volume ? Number(volume) : undefined;
};
/**
 * "Inj. Gentamicin 80 mg" and a vial of 40 mg/ml: for an injection the prescription gives the dose, and the label what
 * is in a millilitre or in the vial. The dose is given from that vial when it is a part of it or some whole ones.
 * "Enoxaparin 60 mg" is not given from syringes of 40 mg.
 */
export function givenFrom(prescribed: string, label: string): boolean {
  if (!INJECTED.test(`${prescribed} ${label}`)) return false;
  const doses = amountsIn(prescribed);
  const [shown, ...others] = amountsIn(label);
  if (!shown || others.length) return false;
  // "Clexane 0.6" is the volume.
  const volume = shown.per !== undefined && shown.per !== 1 ? shown.per : volumeIn(label);
  if (!doses.length)
    return (
      volume !== undefined && [...prescribed.matchAll(/(?<![\d.])\d+(?:\.\d+)?/g)].every((n) => Number(n[0]) === volume)
    );
  const [dose] = doses;
  if (doses.length > 1 || dose.per !== undefined || dose.unit !== shown.unit) return false;
  if (shown.per !== undefined && volume === undefined) return true;
  const whole = shown.per === undefined ? shown.amount : (shown.amount / shown.per) * volume!;
  const vials = dose.amount / whole;
  return vials <= 1 || Math.abs(vials - Math.round(vials)) < 1e-6;
}

/** The words of a name without its numbers, units and "tablet" or "capsule". */
const bareName = (name: string) =>
  [
    ...new Set(
      name
        .toLowerCase()
        .replace(/\d[\d,.]*\s*(?:mcg|ug|µg|mg|gms?|g|iu|units?|ml|%)?(?![a-z])/g, " ")
        .match(/[a-z]+/g) ?? [],
    ),
  ]
    .filter((w) => !/^(?:mcg|ug|mg|gms?|g|iu|units?|ml|tab|tabs|tablets?|cap|caps|capsules?|strip|ip|bp|usp)$/.test(w))
    .sort()
    .join(" ");
/**
 * Two packs of one product whose names are written a little differently: "Telma 80" and "Telma 80 mg tablets". Two
 * brands, or names of which only one tells the strength, stay two.
 */
export function oneProduct(a: { name: string; label?: string }, b: { name: string; label?: string }): boolean {
  return (
    Boolean(bareName(a.name)) &&
    bareName(a.name) === bareName(b.name) &&
    /\d/.test(a.name) === /\d/.test(b.name) &&
    !packApart(a.name, b.name, b.label) &&
    !packApart(b.name, a.name, a.label) &&
    !(a.label && b.label && packApart(a.label, b.label))
  );
}

/** Whether one text gives a dose and the other the concentration it is given from: they name no two strengths. */
export const doseAndConcentration = (a: string, b: string) =>
  [
    [a, b],
    [b, a],
  ].some(([dose, label]) => amountsIn(label).some((m) => m.per !== undefined) && givenFrom(dose, label));

/**
 * How a pack differs from the prescribed medicine in form, type, salt or strength, by its name and what its label says
 * is in it. A tablet that dissolves in water is the same tablet: doctors seldom write "DT".
 */
export function packApart(
  prescribed: string,
  name: string,
  composition = "",
): "form" | "kind" | "salt" | "strength" | null {
  const plain = (text: string) => text.replace(/(?<![a-z])(?:dt|dispersible)(?![a-z])/gi, " ").replace(/\(\s*\)/g, " ");
  const [asked, named, contained] = [prescribed, name, composition].map(plain);
  const reason = packDifference(capsuleAsTablet(asked), {
    name: capsuleAsTablet(named),
    composition: capsuleAsTablet(contained),
  });
  if (reason) return reason;
  const [wanted, shown] = [saidForm(asked), saidForm(named) ?? saidForm(contained)];
  if (wanted && shown && wanted !== shown) return "form";
  // The number on the front tells the strength, also of a brand the app does not know: "Zorvix 10".
  const numbered = strengthOf(named) || /(?<![\w.])\d/.test(named);
  const printed = numbered || !contained ? named : contained;
  const label = `${asked} ${named} ${contained}`;
  const counted = asked.replace(TAKEN_AT_A_TIME, " ");
  const wantedAmount = LIQUID_TAKEN.test(label) && !INJECTED.test(label) ? counted.replace(VOLUME, " ") : counted;
  if (!differInStrength(wantedAmount, printed)) return null;
  return [named, contained].some((shownOn) => givenFrom(wantedAmount, shownOn)) ? null : "strength";
}
