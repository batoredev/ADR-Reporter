// Medicine names as reporters and documents write them: "Cap. Amoxycillin 500mg",
// "amoxicillin", "AMOXICILLIN 500 MG CAPSULE". These rules decide when two
// entries are the same medicine (so a report never lists it twice) and which
// route a dosage form implies (a nasal spray is used nasally). They are fixed
// rules, not AI; anything they cannot decide is left for the reporter.

import { ABBREVIATIONS, BRAND_NAMES, GENERIC_NAMES, PHRASES } from "./drug-names";
import { SIMILAR_BRANDS } from "./similar-brands";

/** Other spellings and names of one medicine. */
const SYNONYMS: Record<string, string> = {
  amoxycillin: "amoxicillin",
  acetaminophen: "paracetamol",
  cephalexin: "cefalexin",
  frusemide: "furosemide",
  albuterol: "salbutamol",
  epinephrine: "adrenaline",
  norepinephrine: "noradrenaline",
  lignocaine: "lidocaine",
  glyburide: "glibenclamide",
  rifampin: "rifampicin",
  clavulanic: "clavulanate",
  clavulanicacid: "clavulanate",
  "co-amoxiclav": "amoxicillin+clavulanate",
  coamoxiclav: "amoxicillin+clavulanate",
  cotrimoxazole: "sulfamethoxazole+trimethoprim",
  "co-trimoxazole": "sulfamethoxazole+trimethoprim",
  acetylsalicylic: "aspirin",
  valproic: "valproate",
  divalproex: "valproate",
  dicycloverine: "dicyclomine",
  chlorphenamine: "chlorpheniramine",
  levothyroxin: "levothyroxine",
  thyroxine: "levothyroxine",
  ondansetrone: "ondansetron",
  analgin: "metamizole",
  dipyrone: "metamizole",
  meperidine: "pethidine",
  aciclovir: "acyclovir",
  mesalazine: "mesalamine",
  ciclosporin: "cyclosporine",
  phenobarbitone: "phenobarbital",
  thiopentone: "thiopental",
  suxamethonium: "succinylcholine",
  benzhexol: "trihexyphenidyl",
  isoproterenol: "isoprenaline",
  nicotinamide: "niacinamide",
  norethindrone: "norethisterone",
  clomifene: "clomiphene",
  hydroxycarbamide: "hydroxyurea",
  colistimethate: "colistin",
  mecobalamin: "methylcobalamin",
  glycopyrronium: "glycopyrrolate",
  zoledronate: "zoledronic",
  ibandronate: "ibandronic",
  sulphasalazine: "sulfasalazine",
  sulphadiazine: "sulfadiazine",
  sulphadoxine: "sulfadoxine",
  sulphacetamide: "sulfacetamide",
  trioxasalen: "trioxsalen",
  ormeloxifene: "centchroman",
  "glyceryl-trinitrate": "nitroglycerin",
  // Misspellings as common as the right name, further off than one slip.
  clopidrogel: "clopidogrel",
  atorvastin: "atorvastatin",
  rosuvastin: "rosuvastatin",
};

/** Every known way of writing a medicine, mapped to its ingredient key. */
const KNOWN = new Map<string, string>();
for (const name of GENERIC_NAMES) KNOWN.set(name, name);
for (const [name, key] of [SYNONYMS, PHRASES, BRAND_NAMES].flatMap((list) => Object.entries(list)))
  KNOWN.set(name, key);
// What a brand contains is a name of its own: "serratiopeptidase", "povidone iodine".
for (const part of [...KNOWN.values()].flatMap((key) => key.split("+"))) {
  const name = part.replace(/ /g, "-");
  if (!KNOWN.has(name)) KNOWN.set(name, part);
}
const BRANDS = new Set(Object.keys(BRAND_NAMES));
const GENERICS = new Set([...KNOWN.keys()].filter((name) => !BRANDS.has(name)));
const SHORT_FORMS = new Map(Object.entries(ABBREVIATIONS));
/** The ingredient key of a name written exactly as it is listed. */
const listedName = (name: string) => KNOWN.get(name) ?? SHORT_FORMS.get(name);
/** Ingredients of listed medicines, and brands known to be something else: two different ones are never merged. */
const LISTED = new Set([...[...KNOWN.values()].flatMap((key) => key.split("+")), ...SIMILAR_BRANDS]);
/** Combinations sold as one medicine: "paracetamol+tramadol". */
const COMBINATIONS = new Set([...KNOWN.values()].filter((key) => key.includes("+")));
/** Minerals, vitamins, insulin and nitrates: the word beside them says which medicine it is ("potassium chloride"). */
const BASES = new Set(
  "vitamin iron ferrous ferric calcium zinc magnesium aluminium potassium sodium insulin isosorbide".split(" "),
);
/** Beside another ingredient these are only its salt or kind: "diclofenac sodium", "insulin glargine". */
const SALT_BASES = new Set("calcium zinc magnesium potassium sodium insulin".split(" "));

/** Dosage forms, release types, routes and packaging words that do not identify the medicine. */
const NOISE = new Set(
  (
    "tab tabs tablet tablets caplet caplets cap caps capsule capsules softgel softgels syp syr syrup susp suspension inj injection injections amp ampoule " +
    "vial vials spray sprays nasal drop drops eye eyes ear ears oint ointment cream gel lotion inhaler inhalers rotacap " +
    "rotacaps respule respules neb nebuliser nebulizer nebulisation patch patches suppository suppositories supp pessary " +
    "pessaries sachet sachets granules powder solution soln oral iv im sc sr er xr cr mr dr od bd tds tid qid sos prn hs " +
    "stat ds forte plus duo kid kids paed paediatric pediatric adult dispersible chewable effervescent topical " +
    "mouthwash gargle lozenge lozenges strip strips infusion bottle tube pack sterile ip bp usp ep nf " +
    "solution oral suspension dry syrup paediatric drops po human expectorant"
  ).split(" "),
);

/**
 * What a tablet or capsule is covered with or shaped like. The box says "film coated tablets", the strip in it only
 * "tablets". "Enteric coated" stays a difference: such a tablet gives the medicine off elsewhere.
 */
const COVERS =
  /(?<![a-z])(?:(?:film|sugar)[\s-]*coated|f\.?\s?c\.?(?=\s*tab)|(?<!(?:enteric|gastro|delayed)[\s-]*)coated|un-?coated|(?:hard|soft)[\s-]+gelatine?|scored|bi-?layer(?:ed)?)(?![a-z])/g;

/** Salt names dropped when another word remains: "amlodipine besylate" is amlodipine. */
const SALTS = new Set(
  (
    "hydrochloride hcl sodium potassium sulphate sulfate maleate citrate trihydrate monohydrate dihydrate besylate besilate " +
    "succinate tartrate phosphate acetate bromide mesylate fumarate hyclate disodium dipropionate propionate valerate acid " +
    "furoate xinafoate anhydrous hemihydrate hydrobromide decanoate proxetil axetil medoxomil disoproxil"
  ).split(" "),
);

/**
 * Micrograms in one spelling. Keyboards have two signs for micro, U+00B5 and the Greek letter U+03BC, and labels also say
 * "ug"; a lost sign would turn "100 µg" into 100 g.
 */
export const plainMicrograms = (text: string) =>
  text.replace(/(?<![a-z])(?:[\u00b5\u03bc]g|ug|mcgs|micrograms?)(?![a-z])/gi, "mcg");

/**
 * Amounts in one spelling, to compare them: micrograms as "mcg", ".5 mg" as "0.5 mg" (else it is read as 5 mg),
 * "10,00,000" as "1000000". A comma after a nought, or before one or two digits and a unit, is a decimal point: "0,125
 * mg" is not 125 mg, nor "2,5 mg" 5 mg. Three digits after any other comma are thousands, as they are written in India.
 */
export const plainAmounts = (text: string) =>
  plainMicrograms(text)
    .replace(/(?<![\w.])\.(\d)/g, "0.$1")
    .replace(/(?<![\d.,])0+,(\d+)(?![\d,])/g, "0.$1")
    .replace(/(?<![\d.,])(\d{1,3}),(\d{1,2})(?=\s*(?:(?:mg|mcg|gm?|ml|iu|units?|meq)(?![a-z])|%|$))/gi, "$1.$2")
    .replace(/(?<![\d.,])[1-9]\d{0,2}(?:,\d{2,3})*,\d{3}(?![\d,])/g, (number) => number.replaceAll(",", ""));

/** "S.R.", "X. R", "D.S.R." are SR, XR and DSR. "M.R.P." is the price, "P.R." the rectum, "S.R.Mehta" a person. */
const plainKinds = (text: string) =>
  text.replace(/(?<![a-z.])(?:d\.\s?s\.\s?r|[sxecm]\.\s?r|d\.\s?[st])\b\.?(?!\.?[a-z])/gi, (kind) =>
    kind.replace(/[.\s]/g, ""),
  );

/**
 * The words of a name. A hyphen or digit only separates the strength or variant: "Pan-40", "Dolo650", "Telma AM40",
 * "Telma H40" (but "vitamin B12"). "C Flox" and "G Flox" are names of their own.
 */
const words = (text: string) =>
  plainMicrograms(plainKinds(text))
    .toLowerCase()
    .replace(/(\d)([a-z%µ])/g, "$1 $2")
    .replace(/([a-z]{2,})(\d)/g, "$1 $2")
    .replace(/\b([ac-pr-z])(\d{2,})/g, "$1 $2")
    .replace(/[^a-z0-9+%µ\s.]|\.(?!\d)/g, " ")
    .replace(/\bvit\b/g, "vitamin")
    .replace(/\b([a-z])\s+flox\b/g, "$1flox")
    .split(/\s+/)
    .filter(Boolean);

const VOWELS = new Set("aeiouy");
/** Letters that handwriting, typing and reading often swap. */
const CONFUSED = new Set(["c|s", "c|k", "k|q", "s|z", "i|l", "m|n", "u|v", "i|j", "g|j", "f|v"]);
/** Letters that sound alike: "Ibubrofen", "Ceftriazone". */
const SOUND_ALIKE = new Set(["b|p", "d|t", "g|k", "v|w", "x|z"]);
/** Any other letter in place of the right one is more than a slip: Pridocaine and Jovastatin are brands of their own. */
const swapCost = (x: string, y: string) => {
  if (x === y) return 0;
  if (VOWELS.has(x) && VOWELS.has(y)) return 0.4;
  const pair = x < y ? `${x}|${y}` : `${y}|${x}`;
  return CONFUSED.has(pair) ? 0.5 : SOUND_ALIKE.has(pair) ? 0.9 : 1.2;
};
/** Cost of a letter written or left out: a vowel or a doubled letter is a slip, other letters are not. */
const gapCost = (word: string, i: number) => {
  const ch = word[i];
  if (ch === word[i - 1] || ch === word[i + 1]) return 0.3;
  if (ch === "h" && /[cpt]/.test(word[i - 1] ?? "")) return 0.4;
  if (ch === "e" && i === word.length - 1) return 0.3;
  return VOWELS.has(ch) ? 0.5 : 1;
};

/**
 * How far apart two spellings are, counting the slips reporters and readings
 * make as small (e↔a, e↔o, a doubled letter, a dropped final e, c↔s), so
 * "Crosin" is close to "Crocin" and "Cefixim" to "Cefixime". Past the limit it
 * stops counting and answers Infinity.
 */
export function slipDistance(a: string, b: string, limit = Infinity): number {
  const gapsB = Array.from(b, (_, j) => gapCost(b, j));
  let before: number[] = [];
  let last = [0];
  for (let j = 0; j < b.length; j++) last.push(last[j] + gapsB[j]);
  let lastBest = 0;
  for (let i = 1; i <= a.length; i++) {
    const gapA = gapCost(a, i - 1);
    const row = [last[0] + gapA];
    let best = row[0];
    for (let j = 1; j <= b.length; j++) {
      let cost = Math.min(last[j] + gapA, row[j - 1] + gapsB[j - 1], last[j - 1] + swapCost(a[i - 1], b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cost = Math.min(cost, before[j - 2] + 0.6);
      row.push(cost);
      if (cost < best) best = cost;
    }
    // Two whole rows past the limit: no later cell can come back under it.
    if (best > limit && lastBest > limit) return Infinity;
    [before, last, lastBest] = [last, row, best];
  }
  return Math.round(last[b.length] * 100) / 100;
}

/** The different letters of a word, one bit each. Comparing these first spares the full comparison of most words. */
const lettersOf = (word: string) => {
  let bits = 0;
  for (let i = 0; i < word.length; i++) bits |= 1 << (word.charCodeAt(i) - 97);
  return bits;
};
const VOWEL_BITS = lettersOf([...VOWELS].join(""));
/** How many bits are set. */
function bitsIn(bits: number): number {
  let n = bits - ((bits >>> 1) & 0x55555555);
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
/** The least a slip can cost for letters that only one of the two words has. */
const slipOfLetters = (bits: number) => bitsIn(bits & VOWEL_BITS) * 0.3 + bitsIn(bits & ~VOWEL_BITS) * 0.4;

/** Names a slip may snap to: listed spellings of 4+ letters (short forms such as "pan" match exactly only). */
const SNAP_TARGETS = [...KNOWN.keys()]
  .filter((name) => /^[a-z]{4,}$/.test(name))
  .map((name) => ({ name, letters: lettersOf(name) }));

/** Remembers the answer for words already seen, up to a size that keeps a busy server small. */
function remember<T>(answer: (word: string) => T): (word: string) => T {
  const seen = new Map<string, T>();
  return (word) => {
    if (seen.has(word)) return seen.get(word) as T;
    if (seen.size >= 5000) seen.clear();
    const value = answer(word);
    seen.set(word, value);
    return value;
  };
}

/** The largest slip a name of this length can carry and still be the same medicine. */
const slipLimit = (length: number) => (length >= 8 ? 1.5 : length >= 5 ? 1 : 0.5);

interface Snap {
  /** Ingredient key, "+"-joined for combinations. */
  key: string;
  /** The listed spelling it matched. */
  spelling: string;
  cost: number;
}
/**
 * The largest slip with which a word still is a listed name. Thousands of real brands differ from a listed one by one
 * consonant (Procin is not Crocin), so for brands and short names only a vowel, a doubled letter or two swapped
 * letters count.
 */
const snapLimit = (target: string, length: number) =>
  length >= 8 && !BRANDS.has(target) ? 1 : length >= 5 ? 0.6 : 0.5;
/** How much closer a spelling must be to one medicine than to any other. */
const CLEAR_LEAD = 0.5;
/** The listed names within a limit of a written word, closest first. */
function closeNames(word: string, limit: (name: string) => number): Snap[] {
  const letters = lettersOf(word);
  const close: Snap[] = [];
  for (const { name, letters: its } of SNAP_TARGETS) {
    const most = limit(name);
    if (Math.abs(name.length - word.length) > 3) continue;
    if (slipOfLetters(letters & ~its) > most || slipOfLetters(its & ~letters) > most) continue;
    const cost = slipDistance(word, name, most);
    if (cost <= most) close.push({ key: KNOWN.get(name)!, spelling: name, cost });
  }
  return close.sort((a, b) => a.cost - b.cost);
}
/** Real words one slip away from a listed name; they are never that medicine misspelt. */
const REAL_WORDS = new Set("nice noise nose evil mere iran anise electoral retinal pancreatic flexion".split(" "));
/** A written word as a listed medicine: exact, a short form, or a unique close spelling. */
const snap = remember((word): Snap | null => {
  const exact = listedName(word);
  if (exact) return { key: exact, spelling: word, cost: 0 };
  if (!/^[a-z]{4,}$/.test(word) || REAL_WORDS.has(word) || SIMILAR_BRANDS.has(word)) return null;
  const [best] = closeNames(word, (name) => snapLimit(name, Math.min(word.length, name.length)));
  if (!best) return null;
  // Close to exactly one listed medicine; near two (a look-alike pair) decides nothing.
  const rival = closeNames(word, () => best.cost + CLEAR_LEAD).find((n) => n.key !== best.key);
  return rival && rival.cost - best.cost < CLEAR_LEAD ? null : best;
});

const isAmount = (w: string) => /^(?:\d+(?:\.\d+)?|mg|mcg|µg|g|gm|ml|iu|units?|%)$/.test(w);
/**
 * What can follow a brand and change its contents: "Telma AM", "Ibugesic Plus", "Zerodol MR". Measured on 253,973
 * Indian products: after "plus", "mr" and nearly every word of one to three letters the contents differ in 60 to 100 of
 * 100 brands, after "forte" in half of them.
 */
const VARIANT =
  /^(?:plus|forte|gold|trio|cold|cough|flu|spas|combi|beta|clav|lite|total|active?|ultra|relief|kit|[a-z]{1,3}\d?)$/;
/** Short words that leave the contents as they are: release types and children's packs (the contents differ in fewer than 25 of 100), how it is taken, and print on the pack. */
const SAME_CONTENTS = new Set(
  (
    "sr er xr cr xl la dr ir ds od bd dt odt md ec hs jr kid ped duo new neo aq cd pr es hd ld max " +
    "tds tid qid qds qd sos prn ac pc iv im sc sl id pv po stat tab cap inj syp liq sol pdr mdi dpi na " +
    "mg mcg ml kg iu wt rx x for the and with by to in is if on was has had not but are due per via low one two " +
    "gsk usv jb ltd pvt inc co lab exp mfd mfg mkt lot mrp rs no nos qty ip bp usp"
  ).split(" "),
);
/** Words that are dropped beside an ingredient in a sentence but say that a brand is another product. */
const CHANGES_A_BRAND = new Set(["plus", "forte", "mr"]);
const isVariant = (w: string | undefined): w is string =>
  w !== undefined &&
  VARIANT.test(w) &&
  !isAmount(w) &&
  !SAME_CONTENTS.has(w) &&
  !SALTS.has(w) &&
  (!NOISE.has(w) || CHANGES_A_BRAND.has(w));
/** Variants that are also written after the strength: "Telma 40-H", "Mox 500 CV". */
const AFTER_STRENGTH = /^(?:h|am|cv|lc|sp|ct|at|mt|ln|av)$/;
/** "CV" beside an antibiotic is clavulanate ("Mox CV"); beside a statin it is clopidogrel, so it stays as it is. */
const cvBeside = (ingredients: string[]) => (ingredients.some((i) => /^(?:amoxi|cef)/.test(i)) ? "clavulanate" : "cv");

/** Whether word i says how the medicine is made up, not which it is. "T. Azithro", "C. Amox": so does a single letter before the name. */
const isFormAt = (all: string[], i: number) =>
  (NOISE.has(all[i]) && !CHANGES_A_BRAND.has(all[i])) ||
  Boolean(formWordOf(all[i])) ||
  (i === 0 && /^[tc]$/.test(all[i]) && all.length > 1);

/** The ingredient key of a listed name of several words: "Telma AM", "Pan D", "T-Bact", "vitamin D3". "Gluconorm G2" is Gluconorm G with its strength. */
function phraseKey(parts: string[]): string | undefined {
  const name = parts.join("-");
  const brand = name.replace(/(?<!\d)\d+$/, "");
  return listedName(name) ?? (brand.includes("-") && BRANDS.has(brand) ? KNOWN.get(brand) : undefined);
}

/**
 * The variant that follows a recognised name at i, and where it ends: "Telma CT", "Pregabalin M", "Telma 80-H". One
 * that is not listed still says that this is not the plain medicine.
 */
function variantAt(all: string[], i: number): { word: string; end: number } | null {
  // A unit needs a number before it: the G of "Glyciphage G 1" is glimepiride.
  if (/^gm?$/.test(all[i] ?? "")) return { word: all[i], end: i + 1 };
  let at = i;
  while (at < i + 2 && isAmount(all[at] ?? "")) at++;
  const word = all[at];
  if (!isVariant(word) || listedName(word) || (at > i && !AFTER_STRENGTH.test(word))) return null;
  return { word, end: at + 1 };
}

/** The ingredients one part of a name stands for, read from left to right. */
function ingredientsOf(part: string): string[] {
  const all = words(part);
  const bases: string[] = [];
  const rest: string[] = [];
  const found: string[] = [];
  for (let i = 0; i < all.length;) {
    // The longest listed name that starts here: "Telma AM 40", "Co-trimoxazole", "vitamin D3".
    let size = Math.min(4, all.length - i);
    while (size > 1 && !phraseKey(all.slice(i, i + size))) size--;
    let key = size > 1 ? phraseKey(all.slice(i, i + size)) : undefined;
    if (!key) {
      if (isFormAt(all, i) || isAmount(all[i])) {
        i++;
        continue;
      }
      key = snap(all[i])?.key;
      const base = key ?? all[i];
      // "Potassium chloride" is one medicine; in "diclofenac potassium" the mineral is only the salt.
      if (BASES.has(base) && PARTNERS.has(all[i + 1])) {
        key = `${base} ${all[i + 1].replace("sulph", "sulf")}`;
        size = 2;
      } else if (BASES.has(base) || !key) {
        (BASES.has(base) ? bases : rest).push(base.replace("sulph", "sulf"));
        i++;
        continue;
      }
    }
    i += size;
    const ingredients = key.split("+");
    const variant = variantAt(all, i);
    if (variant) {
      ingredients.push(variant.word === "cv" ? cvBeside(ingredients) : variant.word);
      i = variant.end;
    }
    found.push(...ingredients);
  }
  // Other words beside a recognised name describe the same medicine: "Flutifer (fluticasone)", "Dolo Micro Labs".
  if (found.length) return [...found, ...bases.filter((b) => !SALT_BASES.has(b))];
  if (bases.length) return [[...bases, ...rest].join(" ")];
  // Words without a listed name among them are a name of their own, without its salt. Zorvix Plus is not Zorvix, and
  // what is in "Trimox CV" besides clavulanate is not known.
  const name = rest.filter((w) => !SALTS.has(w) && !SAME_CONTENTS.has(w));
  return rest.length ? [(name.length ? name : rest).join(" ")] : [];
}

/**
 * The ingredient key of a medicine name: brands, short forms and slips resolved
 * to the listed ingredient ("Crosin 500" and "Paracetamol" are both
 * "paracetamol"), salts and forms removed, sorted, "+"-joined.
 */
export function medicineKey(name: string): string {
  const raw = plainKinds(name)
    .toLowerCase()
    // "e/d" (eye drops), "i/v", "s/c" are not two medicines.
    .replace(/\b(?:e\/[do]|i\/[vm]|s\/[cl]|p\/o)\b/g, " ")
    // What a strength is measured in is no ingredient: "0.3% w/v", "100 mcg/puff", "per actuation".
    .replace(/\b[wv]\s*\/\s*[wv]\b/g, " ")
    .replace(COVERS, " ")
    .replace(/(?:\/|\bper\b)\s*(?:metered\s+)?(?:puffs?|actuations?|doses?|sprays?|drops?|h|hrs?|hours?)\b/g, " ")
    .replace(/\s*(?:\+|&|\/|\band\b|\bwith\b)\s*/g, " + ")
    .trim();
  const direct = listedName(raw.replace(/[^a-z-]/g, ""));
  if (direct) return direct;
  const ingredients = raw.split("+").flatMap(ingredientsOf);
  return [...new Set(ingredients)].sort().join("+") || raw.replace(/\s+/g, " ");
}

export type MedicineMatch = "SAME" | "TYPO" | "SIMILAR" | "DIFFERENT";

/** The first word of a name that is not a dosage form. */
export const headOf = (name: string) => {
  const all = words(name);
  return all.find((_, i) => !isFormAt(all, i)) ?? "";
};

/**
 * How two names relate. Readings that are one slip apart are the same
 * medicine; two different listed medicines never are, however close
 * (ampicillin/amoxicillin, prednisone/prednisolone, cefixime/cefuroxime):
 * those are SIMILAR, shown for checking and never merged. So are two products
 * of one brand ("Telma 40" and "Telma AM 40"): one may be the other written short.
 */
export function compareMedicines(a: string, b: string): MedicineMatch {
  if (!a.trim() || !b.trim()) return "DIFFERENT";
  const x = medicineKey(a).split("+"),
    y = medicineKey(b).split("+");
  if (x.join("+") === y.join("+")) return "SAME";
  const match = compareIngredients(x, y);
  const head = headOf(a);
  return match === "DIFFERENT" && head && head === headOf(b) && !BASES.has(head) ? "SIMILAR" : match;
}

function compareIngredients(x: string[], y: string[]): MedicineMatch {
  if (x.length !== y.length) return "DIFFERENT";
  const verdicts = x.map((part) => {
    if (y.includes(part)) return "SAME";
    const [other, cost] = y.map((o) => [o, slipDistance(part, o)] as const).sort((p, q) => p[1] - q[1])[0];
    if (LISTED.has(part) && LISTED.has(other)) return cost <= 2.5 ? "SIMILAR" : "DIFFERENT";
    // "Iron sucrose" and "iron dextran" are two medicines, however alike the words.
    if (BASES.has(part.split(" ")[0]) && BASES.has(other.split(" ")[0])) return "DIFFERENT";
    const limit = slipLimit(Math.min(part.length, other.length));
    // A slip of a listed name was already read as that name; what is left is another medicine.
    if (LISTED.has(part) || LISTED.has(other)) return cost <= limit + 1 ? "SIMILAR" : "DIFFERENT";
    return cost <= limit ? "TYPO" : cost <= limit + 1 ? "SIMILAR" : "DIFFERENT";
  });
  if (verdicts.includes("DIFFERENT")) return "DIFFERENT";
  if (verdicts.includes("SIMILAR")) return "SIMILAR";
  return "TYPO";
}

/** One ingredient read or cut off in two ways; two listed medicines never are, however alike. */
const sameIngredient = (a: string, b: string) => {
  if (a === b) return true;
  if (LISTED.has(a) && LISTED.has(b)) return false;
  const [short, long] = [a, b].sort((x, y) => x.length - y.length);
  return (
    compareIngredients([a], [b]) !== "DIFFERENT" ||
    (short.length >= 4 && (long.startsWith(short) || ` ${long} `.includes(` ${short} `)))
  );
};
/**
 * Whether two labels cannot be of one product: each names an active ingredient that the other does not. A label that
 * has only a part of the other's may be one that was partly in the photo.
 */
export function differentIngredients(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  const [x, y] = [a, b].map((label) => medicineKey(label).split("+"));
  const lacks = (from: string[], other: string[]) => from.some((part) => !other.some((o) => sameIngredient(part, o)));
  return lacks(x, y) && lacks(y, x);
}

/** True when two names are the same medicine: same ingredients, or a reading slip. */
export function sameMedicine(a: string, b: string): boolean {
  const match = compareMedicines(a, b);
  return match === "SAME" || match === "TYPO";
}

/**
 * A medicine name with reading slips corrected to the listed spelling
 * ("Crosin 500" → "Crocin 500", "Cetrizine" → "Cetirizine"), and what was
 * changed. Brand names stay brand names; unlisted names are left as written.
 */
export function correctMedicineSpelling(name: string): {
  name: string;
  changes: { from: string; to: string; cost: number }[];
} {
  const changes: { from: string; to: string; cost: number }[] = [];
  const corrected = name.replace(/[A-Za-z]{4,}/g, (token) => {
    const lower = token.toLowerCase();
    if (NOISE.has(lower) || SALTS.has(lower) || formWordOf(lower)) return token;
    const s = snap(lower);
    if (!s || s.cost === 0 || s.spelling === lower) return token;
    const to =
      token === token.toUpperCase()
        ? s.spelling.toUpperCase()
        : token[0] === token[0].toUpperCase()
          ? s.spelling[0].toUpperCase() + s.spelling.slice(1)
          : s.spelling;
    changes.push({ from: token, to, cost: s.cost });
    return to;
  });
  return { name: corrected, changes };
}

/** The strength written in a name, e.g. "500 mg", or null. */
export function strengthOf(text: string): string | null {
  const m = plainAmounts(text)
    .toLowerCase()
    .match(/(?<!\d)(\d+(?:\.\d+)?)\s*(mg|mcg|µg|g|gm|ml|iu|units?|%)(?:\s*\/\s*(\d*\s*(?:ml|g|dose|puff)))?/);
  return m ? `${m[1]} ${m[2]}${m[3] ? `/${m[3].replace(/\s+/g, "")}` : ""}` : null;
}

/** The dosage form a name or composition states, in plain words, or null when none is written. */
export function dosageForm(text: string): string | null {
  const lower = text.toLowerCase();
  // "20 mg (as enteric coated granules) capsule": what is in the capsule.
  const t = /\b(?:cap|caps|capsules?|tab|tabs|tablets?)\b/.test(lower) ? lower.replace(/\bgranules\b/g, " ") : lower;
  const forms: [string, RegExp][] = [
    ["syrup", /\b(?:syp|syr|syrup|suspension|susp|elixir|oral solution|oral drops)\b/],
    ["nasal spray", /\bnasal\b|\bspray\b/],
    ["eye or ear drops", /\b(?:eye|ear|ophthalmic|otic)\b.*\bdrops?\b|\bdrops?\b/],
    ["inhaler", /\b(?:inhaler|rotacaps?|respules?|mdi|dpi|nebul\w*)\b/],
    ["injection", /\b(?:inj|injection|vial|amp|ampoule|infusion)\b/],
    ["cream or ointment", /\b(?:cream|ointment|oint|gel|lotion)\b/],
    ["suppository", /\bsuppositor(?:y|ies)\b/],
    ["pessary", /\bpessar(?:y|ies)\b|\bvaginal tab(?:let)?s?\b/],
    ["patch", /\bpatch(?:es)?\b/],
    ["enema", /\benemas?\b/],
    ["mouthwash", /\bmouth ?wash\b|\bgargle\b/],
    // The powder in a vial is an injection, and the label does not always say so.
    ["powder", /(?<!\b(?:dry|sterile|lyophili[sz]ed) )\bpowder\b|\b(?:sachets?|granules)\b/],
    ["capsule", /\b(?:cap|caps|capsules?|softgels?)\b/],
    ["tablet", /\b(?:tab|tabs|tablets?|caplets?|dispersible|chewable)\b/],
  ];
  return forms.find(([, pattern]) => pattern.test(t))?.[0] ?? null;
}

/** How the medicine is given off, or a stronger or children's kind: "Metformin XR" and "Crocin DS" are other products. */
const KINDS: [RegExp, string][] = [
  [
    /(?<![a-z])(?:sr|er|xr|xl|cr|mr|pr|la|retard|chrono|(?:sustained|extended|prolonged|controlled|modified)[\s-]+release)(?![a-z])/i,
    "slow",
  ],
  [/(?<![a-z])(?:dsr)(?![a-z])/i, "dsr"],
  [/(?<![a-z])ds(?![a-z])/i, "ds"],
  [/(?<![a-z])forte(?![a-z])/i, "forte"],
  [/(?<![a-z])plus(?![a-z])/i, "plus"],
  [/(?<![a-z])(?:kids?|paed\w*|pediatric|junior)(?![a-z])/i, "child"],
  // Tablets made to be dissolved, melted in the mouth, chewed or fizzed are other products than the plain tablet.
  [/(?<![a-z])(?:dt|dispersible)(?![a-z])/i, "dispersible"],
  [/(?<![a-z])(?:md|odt|orodispersible|mouth[\s-]+dissolving|orally[\s-]+disintegrating)(?![a-z])/i, "mouth"],
  [/(?<![a-z])chewable(?![a-z])/i, "chewable"],
  [/(?<![a-z])effervescent(?![a-z])/i, "effervescent"],
  // Carried in fat, bound to albumin or kept in a depot: the dose is not that of the plain medicine.
  [/(?<![a-z])liposomal(?![a-z])/i, "liposomal"],
  [/(?<![a-z])(?:nab|albumin[\s-]+bound)(?![a-z])/i, "albumin"],
  [/(?<![a-z])depot(?![a-z])/i, "depot"],
];
/** Water in the salt, or the word "acid", does not make another product. */
const NO_SALT = /^(?:acid|\w*hydrate|anhydrous)$/;
const SALT_SPELLING: Record<string, string> = { hcl: "hydrochloride", sulfate: "sulphate", besilate: "besylate" };
const saltsOf = (name: string) =>
  (name.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter((w) => SALTS.has(w) && !NO_SALT.test(w))
    .map((w) => SALT_SPELLING[w] ?? w);
const NUMBER_OF_THEM = /(\d+(?:\.\d+)?)\s*(?:tab\w*|cap\w*|strips?|sachets?)/g;
/**
 * A number before "tablet" is how many there are ("2 tablets", "strip of 15 tablets", "Telma 40, 10 tablets"), or the
 * strength without its unit, as most strips print it ("Dolo 650 tablet"). It is the strength when the name gives no
 * other, and when it is the last amount of a combination ("Janumet 50/500 tablet").
 */
function withoutCounts(text: string): string {
  let told = /\d/.test(text.replace(NUMBER_OF_THEM, " "));
  return text.replace(NUMBER_OF_THEM, (_, number: string, at: number) => {
    const before = text.slice(Math.max(0, at - 12), at);
    if (/\d\s*[/+]\s*$/.test(before)) return ` ${number} `;
    if (told || /^[1-3]$/.test(number) || /\b(?:of|x)\s*$/.test(before)) return " ";
    told = true;
    return ` ${number} `;
  });
}
interface Amount {
  /** The number as it stands: 60 in "60K". */
  written: number;
  /** In milligrams where it is a weight, else in units. */
  amount: number;
  /** As written; null when nothing says what it is a number of: "Thyronorm 50" is 50 mcg, "Dolo 650" 650 mg. */
  unit: string | null;
}
const MASS = new Set(["mg", "mcg", "g", "gm"]);
const nearly = (n: number, m: number) => Math.abs(n - m) <= 1e-6 * Math.max(1, Math.abs(n), Math.abs(m));
/** A number without a unit agrees with the same number in any unit: the front says "Thyronorm 50", the strip "50 mcg". */
const agree = (p: Amount, q: Amount) =>
  nearly(p.amount, q.amount) || ((!p.unit || !q.unit) && nearly(p.written, q.written));
const TIMES: Record<string, number> = { k: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, million: 1e6 };
/** Forms measured in drops, puffs or a layer on the skin: "Ciplox 500" is not the eye drops. */
const NOT_IN_MILLIGRAMS = new Set(["eye or ear drops", "nasal spray", "inhaler", "cream or ointment"]);
/** The amounts in one spelling, without the size of a tube or a spray: "Volini gel 30 g". */
const sizeless = (name: string) => {
  const text = plainAmounts(name).toLowerCase();
  return NOT_IN_MILLIGRAMS.has(dosageForm(text) ?? "")
    ? text.replace(/(?<![\d./]|\bper\s*)\d+(?:\.\d+)?\s*gm?(?![a-z])/g, " ")
    : text;
};
/** Every strength in a name: "Dolo650", "1 g", "500 mg + 62.5 mg", "60K", "12 lakh units". */
function amountsOf(name: string): Amount[] {
  const text = sizeless(name)
    // "15's", "10 x 15", "half a tablet", "1-0-1" and "per 5 ml" are no strength; nor is the number of "B12" or "Q10".
    .replace(/\d+\s*(?:'s\b|x\s*\d+|doses?|pieces|pcs)/g, " ")
    .replace(/\b[13]\s*\/\s*[24]\s*(?=tab|cap)/g, " ")
    .replace(/\d+(?:\s*-\s*\d+){2,}/g, " ")
    .replace(/(?:\/|\bper\b)\s*\d*(?:\.\d+)?\s*(?:ml|g|dose|puff|spray)\b/g, " ")
    .replace(/(?<![a-z])[bdkq]-?\d{1,2}(?![\d.])/g, " ")
    // How much liquid there is: "Duolin 2.5 ml", a bottle of 60 ml.
    .replace(/\d+(?:\.\d+)?\s*ml(?![a-z])/g, " ");
  return [
    ...withoutCounts(text).matchAll(
      /(\d+(?:\.\d+)?)(?:\s*(k|lakhs?|lacs?|million)(?![a-z\d]))?(?:\s*(%|(?:mcg|mg|gm?|iu|units?|meq)(?![a-z])))?/g,
    ),
  ].map(([, number, times, unit]) => {
    const written = Number(number);
    const scale = unit === "mcg" ? 0.001 : unit === "g" || unit === "gm" ? 1000 : 1;
    return { written, amount: written * (times ? TIMES[times] : 1) * scale, unit: unit ?? times ?? null };
  });
}
/** The brands on the app's list that a name has in it; none when it only says what is in the medicine. */
export const brandsOf = (name: string) =>
  (
    correctMedicineSpelling(name)
      .name.toLowerCase()
      .match(/[a-z]+/g) ?? []
  ).filter((w) => BRANDS.has(w));
/** Where drops go, and what a product for the skin is made as. Two names that share none of these are two products. */
const SITES: [RegExp, string][] = [
  [/\b(?:eye|eyes|ophthalmic|e\/d)\b/, "eye"],
  [/\b(?:ear|ears|otic)\b/, "ear"],
  [/\bnasal\b/, "nose"],
];
const SKIN: [RegExp, string][] = [
  [/\bgel\b/, "gel"],
  [/\bcream\b/, "cream"],
  [/\b(?:ointment|oint)\b/, "ointment"],
  [/\blotion\b/, "lotion"],
];
/** A solution has its percentage by volume, a gel or cream by weight. */
const PERCENT_OF: [RegExp, string][] = [
  [/\bw\s*\/\s*v\b/, "volume"],
  [/\bw\s*\/\s*w\b|\b(?:gel|cream|ointment|oint)\b/, "weight"],
];
const detailsOf = (rules: [RegExp, string][], name: string) =>
  new Set(rules.flatMap(([words, detail]) => (words.test(name.toLowerCase()) ? [detail] : [])));
const shareNone = (x: Set<string>, y: Set<string>) => x.size > 0 && y.size > 0 && ![...x].some((d) => y.has(d));

/** A strength as written: how much, in what, and per what ("120 mg/5 ml": 120 mg in 5 ml). */
interface Measure {
  unit: "mass" | "iu" | "percent" | "meq";
  per: "volume" | "weight" | "dose" | null;
  /** In milligrams, or units. */
  amount: number;
  /** In ml or g, when it is per a volume or a weight ("/5 ml" is 5, "/ml" is 1). */
  each: number;
}
function measuresOf(name: string): Measure[] {
  const text = sizeless(name).replace(/\bunits?\b/g, "iu");
  return [
    ...text.matchAll(
      /(?<![\d.])(\d+(?:\.\d+)?)\s*(mg|mcg|gm?|iu|%|meq)(?![a-z])(?:\s*(?:\/|\bper\b)\s*(\d+(?:\.\d+)?)?\s*(ml|l|gm?|doses?|puffs?|sprays?|actuations?|drops?)(?![a-z]))?/g,
    ),
  ].map((m) => {
    const [, value, unit, count, per] = m;
    const scale = unit === "mcg" ? 0.001 : unit === "g" || unit === "gm" ? 1000 : 1;
    const each = per === "l" ? 1000 * Number(count || 1) : Number(count || 1);
    return {
      unit: unit === "iu" || unit === "meq" ? unit : unit === "%" ? "percent" : "mass",
      per: !per ? null : /^(?:ml|l)$/.test(per) ? "volume" : /^gm?$/.test(per) ? "weight" : "dose",
      amount: Number(value) * scale,
      each: per && !/^(?:doses?|puffs?|sprays?|actuations?|drops?)$/.test(per) ? each : 1,
    };
  });
}
/** Forms that are liquids: their strength is often written without "/5 ml" ("Syp. Amoxicillin 250 mg"). */
const LIQUID = new Set(["syrup", "eye or ear drops", "nasal spray", "injection"]);
/** Between the parts of a combination: "+", "&", "and", "with", or "/" before a name ("500 mg/Clavulanate", not "/5 ml", "/puff"). */
const PART_JOIN = /\+|&|\band\b|\bwith\b|\/(?=\s*(?!(?:puff|actuation|dose|spray|drop|hour)s?\b)[a-z]{4,})/i;
/** A prefilled syringe says what is in all of it ("40 mg/0.4 ml"), and "Lantus 100 IU" is short for 100 IU/ml. */
const forTheWhole = (m: Measure) =>
  m.per === "volume" && (m.each < 1 || (m.unit === "iu" && m.each === 1 && [40, 100, 200, 300].includes(m.amount)));
/**
 * A difference in how strong the two are that their amounts alone do not show: another unit ("100 IU/ml", "100
 * mg/ml"), another amount in another volume ("120 mg/5 ml", "120 mg/ml"; also "125 mg/5 ml" and "250 mg/10 ml": two
 * products are one only when every detail is the same, so the same ratio written otherwise is kept apart), a liquid and a tablet ("250 mg/5 ml", "250 mg"), or
 * the amounts of a combination the other way round. True or false when it can tell, undefined when it cannot.
 */
function strengthDiffers(a: string, b: string): boolean | undefined {
  const [x, y] = [measuresOf(a), measuresOf(b)];
  if (!x.length || !y.length) return undefined;
  const units = (ms: Measure[]) => new Set(ms.map((m) => m.unit));
  if (shareNone(units(x), units(y))) return true;
  const basis = (ms: Measure[]) =>
    ms.some((m) => m.per === "volume") ? "volume" : ms.some((m) => m.per === "dose") ? "dose" : null;
  const [s, t] = [basis(x), basis(y)];
  if (s === "volume" && t === "volume") {
    const each = (ms: Measure[]) => ms.filter((m) => m.per === "volume");
    const [few, many] = [each(x), each(y)].sort((p, q) => p.length - q.length);
    return !few.every((n) => many.some((m) => nearly(n.amount, m.amount) && nearly(n.each, m.each)));
  }
  if ((s === "volume" && t === "dose") || (s === "dose" && t === "volume")) return true;
  if ((s === "volume" && !t) || (!s && t === "volume")) {
    const form = dosageForm(s ? b : a);
    if (!LIQUID.has(form ?? "") && (form || !(s ? x : y).every(forTheWhole))) return true;
  }
  return undefined;
}

/**
 * "Zorvix 5/40" and "Zorvix 40/5", without a word on which number is of which ingredient. Most are one product written
 * the other way round, but 5/10 and 10/5 of some combinations are two, and nothing here tells which.
 */
function turnedRound(a: string, b: string): boolean {
  const [x, y] = [a, b].map((name) => TWO_NUMBERS.exec(name.toLowerCase())?.slice(1).map(Number));
  return Boolean(x && y && !nearly(x[0], x[1]) && nearly(x[0], y[1]) && nearly(x[1], y[0]) && !samePart(a, b));
}
const TWO_NUMBERS =
  /(?<![\d./])(\d+(?:\.\d+)?)\s*(?:mg|mcg)?\s*\/\s*(\d+(?:\.\d+)?)\s*(?:mg|mcg)?(?![\d./%a-z]|\s*(?:ml|gm?|l|iu|puffs?|doses?|sprays?|drops?)\b)/;
/** The parts of a combination, each with its amounts. */
const partsOf = (name: string) =>
  name.split(PART_JOIN).map((part) => ({ key: medicineKey(part), amounts: amountsOf(part) }));
/** Both say in their contents how much of one ingredient is in them, and it is as much in each. */
const samePart = (a: string, b: string) => {
  const [p, q] = [a, b].map((name) => partsOf(name.slice(name.indexOf("(") + 1)).filter((part) => part.amounts.length));
  const same = (x: (typeof p)[number], y: (typeof p)[number]) =>
    x.key === y.key && x.amounts.some((n) => y.amounts.some((m) => agree(n, m)));
  return p.length > 1 && q.length > 1 && p.some((part) => q.some((other) => same(part, other)));
};
/**
 * Whether an ingredient of two combinations has another amount in each: "amoxicillin 500 mg + clavulanate 125 mg" and
 * "amoxicillin 125 mg + clavulanate 500 mg". What one of them does not say is no difference, and one amount after all
 * the ingredients ("amoxicillin + clavulanate 625 mg") is their total.
 */
function partsDiffer(a: string, b: string): boolean {
  const [p, q] = [a, b].map((name) => {
    const parts = partsOf(name);
    return parts.length > 1 && parts.slice(0, -1).some((part) => part.amounts.length) ? parts : [];
  });
  return p.some(({ key, amounts }) => {
    const other = q.find((part) => part.key === key)?.amounts ?? [];
    return amounts.length > 0 && other.length > 0 && !amounts.some((n) => other.some((m) => agree(n, m)));
  });
}

/** What a mixed insulin is mixed of: 30 and 70 in "30/70", 30 in "Mixtard 30", 25 in "Humalog Mix25". That is no strength. */
const MIX = /(?<![a-z])(?:[a-z]*mix(?:tard)?|biphasic)(?![a-z])/;
const SHARES = /(?<![\d./])(\d{2})\s*\/\s*(\d{2})(?![\d./])/g;
function mixOf(name: string): { shares: Set<string>; rest: string } | null {
  const text = name.toLowerCase();
  const shares = new Set<string>();
  const rest = text
    .replace(SHARES, (all, p: string, q: string) => {
      if (Number(p) + Number(q) !== 100) return all;
      shares.add(p).add(q);
      return " ";
    })
    .replace(
      /((?<![a-z])[a-z]*mix(?:tard)?)[\s-]*(\d{2})(?![\d.]|\s*(?:iu|units?)(?![a-z]))/g,
      (_, word: string, p: string) => {
        shares.add(p);
        return `${word} `;
      },
    );
  return shares.size > 0 || MIX.test(text) ? { shares, rest } : null;
}
/** The front of a pack with two salts of valproate gives their total, rounded: 200 mg + 87 mg is "Encorate Chrono 300". */
const isTotal = (n: number, total: number, names: string) =>
  nearly(n, total) || (/valpro/i.test(names) && n > total && n <= total * 1.05);

/**
 * Whether the amounts in two names tell two strengths apart, whatever form, salt, brand or release the names say. An
 * amount only one of them gives is no difference; amounts that cannot be compared ("1%", "50 mg") are one.
 */
export function strengthDifference(a: string, b: string): boolean {
  if (partsDiffer(a, b)) return true;
  const [mix, other] = [mixOf(a), mixOf(b)];
  if (mix && other) return shareNone(mix.shares, other.shares) || amountsDiffer(mix.rest, other.rest);
  return turnedRound(a, b) || amountsDiffer(a, b);
}
/** Two labels that both say how much of everything is in it, and one names an ingredient more than the other. */
export function moreInside(a: string, b: string): boolean {
  const [few, many] = [a, b].map(partsOf).sort((p, q) => p.length - q.length);
  return (
    few.length < many.length &&
    [...few, ...many].every((part) => part.key && part.amounts.some((m) => m.unit)) &&
    few.every((part) => many.some((other) => other.key === part.key))
  );
}
/** Whether the number on a front is its strength: one of these labels says that amount, or it is the total of one. */
export const numberIsStrength = (front: string, labels: string[]) =>
  amountsOf(front).some((m) =>
    labels.some((label) => {
      const inside = amountsOf(label).filter((x) => x.unit);
      return inside.some((x) => agree(m, x)) || (inside.length > 1 && isTotal(m.amount, total(inside), front));
    }),
  );
/** A liquid of which only the volume is given. */
const isBottle = (name: string) => /\d\s*ml(?![a-z])/i.test(name);
/** An amount that is of the whole, as for a tablet: not per volume, no percentage and no liquid. */
const isSolid = (name: string) =>
  !LIQUID.has(dosageForm(name) ?? "") && measuresOf(name).every((m) => m.per !== "volume" && m.unit !== "percent");
const total = (of: Amount[]) => of.reduce((sum, m) => sum + m.amount, 0);
/** The strength on the front, in a name that also shows its contents: before their bracket, or a number without a unit. */
function frontAmount(name: string, parts: Amount[]): Amount | undefined {
  const says = (m: Amount, inside: Amount[]) =>
    inside.length > 0 && (inside.some((x) => nearly(m.amount, x.amount)) || isTotal(m.amount, total(inside), name));
  const [before, ...contents] = name.split("(");
  const [outside, inside] = [amountsOf(before), amountsOf(contents.join(" ")).filter((m) => m.unit)];
  if (outside.length === 1 && says(outside[0], inside)) return outside[0];
  return parts.find(
    (m) =>
      !m.unit &&
      says(
        m,
        parts.filter((x) => x.unit),
      ),
  );
}
function amountsDiffer(a: string, b: string): boolean {
  const told = strengthDiffers(a, b);
  if (told !== undefined) return told;
  const [p, q] = [amountsOf(a), amountsOf(b)];
  const [few, many] = p.length <= q.length ? [p, q] : [q, p];
  // What only one of them says is no difference, but 500 mg is not in a bottle of 60 ml.
  if (!few.length) return many.length > 0 && isBottle(few === p ? a : b) && isSolid(few === p ? b : a);
  if (few.length === 1 && many.length > 1) {
    const [one] = few;
    // One number on the front is that of the main part: "Shelcal 500" is not the 250 IU of vitamin D beside 500 mg.
    const main = !one.unit && many.some((m) => m.unit === "mg");
    const parts = main ? many.filter((m) => !m.unit || MASS.has(m.unit)) : many;
    // "Telma 40 (Telmisartan 40 mg)", "Augmentin 625 (500 mg + 125 mg)": the number on the front says an amount inside or
    // their total once more. It is no part to be added, and another number is another strength.
    const front = frontAmount(few === p ? b : a, parts);
    if (front) return !nearly(one.amount, front.amount);
    if (parts.some((m) => (main ? nearly(one.amount, m.amount) : agree(one, m)))) return false;
    // "Augmentin 625" is 500 mg + 125 mg.
    return !isTotal(one.amount, total(parts), `${a} ${b}`);
  }
  const missing = (from: Amount[], to: Amount[]) => from.some((n) => !to.some((m) => agree(n, m)));
  return missing(few, many) || (few.length === many.length && missing(many, few));
}

/**
 * Two names of one medicine that tell two products: another strength ("Dolo 500", "Dolo 650"), salt ("metoprolol
 * tartrate", "... succinate"), form ("diclofenac gel", "diclofenac 50 mg") or brand, or slow release and not. What only
 * one name leaves out is no difference, but for the kind of product: it changes the dose.
 */
export const differentProducts = (a: string, b: string): boolean => productDifference(a, b) !== null;

/** What makes two names of one medicine two products, the first found in this order, or null when nothing does. */
export function productDifference(a: string, b: string): "form" | "brand" | "kind" | "salt" | "strength" | null {
  if (formsDiffer(a, b)) return "form";
  return otherBrand(a, b) ? "brand" : differenceBesidesBrand(a, b);
}
/**
 * What makes them two products when another brand is none: "Dolo 500" and "Crocin 650" differ in strength, "Dolo 500" and
 * "Crocin 500" in nothing.
 */
export function differenceBesidesBrand(a: string, b: string): "form" | "kind" | "salt" | "strength" | null {
  if (formsDiffer(a, b)) return "form";
  const compared = (kind: string) => !KINDS_OF_A_BRAND.has(kind) || !otherBrand(a, b);
  const [c, d] = [kindsBeside(a, b), kindsBeside(b, a)].map((kinds) => kinds.filter(compared).join());
  if (c !== d) return "kind";
  if (shareNone(new Set(saltsOf(a)), new Set(saltsOf(b)))) return "salt";
  return strengthDifference(a, b) ? "strength" : null;
}
function formsDiffer(a: string, b: string): boolean {
  const [f, g] = [dosageForm(a), dosageForm(b)];
  if (f && g && f !== g) return true;
  if ([SITES, SKIN, PERCENT_OF].some((rules) => shareNone(detailsOf(rules, a), detailsOf(rules, b)))) return true;
  // "Avamys 27.5" is the spray of 27.5 mcg.
  const saysSo = (product: string, name: string) =>
    amountsOf(product).some((n) => amountsOf(name).some((m) => agree(n, m)));
  return (
    (notInMilligrams(f) && inMilligrams(b) && !saysSo(a, b)) || (notInMilligrams(g) && inMilligrams(a) && !saysSo(b, a))
  );
}
const notInMilligrams = (form: string | null) => form !== null && NOT_IN_MILLIGRAMS.has(form);
/** "Ciplox 500": an amount in milligrams, and no form. */
const inMilligrams = (name: string) =>
  !dosageForm(name) && amountsOf(name).some((n) => n.unit !== "%" && n.amount >= 1);
/** Two brands on the app's list: "Crocin 500" and "Calpol 500". */
export function otherBrand(a: string, b: string): boolean {
  const [c, d] = [brandsOf(a), brandsOf(b)];
  return c.length > 0 && d.length > 0 && !c.some((brand) => d.includes(brand));
}
const kindsOf = (name: string) => {
  const text = plainKinds(name);
  return KINDS.flatMap(([words, kind]) => (words.test(text) ? [kind] : []));
};
/**
 * The kinds of one text, as they compare with those of another. DSR is domperidone in slow release, and the label of
 * such a box says it in words: "Domperidone (prolonged release)" is what "Pantocid DSR" says.
 */
function kindsBeside(text: string, other: string): string[] {
  const kinds = kindsOf(text);
  const inWords = kinds.includes("dsr") || (kindsOf(other).includes("dsr") && /\bdomperidone\b/i.test(text));
  return inWords ? [...new Set(kinds.map((kind) => (kind === "slow" ? "dsr" : kind)))] : kinds;
}

/** Kinds that say how a brand is sold, by strength or by what is added: they tell nothing about another brand. */
const KINDS_OF_A_BRAND = new Set(["ds", "forte", "plus", "child"]);
/**
 * Whether a pack is of another form, kind (slow release, dispersible, liposomal) or salt than the prescribed medicine,
 * by its name and its composition. The strength and the brand are no difference here. A composition that contradicts the
 * name of its own pack counts too. What the prescribed name leaves out is a difference only for the kind, and only when
 * it names the ingredient itself: "Amphotericin B" is not the liposomal one, "Taxim-O" does not say.
 */
export function packDifference(
  prescribed: string,
  pack: { name: string; composition?: string },
): "form" | "kind" | "salt" | null {
  const { name } = pack;
  const composition = pack.composition?.trim() ?? "";
  if (packFormDiffers(prescribed, name, composition)) return "form";
  const compared = (kind: string) => !KINDS_OF_A_BRAND.has(kind) || !otherBrand(prescribed, name);
  const [asked, named] = [kindsBeside(prescribed, name), kindsBeside(name, prescribed)].map((k) => k.filter(compared));
  const contained = kindsOf(composition).filter((kind) => !KINDS_OF_A_BRAND.has(kind));
  // DSR is domperidone in slow release.
  const slowIn = (kinds: string[]) => (kinds.includes("dsr") ? [...kinds, "slow"] : kinds);
  const slow = contained.includes("slow");
  if (asked.some((kind) => !named.includes(kind) && !contained.includes(kind) && !(kind === "dsr" && slow)))
    return "kind";
  if (named.some((kind) => !asked.includes(kind))) return "kind";
  if (
    contained.some((kind) => !slowIn([...asked, ...named]).includes(kind)) &&
    namesIngredient(prescribed, composition, name)
  )
    return "kind";
  if (shareNone(new Set(saltsOf(prescribed)), new Set(saltsOf(name))) || saltsDiffer(prescribed, composition))
    return "salt";
  return null;
}
/** The words for a form on a label, as they are in names: "injectable suspension" is an injection and no syrup. */
const inFormWords = (composition: string) =>
  composition
    .replace(/\bwater\s+for\s+injections?\b/gi, " ")
    .replace(/\binjectable\b/gi, "injection")
    .replace(/\b(?:inhalation|(?:per|each)\s+(?:puff|actuation))\b/gi, "inhaler")
    .replace(/\b(ophthalmic|otic|eye|ear)\s+(?:solution|suspension)\b/gi, "$1 drops")
    .replace(/\b(?:solution|suspension)\b/gi, (word, at: number, whole: string) =>
      /\b(?:injection|inhaler|nebuli[sz]er|nasal)\b/i.test(whole) ? " " : word,
    );
function packFormDiffers(prescribed: string, name: string, composition: string): boolean {
  const label = inFormWords(composition);
  // What one unit is, not what is in it: "Each capsule contains Omeprazole (as enteric coated granules)".
  // A capsule for an inhaler is breathed in: "Powder for Inhalation. Each capsule contains".
  const each = dosageForm(label) === "inhaler" ? label : (label.match(/\beach\b([^]*?)\bcontains?\b/i)?.[1] ?? "");
  const unit = dosageForm(each)
    ? each
    : label.replace(
        /\b(?:as|(?:enteric|gastro)[\s-]*(?:coated|resistant)|[a-z]+ed[\s-]release)\b[^,;()]*\b(?:granules|pellets|beads|powder)\b/gi,
        " ",
      );
  const [asked, named, form] = [prescribed, name, unit].map(dosageForm);
  const elsewhere = (text: string) =>
    [SITES, SKIN].some((rules) => shareNone(detailsOf(rules, prescribed), detailsOf(rules, text)));
  if (elsewhere(name) || elsewhere(label)) return true;
  if ((named || !form) && formsDiffer(prescribed, name)) return true;
  if (!form) return false;
  // Drops for a child are labelled "oral suspension", and what is in a vial may be called a powder.
  if (asked === "eye or ear drops" && form === "syrup" && !detailsOf(SITES, prescribed).size) return false;
  if (asked && named === asked && form === "powder") return false;
  if (asked) return asked !== form;
  // "Ciplox 500" is not the eye drops, and "Avamys 27.5" is the spray of 27.5 mcg.
  const numbers = (text: string): string[] => plainAmounts(text).match(/\d+(?:\.\d+)?/g) ?? [];
  return (
    notInMilligrams(form) &&
    inMilligrams(prescribed) &&
    !numbers(prescribed).some((n) => numbers(composition).includes(n))
  );
}
/** The words of a name that say what the medicine is, without its salt. */
const nameWords = (text: string) => words(text).filter((w) => w.length >= 4 && !NOISE.has(w) && !SALTS.has(w));
/**
 * Whether the name is that of what the composition contains, and not a brand. A word that is also printed as the name
 * of the pack is its brand, however much it is spelt like the ingredient: "Gliclazin" of gliclazide.
 */
function namesIngredient(name: string, composition: string, printed: string): boolean {
  if (brandsOf(name).length) return false;
  const contained = nameWords(composition);
  const brand = (w: string) => words(printed).includes(w) && !contained.includes(w) && !snap(w);
  return words(name).some(
    (w) =>
      GENERICS.has(w) ||
      SHORT_FORMS.has(w) ||
      (nameWords(w).length > 0 &&
        kindsOf(w).length === 0 &&
        !brand(w) &&
        contained.some((c) => slipDistance(w, c) <= slipLimit(Math.min(w.length, c.length)))),
  );
}
/** Whether an ingredient both name has another salt: "amlodipine besylate + losartan" says nothing of losartan's. */
function saltsDiffer(prescribed: string, composition: string): boolean {
  const parts = (text: string) =>
    text
      // "Metoprolol succinate 47.5 mg eq. to metoprolol tartrate 50 mg" is the succinate.
      .replace(/\beq(?:uivalent|uiv|v)?\b\.?\s*(?:to|of)\b[^,;+()]*/gi, ", ")
      .replace(/(\d\s*(?:mg|mcg|g|ml|iu|%))\s+(?=[a-z]{4})/gi, "$1, ")
      .split(new RegExp(`${PART_JOIN.source}|[,;:]`, "i"))
      .map((part) => ({ keys: medicineKey(part).split("+"), words: nameWords(part), salts: saltsOf(part) }));
  const [asked, contained] = [parts(prescribed), parts(composition)];
  return asked.some((part) => {
    const same = contained.filter(
      (c) => c.keys.some((key) => part.keys.includes(key)) || c.words.some((w) => part.words.includes(w)),
    );
    const salts = same.length || asked.length > 1 || contained.length > 1 ? same : contained;
    return shareNone(new Set(part.salts), new Set(salts.flatMap((c) => c.salts)));
  });
}

/** Of several names for one medicine, the most informative one (with strength and form). */
export function bestMedicineName(names: string[]): string {
  return (
    [...names]
      .filter((n) => n.trim())
      .sort(
        (a, b) => Number(Boolean(strengthOf(b))) - Number(Boolean(strengthOf(a))) || b.trim().length - a.trim().length,
      )[0] ?? ""
  );
}

// ---------------------------------------------------------------------------
// Misspelt and misread form words. Reporters type quickly ("flutifer nassal
// spary") and handwriting is read imperfectly ("Nanal spry"), so form and route
// words are matched with room for one slip in longer words. Short words only
// match listed misspellings, and real words one slip away ("basal",
// "infection", "loose motions") are never taken for form words.

/** Edit distance in which two swapped letters ("spary") count as one slip. */
function typoDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** Listed misspellings of short form words, where general slip matching would hit real words ("stray", "basal"). */
const MISSPELT: Record<string, string[]> = {
  nasal: [
    "nassal",
    "nasel",
    "nazal",
    "nasl",
    "nasall",
    "naasal",
    "nsal",
    "nasual",
    "nesal",
    "nasaal",
    "nanal",
    "nasol",
  ],
  spray: ["spary", "sprey", "spry", "sprae", "sprsy", "spraay", "sparay", "spraye", "sprays", "spay"],
  drops: ["drop", "drps", "dorps", "drpos", "dropps", "drope"],
  syrup: ["syrp", "sirup", "syrap", "syrop", "syurp", "syrups"],
  cream: ["crem", "creem", "craem", "creme"],
  eye: ["eyes", "eys", "eyee"],
  ear: ["ears"],
};
/** Real words one slip away from a form or route word. */
const LOOK_ALIKES = new Set(
  (
    "basal natal tables tabled infection infections inflection typical tropical motion motions notion potion potions " +
    "morally rally batches matches catches watches exhalation rental recital confusion effusion stray pray"
  ).split(" "),
);

/** True when a written word is the given form or route word, allowing one slip in longer words ("inhailer"). */
export function isFormWord(token: string, word: string): boolean {
  const t = token.toLowerCase();
  if (t === word || MISSPELT[word]?.includes(t)) return true;
  if (word.length < 6 || t.length < 5 || LOOK_ALIKES.has(t)) return false;
  const slips = word.length >= 11 ? 2 : 1;
  // One slip adds or drops at most one letter.
  const [a, b] = [lettersOf(t), lettersOf(word)];
  if (Math.abs(t.length - word.length) > slips || bitsIn(a & ~b) > slips || bitsIn(b & ~a) > slips) return false;
  return typoDistance(t, word) <= slips;
}

/** Form words that are corrected in names and ignored when matching medicines. */
const FORM_WORDS = [
  "nasal",
  "spray",
  "drops",
  "syrup",
  "cream",
  "eye",
  "tablet",
  "tablets",
  "capsule",
  "capsules",
  "inhaler",
  "inhalers",
  "injection",
  "ointment",
  "suspension",
  "lotion",
  "respules",
  "rotacaps",
  "suppository",
  "nostril",
  "ophthalmic",
];
const formWordOf = (token: string) => FORM_WORDS.find((w) => isFormWord(token, w));

/** A medicine name with misspelt form words corrected ("flutifer nassal spary" → "flutifer nasal spray"). The medicine's own name is never changed. */
export function tidyMedicineName(name: string): string {
  return name.replace(/[A-Za-z]+/g, (token) => {
    const word = formWordOf(token);
    if (!word || token.toLowerCase() === word || NOISE.has(token.toLowerCase())) return token;
    return token[0] === token[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;
  });
}

// Order matters: specific forms before general ones ("nasal spray" before "spray", "eye ointment" before "ointment").
const ROUTE_RULES: { route: string; words: string[]; pattern?: RegExp }[] = [
  { route: "Nasal", words: ["nasal", "intranasal", "nostril", "nostrils", "nose"] },
  { route: "Ophthalmic", words: ["eye", "ophthalmic", "ocular", "eyedrops", "eyedrop"], pattern: /\be\/d\b/ },
  { route: "Otic", words: ["ear", "otic", "aural", "eardrops"] },
  {
    route: "Inhalation",
    words: [
      "inhaler",
      "inhalers",
      "inhalation",
      "inhaled",
      "inhale",
      "rotacap",
      "rotacaps",
      "respule",
      "respules",
      "nebulizer",
      "nebuliser",
      "nebulization",
      "nebulisation",
      "nebulized",
      "nebulised",
      "neb",
      "mdi",
      "dpi",
      "puff",
      "puffs",
    ],
  },
  { route: "Sublingual", words: ["sublingual"], pattern: /\b(?:s\/l|under the tongue)\b/ },
  { route: "Transdermal", words: ["transdermal", "patch", "patches"] },
  { route: "Rectal", words: ["suppository", "suppositories", "rectal"], pattern: /\bper rectum\b/ },
  { route: "Vaginal", words: ["vaginal", "pessary", "pessaries"], pattern: /\bper vaginum\b/ },
  { route: "Intravenous", words: ["iv", "intravenous", "intravenously", "infusion", "drip"], pattern: /\bi\.v\b/ },
  { route: "Intramuscular", words: ["im", "intramuscular", "intramuscularly"], pattern: /\bi\.m\b/ },
  { route: "Subcutaneous", words: ["sc", "subcutaneous", "subcutaneously", "subcut"], pattern: /\b(?:s\.c|sub-cut)\b/ },
  {
    route: "Topical",
    words: ["cream", "ointment", "oint", "gel", "lotion", "topical", "topically", "apply"],
    pattern: /\b(?:dusting powder|local application)\b/,
  },
  {
    route: "Oral",
    words: [
      "tab",
      "tabs",
      "tablet",
      "tablets",
      "cap",
      "caps",
      "capsule",
      "capsules",
      "syrup",
      "syp",
      "syr",
      "suspension",
      "susp",
      "oral",
      "orally",
      "po",
      "sachet",
      "sachets",
      "granules",
      "dispersible",
      "chewable",
      "lozenge",
      "lozenges",
      "mouthwash",
    ],
    pattern: /\b(?:p\.o|by mouth|mouth wash)\b/,
  },
];

/**
 * The route a dosage form implies, with the words it was taken from, or null
 * when the form does not decide it (an "injection" can be IV, IM or SC; a
 * "spray" alone can be nasal, oral or skin). Misspelt forms count.
 */
export function inferRoute(texts: (string | null | undefined)[]): { route: string; basis: string } | null {
  const text = texts.filter(Boolean).join(" ").toLowerCase();
  if (!text.trim()) return null;
  const tokens = text.match(/[a-z]+/g) ?? [];
  for (const rule of ROUTE_RULES) {
    const viaPattern = rule.pattern && text.match(rule.pattern);
    if (viaPattern) return { route: rule.route, basis: viaPattern[0] };
    const token = tokens.find((t) => rule.words.some((w) => isFormWord(t, w)));
    if (token) return { route: rule.route, basis: token };
  }
  return null;
}

/** A route as written ("orally", "PO", "by mouth", "i.v.") in the standard wording; unknown wording is kept. */
export function normalizeRoute(value: string): string {
  const v = value.trim();
  if (!v) return v;
  const known = inferRoute([v]);
  // Only standardise when the whole value is a route word, not a description.
  return known && v.split(/\s+/).length <= 3 ? known.route : v;
}

// ---------------------------------------------------------------------------
// Medicines written in free text. The assistant's AI reading lists the
// medicines in a message, but it can leave one out. These fixed rules catch
// names written with a dosage form or strength ("Fluticasone nasal spray",
// "flutifer nassal spary", "Inj. Ceftriaxone", "metformin 500 mg") so none is
// silently dropped. A name found this way is never placed in the report by
// itself: the reporter is asked how it belongs (suspected, other, treatment or
// not relevant).

/** Words that can stand next to a form or strength but are not medicine names. */
export const NOT_NAMES = new Set(
  (
    "the this that these those with from some many more most much also used uses using took take takes taking taken " +
    "given give gave giving start started starting stop stopped daily twice thrice once then than after before about " +
    "around approx approximately nearly over under into onto upon each every other another same dose doses dosage total " +
    "extra both their there they them when where which while what were have having been being does done just only very " +
    "again still since until till last next first second third three four five seven eight nine days weeks months years " +
    "hours morning night evening patient patients prescribed prescription medicine medicines medication medications drug " +
    "drugs pressure sugar sleeping sleep pain painkiller painkillers allergy allergic fever cough cold headache antibiotic " +
    "antibiotics steroid steroids vitamin vitamins supplement supplements herbal ayurvedic homeopathic contraceptive " +
    "thyroid diabetes diabetic asthma hemoglobin haemoglobin creatinine glucose bilirubin urea albumin protein cholesterol " +
    "platelets platelet temperature weight weighs weighing regular usual normal high higher low lower full half quarter " +
    "single double maximum minimum would could should might must will shall need needed want like such everyday rash " +
    "itching itchy swelling reaction symptoms test tests result results level levels count blood urine serum every"
  ).split(" "),
);
/** More such words, met in hospital notes: looks, actions, places, tests and kinds of medicine. */
const NOT_MEDICINES = new Set(
  (
    "white yellow pink blue green orange brown black grey gray purple coloured colored small large round oval long short " +
    "unknown unnamed unidentified unspecified generic brand branded local plain similar different various several certain " +
    "loading maintenance initial final slow rapid bolus push depot empty whole crushed broken expired " +
    "site sites area skin body face chest back limb limbs hand hands arm arms thigh trunk scalp mouth lips " +
    "doctor nurse hospital clinic pharmacy shop store ward mother father wife husband child baby infant woman female male " +
    "output input intake loss fluid fluids water milk juice volume drain aspirate oxygen alcohol tobacco diet food " +
    "saturation sats spo fraction burns dehydration sgot sgpt serum plasma amylase lipase phosphatase ferritin troponin " +
    "eosinophils eosinophil neutrophils neutrophil lymphocytes lymphocyte monocytes basophils haematocrit hematocrit " +
    "leucocytes leukocytes reticulocytes sodium potassium chloride bicarbonate calcium magnesium phosphate glycated " +
    "antihistamine antihistamines antihypertensive antihypertensives antidiabetic antidiabetics anticonvulsant " +
    "anticonvulsants antiepileptic antiepileptics antacid antacids antipyretic antipyretics antiemetic antiemetics " +
    "antifungal antifungals antiviral antivirals antimalarial antimalarials antitubercular anticoagulant anticoagulants " +
    "antiplatelet antidepressant antidepressants antipsychotic antipsychotics antiretroviral antispasmodic antiseptic " +
    "analgesic analgesics sedative sedatives diuretic diuretics laxative laxatives bronchodilator bronchodilators " +
    "bisphosphonate bisphosphonates vaccine vaccines hormone hormones hormonal topical systemic oral iron difficile " +
    // Of time, place and speech: "today 650 mg", "yesterday potassium 600 mg"
    "above across afternoon against almost alone along already although always among anyone away because become began " +
    "begin below besides best better between beyond bought breakfast brought came cannot care case change chemist " +
    "clear close common complete course current date dinner doubt down earlier either else enough entire even ever " +
    "except fast feel felt fifth find form found fourth fresh friend further general girl gives gone good hard health " +
    "heavy help here home hour however inside instead keep kept kind know known late later least left light little " +
    "longer look lunch made main make market maybe meal meals mean medical middle moderate month myself name near " +
    "never none noon number often open others outside part past people perhaps person pills place please possible " +
    "present quite rather ready recent relative report rest right room seen self side sister sixth someone sometimes " +
    "soon standard strong sudden sure tell think though through throughout time times today together told tomorrow " +
    "tonight towards wait wake week well went whether within without word work wrong year yesterday young your " +
    "brother daughter dentist surgeon student staff unclear loose spare triple alternate repeat additional separate " +
    // "Conjunctival injection" is a red eye
    "conjunctival scleral episcleral ciliary circumcorneal lipo acute chronic routine quick treat exceeds"
  ).split(" "),
);
/** What ordinary words end in, "received 500 mg", "saturation 88%", and where an injection goes, "intradermal". */
const ENGLISH_ENDING =
  /(?:ing|ly|[ts]ion|ness|ment|ity|[ae]nce|ous|ful|less|[^m]ed)$|^(?:intra|retro|peri|epi|sub).*(?:al|ar|ic)$|-inflammatory$/;
const UNITS = new Set(["mg", "mcg", "\u00b5g", "\u03bcg", "ug", "gm", "gms", "g", "ml", "iu", "unit", "units", "%"]);
/** Short forms written before a name; what follows is a name even when it is not a listed one ("Tab. Zorvix"). */
const SHORT_FORMS_BEFORE = new Set("tab tabs cap caps inj syp syr susp oint inf neb".split(" "));
const FORMS: string[][] = [
  ["nasal", "spray"],
  ["nasal", "drops"],
  ["eye", "drops"],
  ["eye", "ointment"],
  ["ear", "drops"],
  ["ophthalmic", "drops"],
  ["ophthalmic", "solution"],
  ["ophthalmic", "ointment"],
  ["otic", "drops"],
  ["oral", "suspension"],
  ["oral", "drops"],
  ["oral", "solution"],
  ["topical", "cream"],
  ["vaginal", "pessary"],
  ...[
    "nasal",
    "inhaler",
    "inhalers",
    "rotacaps",
    "rotacap",
    "respules",
    "tablet",
    "tablets",
    "tab",
    "tabs",
    "capsule",
    "capsules",
    "cap",
    "caps",
    "syrup",
    "suspension",
    "injection",
    "cream",
    "ointment",
    "gel",
    "lotion",
    "drops",
    "spray",
    "patch",
    "patches",
    "suppository",
    "pessary",
    "sachet",
    "sachets",
    "mouthwash",
    "infusion",
  ].map((w) => [w]),
];
const FORM_TOKENS = [...new Set([...FORMS.flat(), ...SHORT_FORMS_BEFORE, "nostril", "nostrils", "solution"])];
/** Any dosage form or route word, misspellings included. "Intravenous infusion" names no medicine. */
const isFormOrRoute = remember((word) =>
  [...FORM_TOKENS, ...ROUTE_RULES.flatMap((r) => r.words)].some((w) => isFormWord(word, w)),
);
const isNameWord = remember(
  (word) =>
    /^[a-z][a-z-]{3,}$/.test(word) &&
    ![NOT_NAMES, NOISE, SALTS, LOOK_ALIKES].some((list) => list.has(word)) &&
    (Boolean(listedName(word)) || (!NOT_MEDICINES.has(word) && !isFormOrRoute(word))),
);

/** Common words that are also listed ingredients; they are not taken for medicines on their own. */
const PLAIN_WORDS = new Set(
  "iron zinc calcium vitamin magnesium potassium sodium folic lithium insulin oxygen".split(" "),
);
/** Brands and short forms that are also ordinary words; they need a form or a number ("Metro 400"). */
const ALSO_WORDS = new Set(["metro", "sumo", "mero"]);
/** A listed medicine name written on its own: exact (4+ letters), or a slip in a name of 6+ letters. */
function knownOnItsOwn(word: string): boolean {
  if (PLAIN_WORDS.has(word) || NOT_NAMES.has(word) || ALSO_WORDS.has(word)) return false;
  const s = word.length > 3 ? snap(word) : null;
  if (s) return s.cost === 0 || (word.length >= 6 && s.cost <= 0.5);
  // "piperacillin-tazobactam", "telma-ct"
  const parts = word.split("-");
  return parts.length > 1 && parts.every((p, k) => (k > 0 && p.length <= 3) || knownOnItsOwn(p));
}
/** Short forms that are a medicine wherever they stand. Others ("inh", also an inhaler) need capitals, a form or a number. */
const CLEAR_SHORT_FORMS = new Set(["pcm", "hcq", "mtx", "ctz"]);
/** First words of the listed names that are written as several words. */
const PHRASE_STARTS = new Set(
  [...KNOWN.keys(), ...SHORT_FORMS.keys()].filter((name) => name.includes("-")).map((name) => name.split("-")[0]),
);
/** Words that make a medicine's name with a mineral before them: "potassium chloride", "iron sucrose". */
const PARTNERS = new Set(
  (
    "chloride sulphate sulfate gluconate carbonate bicarbonate citrate lactate phosphate acetate fumarate ascorbate " +
    "hydroxide oxide iodide sucrose dextran carboxymaltose isomaltoside nitroprusside cromoglycate stibogluconate " +
    "picosulfate picosulphate dinitrate mononitrate"
  ).split(" "),
);
/** A blood level of a salt, written without a unit: "sodium 130", "potassium 5.9". No strength is written so. */
const isSaltLevel = (salt: string, n: number) => (salt === "sodium" ? n >= 100 && n <= 180 : n < 10);
const SALT_MEASURED = /^[^\S\n]*(?:levels?|low|high|normal|raised|was|is|of)\b/i;
/** Words for a release type, strength or variant, kept in the name: "Glycomet SR 500", "Augmentin Duo", "Olmezest Beta". */
const MODIFIERS = new Set(
  "sr er xr cr mr xl la ds dt md ir forte plus duo advance gold trio spas beta clav kit".split(" "),
);
/** Variants that are also ordinary words; they need a capital ("Crocin Cold"). */
const CAPITAL_MODIFIERS = new Set("cold cough flu total active relief ultra lite".split(" "));
/** Short words and hospital shorthand that can follow a medicine in a sentence and are not a variant of it. */
const SMALL_WORDS = new Set(
  (
    "a i x an as at be by do go he if in is it me my nor not of on or so to up us we and are all any ago ask bad but can " +
    "day did due end etc few for get got had has her him his how its let may now off old one our out own per put ran run " +
    "sat saw say see set she sit six ten the too two use via was way who why yes yet you am pm " +
    "ecg eeg mri xr usg icu opd ipd ot er hb hr rr cbc lft rft kft inr dm htn ckd cad tb hiv uti pt pts dr mr mrs ms adr " +
    "hx dx tx sx yr yrs wk wks hrs min sec"
  ).split(" "),
);

/** The same line, with nothing but spaces between; a hyphen may join a name to its strength or variant. */
const SPACE = /^[^\S\n]*$/;
const JOIN = /^[^\S\n]*-?[^\S\n]*$/;
/** "Tab. Dolo", "Inj: Avil". After a whole word a dot ends the sentence: "took one tablet. Crocin". */
const AFTER_SHORT_FORM = /^[^\S\n]*[.:-]?[^\S\n]*$/;
const WITH = /^[^\S\n]*[+/&][^\S\n]*$/;
/** A test result, not a strength: "1.2 mg/dl", "8 mg%", "40 IU/L". */
const TEST_RESULT = /^\s*(?:%|(?:\/|per\b)\s*(?:d?l|litre|liter|100)\b)/i;
/** A number that counts something, not a strength: "crocin 10 days", "pan 10 times", "crocin 10/12/2026". */
const COUNTED =
  /^[^\S\n]*(?:(?:-|–|to)[^\S\n]*\d+[^\S\n]*)?(?:[/:%]|(?:days?|d|weeks?|wks?|months?|mths?|years?|yrs?|hours?|hrs?|h|minutes?|mins?|times|doses?|strips?|puffs?|drops?|sprays?|pills?|am|pm|st|nd|rd|th|meq|mmol|kg|o'?clock)\b)/i;
/**
 * The strengths of one digit a medicine comes in. Of other names one digit is how many: "crocin 2 daily". One and two
 * are left out where they are as likely a number of tablets.
 */
const ONE_DIGIT: Record<string, string> = {
  ...{ glimepiride: "1234", warfarin: "1235", acenocoumarol: "1234", risperidone: "1234" },
  ...{ ondansetron: "48", methylprednisolone: "48", dexamethasone: "48", benidipine: "48", montelukast: "45" },
  ...{ salbutamol: "4", deflazacort: "6" },
  ...Object.fromEntries(
    (
      "amlodipine cilnidipine prednisolone levocetirizine desloratadine olanzapine aripiprazole escitalopram haloperidol " +
      "folic bisoprolol nebivolol torsemide ramipril enalapril lisinopril donepezil diazepam glibenclamide glipizide " +
      "rosuvastatin apixaban zolpidem finasteride bisacodyl dapagliflozin linagliptin saxagliptin solifenacin tadalafil"
    )
      .split(" ")
      .map((name) => [name, "5"]),
  ),
};
/** One digit that is no strength: "1-0-1", "5/12/2026", "5 to 10 ml", "1 tab". */
const DIGIT_COUNTED = /^[^\S\n]*(?:(?:[-–/]|to\b|or\b)[^\S\n]*\d|(?:tab|cap)(?:let|sule)?s?\b)/i;
/** Parts of a milligram as strengths have them: "0.25", "2.5", "3.125". Not the time 8.30, nor a level of 2.1. */
const PART_OF_ONE = /^(?:0?[.,](?:[1-6]|\d*5)|\d{1,3}\.(?:5|25|75|[1-9][27]5))$/;
/** The amount of a medicine in the blood: "digoxin 0.5 ng/ml". */
const LEVEL = /^[^\S\n]*(?:ng|nmol|pg)\b/i;
const SLASH = /^[^\S\n]*\/[^\S\n]*$/;
/** What an amount can be in: "120 mg/5 ml", "100 mcg/puff". Not "650 mg/day" or "15 mg/kg". */
const IN_WHAT = /^(?:ml|gm?|doses?|puffs?|sprays?|actuations?)$/;
const TIMES_AFTER = /^(?:k|[^\S\n]?(?:lakhs?|lacs?))(?![a-z\d])/i;
/** Forms after which a bare number is the strength: "Dolo tablet 650". After "injection" or "syrup" it is a dose. */
const COUNTED_FORM = /^(?:tab(?:let)?s?|cap(?:sule)?s?|rotacaps?|inhalers?|spray)$/;
/** Medicines of which two strengths can look like a day and a month: "Olmezest AM 20/5". */
const FIVE_OR_TEN = /sartan|dipine|statin|pril|olol|gliptin|gliflozin/;
const COUNTED_TABLETS = /^[^\S\n]*(?:tabs|tablets|caps|capsules)\b/i;

/** "No", "not taking any", "denies use of", right before a medicine: it was not taken. */
const NOT_TAKEN = new RegExp(
  "(?:^|[^a-z-])(?:no|not|never|without|den(?:y|ies|ied|ying)|refus(?:es?|ed|ing)|declin(?:es?|ed|ing)|nor|neither|avoid(?:s|ed|ing)?|(?:did|does|do|has|have|had|was|were|is|could)n['\u2019]?t)" +
    "(?:[^\\S\\n]+(?:any|other|the|a|an|of|to|known|h/o|history|use[ds]?|using|taking|take[ns]?|took|intake|given?|gave|giving|" +
    "receiv(?:e|ed|ing)|had|has|have|having|been|being|be|ever|even|yet|on|started?|prescribed|administered|advised|" +
    "(?:allerg(?:y|ies|ic)|reactions?|(?:hyper)?sensitiv(?:e|ity)|expos(?:ed|ure))[^\\S\\n]+to|" +
    "(?:medicines?|medications?|drugs?)[^\\S\\n]+(?:like|such[^\\S\\n]+as|including)|additional|concomitant|" +
    "her|his|him|she|he|it|currently|regular(?:ly)?|oral|iv|im))*[^\\S\\n]*$",
  "i",
);
const WAS = "(?:(?:was|were|is|are|(?:has|have|had) been) )?";
/**
 * "... was not given", "... was advised but not given", "... but the patient did not take it", "... but the patient refused
 * it", "... could not be given", right after a medicine.
 */
const NOT_GIVEN = new RegExp(
  (
    `^ *[-–:]? *${WAS}(?:(?:advised|prescribed|offered|planned|suggested|recommended|ordered),? )?` +
    `(?:(?:but|and) (?:(?:the )?(?:patient|pt|she|he|they) )?)?${WAS}` +
    "(?:(?:could (?:not|never)|couldn['\u2019]?t) be (?:given|taken|used|started|administered)\\b|" +
    "(?:not|never|wasn['\u2019]?t|weren['\u2019]?t) (?:been )?" +
    "(?:given|taken|used|started|prescribed|administered|advised|received|consumed|bought)\\b|" +
    "(?:(?:did not|didn['\u2019]?t|never) (?:take|took|taken|use|used|start|started|receive|received|buy|bought)(?: it)?|" +
    "(?:refused|declined)(?: to take)?(?: it)?)(?= *(?:$|[.;,\\n]|by )))"
  )
    // A space stands for any white space within the line.
    .replace(/ \*/g, "[^\\S\\n]*")
    .replace(/ /g, "[^\\S\\n]+"),
  "i",
);
/** "Not given again", "never took it before": it was taken, so it belongs in the report. */
const TAKEN_ONCE =
  /^[^.;,\n]{0,20}?\b(?:again|further|any[^\S\n]?more|before|earlier|previously|after|since|thereafter|later|regularly|properly|daily)\b/i;
const OR = /^[^\S\n]*,?[^\S\n]*(?:or|nor|\/)[^\S\n]*$/i;
const AND = /^[^\S\n]*(?:and|&|\+)[^\S\n]*$/i;
const COMMA = /^[^\S\n]*,[^\S\n]*$/;

type Token = { text: string; lower: string; start: number; end: number };
const firstPart = (lower: string) => (lower === "vit" ? "vitamin" : lower.split("-")[0]);

/**
 * Every medicine written in a text, in order, and whether the text says that it was taken. `named`: names no list
 * knows, as the AI read them.
 */
function mentionsIn(text: string, named: string[] = []): { quote: string; at: number; taken: boolean }[] {
  const tokens: Token[] = [
    ...text.matchAll(
      // "60,000", "0,25", "2,5 mg" (but "Pan 40,1 tab"), ".5", "0.5", "T-Bact", and "cefixime" of "cefixime-induced".
      /\d{1,3}(?:,\d{2,3})*,\d{3}(?!\d)|(?<![\d.,])(?:0,\d+(?![\d,])|\d{1,2},\d{1,2}(?=\s*(?:mg|mcg|[µμ]g|ug|gm?|iu|units?|%)(?![a-z])))|(?<=[\s(])\.\d+|\d+(?:\.\d+)?|[A-Za-zµ]+(?:-(?!(?:induced|related|associated|containing|based|free|allergic|resistant|sensitive)\b)[A-Za-z]+)*|%/gi,
    ),
  ].map((m) => ({ text: m[0], lower: m[0].toLowerCase(), start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
  const shouted = !/[a-z]/.test(text);
  /** Whether token i is directly followed by the next one. */
  const follows = (i: number, gap = SPACE) =>
    i >= 0 && i + 1 < tokens.length && gap.test(text.slice(tokens[i].end, tokens[i + 1].start));
  const rest = (i: number) => text.slice(tokens[i].end, tokens[i].end + 60);
  const isNumber = (i: number) => /^\.?\d/.test(tokens[i]?.text ?? "");
  /** Tokens taken by a strength at i ("500 mg", "60,000 IU"). */
  const strengthAt = (i: number) =>
    isNumber(i) && follows(i) && UNITS.has(tokens[i + 1].lower) && !TEST_RESULT.test(rest(i + 1)) ? 2 : 0;
  const isMass = (i: number) => /^(?:mg|mcg|[µμ]g|ug|gms?|g)$/.test(tokens[i]?.lower ?? "");
  /** Tokens taken from i by what an amount is in: "/5 ml", "/puff", "per 5 ml". */
  const perAt = (i: number) => {
    const word = follows(i - 1) && tokens[i].lower === "per" ? 1 : 0;
    if (!word && !follows(i - 1, SLASH)) return 0;
    const number = isNumber(i + word) ? 1 : 0;
    const last = i + word + number;
    const joined = (!word || follows(i)) && (!number || follows(last - 1));
    return joined && IN_WHAT.test(tokens[last]?.lower ?? "") ? word + number + 1 : 0;
  };
  /** Tokens taken by one or more strengths at i: "40 mg/5 mg", "250 mg/5 ml". */
  const strengthsAt = (i: number) => {
    let size = strengthAt(i);
    while (size && isMass(i + size - 1) && follows(i + size - 1, SLASH) && strengthAt(i + size) && isMass(i + size + 1))
      size += 2;
    return size && tokens[i + size - 1].text !== "%" ? size + perAt(i + size) : size;
  };
  /** Tokens taken by the strengths of a combination at i ("50/500", "40/5/12.5"), 0 for a date or a blood pressure. */
  const pairAt = (i: number, name: string): number | null => {
    if (!follows(i, SLASH) || !isNumber(i + 1)) return null;
    let last = i + 1;
    while (follows(last, SLASH) && isNumber(last + 1)) last++;
    const parts = tokens.slice(i, last + 1).map((t) => t.text);
    const unit = follows(last) && UNITS.has(tokens[last + 1].lower);
    // "250/5 ml" is an amount in a volume, "1/2 tablet" a half.
    if (parts.length > 3 || (unit && !isMass(last + 1)) || parts.every((n) => /^\d$/.test(n))) return 0;
    if (unit) return parts.length + 1;
    if (COUNTED.test(rest(last)) || /^[^\S\n]*mm\b/i.test(rest(last))) return 0;
    const [a, b, c] = parts.map(Number);
    const whole = parts.every((n) => /^\d+$/.test(n));
    if (whole && a <= 31 && b <= 12) {
      if (c !== undefined || (b !== 5 && b !== 10)) return 0;
      const key = medicineKey(name);
      if (!key.includes("+") || !FIVE_OR_TEN.test(key)) return 0;
    }
    if (whole && c === undefined && ((a <= 12 && b >= 2000) || (a >= 90 && a <= 260 && b >= 60 && b <= 130 && b < a)))
      return 0;
    return parts.length;
  };
  /**
   * Tokens taken by a number without a unit after a name, its strength: "Dolo 650", "Pan-40", "Alprax 0.25", "Janumet
   * 50/500", "Calcirol 60K". `before`: a form stands before the name; `after`: one stands between it and the number.
   */
  const numberAt = (i: number, name: string, { before = false, after = false } = {}): number => {
    if (!isNumber(i)) return 0;
    const number = tokens[i].text;
    const pair = pairAt(i, name);
    if (pair !== null) return pair;
    if (TIMES_AFTER.test(rest(i))) return follows(i + 1) && /^(?:iu|units?)$/.test(tokens[i + 2].lower) ? 3 : 2;
    if (COUNTED.test(rest(i)) || LEVEL.test(rest(i))) return 0;
    if (/^\d{2,4}$/.test(number)) {
      const few = Number(number) <= 30;
      return few && (COUNTED_TABLETS.test(rest(i)) || (after && /s$/.test(tokens[i - 1].lower))) ? 0 : 1;
    }
    // A date has more behind it: "10.12.2026".
    if (/[.,]/.test(number)) return PART_OF_ONE.test(number) && !/^\.\d/.test(rest(i)) ? 1 : 0;
    if (after || !/^\d$/.test(number) || DIGIT_COUNTED.test(rest(i))) return 0;
    // The number of the next line in a list: "4. Amlong 5. Dolo".
    const line = /^[.)]/.test(rest(i)) && new RegExp(`(?:^|[^\\d.])${Number(number) - 1}[.)]`);
    if (line && line.test(text.slice(0, tokens[i].start))) return 0;
    const comes = medicineKey(name)
      .split(/[+ ]/)
      .some((part) => ONE_DIGIT[part]?.includes(number));
    return comes || (before && Number(number) >= 4) ? 1 : 0;
  };
  /** Tokens taken by a dosage form at i ("nasal spray", "nassal spary", "tablets"). */
  const formAt = (i: number) => {
    if (!tokens[i] || !isFormOrRoute(tokens[i].lower)) return 0;
    const form = FORMS.find((f) =>
      f.every((w, k) => tokens[i + k] && isFormWord(tokens[i + k].lower, w) && (k === 0 || follows(i + k - 1))),
    );
    return form?.length ?? 0;
  };
  /** The longest listed name of several words at i: "Telma AM", "Vitamin D3", "Pan D". */
  const phraseAt = (i: number) => {
    if (!PHRASE_STARTS.has(firstPart(tokens[i].lower))) return 0;
    const gap = tokens[i].lower === "vit" ? AFTER_SHORT_FORM : JOIN;
    let last = i;
    while (last < i + 3 && follows(last, gap)) last++;
    for (; last > i; last--) if (phraseKey(words(text.slice(tokens[i].start, tokens[last].end)))) return last - i + 1;
    return 0;
  };
  /**
   * Whether the word at i is the salt of the name before it ("Diclofenac sodium 50 mg"). Sodium and potassium also start
   * a medicine of their own ("sodium valproate", "potassium chloride"), or are a test result ("sodium 130").
   */
  const isSaltAt = (i: number) => {
    const { lower } = tokens[i];
    if (!SALTS.has(lower) || !BASES.has(lower)) return SALTS.has(lower);
    if (BASES.has(tokens[i - 1]?.lower)) return false;
    if (!follows(i)) return true;
    const next = tokens[i + 1].lower;
    if (PARTNERS.has(next) || LISTED.has(next) || SALT_MEASURED.test(rest(i))) return false;
    return !isNumber(i + 1) || strengthAt(i + 1) > 0 || !isSaltLevel(lower, Number(next));
  };
  /** The medicine name at i: the tokens it takes, whether it is a listed one, and whether it needs no form or strength. */
  const nameAt = (i: number): { size: number; listed: boolean; alone: boolean } | null => {
    const token = tokens[i];
    if (!token || !/^[a-z]/.test(token.lower)) return null;
    const { lower } = token;
    const next = follows(i) ? tokens[i + 1].lower : "";
    const paired = BASES.has(lower) && (PARTNERS.has(next) || (LISTED.has(next) && !BASES.has(next)));
    let size = phraseAt(i) || (paired ? 2 : 0),
      listed = true,
      // "Vitamin D" alone can be a test; so can the salts in "serum sodium potassium chloride".
      alone = paired
        ? !(follows(i - 1) && (BASES.has(tokens[i - 1].lower) || tokens[i - 1].lower === "serum"))
        : !PLAIN_WORDS.has(firstPart(lower));
    if (!size) {
      size = 1;
      if (lower.length <= 3) {
        if (lower.length < 2 || !listedName(lower)) return null;
        alone = CLEAR_SHORT_FORMS.has(lower) || (/^[A-Z]{3}$/.test(token.text) && lower !== "pan");
      } else {
        if (!isNameWord(lower) && !BASES.has(lower)) return null;
        listed = Boolean(snap(lower));
        alone = knownOnItsOwn(lower);
      }
      // "Telma CT", "Glycomet SR 500": the variant is part of the name. So is "Amoxycillin CV".
      const after = follows(i, JOIN) ? tokens[i + 1] : undefined;
      const numbered = Boolean(after && follows(i + 1, JOIN) && isNumber(i + 2));
      // After a generic name only capitals before a strength are: "Telmisartan H 40".
      const extra =
        GENERICS.has(lower) && after?.lower !== "cv" && !(numbered && !shouted && /^[A-Z]{1,3}$/.test(after!.text))
          ? undefined
          : after;
      if (
        extra &&
        (MODIFIERS.has(extra.lower)
          ? !(extra.lower === "plus" && follows(i + 1) && nameAt(i + 2)?.listed)
          : CAPITAL_MODIFIERS.has(extra.lower)
            ? /^[A-Z]/.test(extra.text) && !shouted
            : /^[a-z]{1,3}$/.test(extra.lower) &&
              (numbered || (/^[A-Z]+$/.test(extra.text) && !shouted && text[extra.end] !== ".")) &&
              !/^[^\S\n]*scan\b/i.test(rest(i + 1)) &&
              // "AM" is a time of day, but "Olmezest AM 20/5" has amlodipine.
              ((extra.text === "AM" && numbered && !shouted) ||
                ![SMALL_WORDS, SAME_CONTENTS, NOISE, UNITS].some((list) => list.has(extra.lower))))
      )
        size++;
    }
    // "Metoprolol succinate", "Folic acid"
    while (follows(i + size - 1) && isSaltAt(i + size)) size++;
    return { size, listed, alone };
  };
  /** The end of a listed combination that starts at i: "Amoxicillin + Clavulanate", "Paracetamol/Tramadol". */
  const combinationEnd = (i: number, nameEnd: number) => {
    let end = nameEnd,
      best = nameEnd;
    for (let parts = 1; parts < 4; parts++) {
      const at = end + (follows(end - 1) ? strengthsAt(end) : 0);
      const partner = follows(at - 1, WITH) ? nameAt(at) : null;
      if (!partner) break;
      end = at + partner.size;
      if (COMBINATIONS.has(medicineKey(text.slice(tokens[i].start, tokens[end - 1].end)))) best = end;
    }
    return best;
  };
  /** The end of a medicine mention that starts at i, or 0. */
  const mentionEnd = (i: number): number => {
    const token = tokens[i];
    // "Tab. Dolo", "T. Metformin", "Eye drops Moxifloxacin": the form can come first.
    const short = SHORT_FORMS_BEFORE.has(token.lower) || (/^[TC]$/.test(token.text) && text[token.end] === ".");
    const before = short ? 1 : formAt(i);
    const at = i + before;
    if (before && !follows(at - 1, short ? AFTER_SHORT_FORM : SPACE)) return 0;
    const name = nameAt(at);
    if (!name) return 0;
    let end = combinationEnd(at, at + name.size);
    const quote = text.slice(tokens[at].start, tokens[end - 1].end);
    const strength = follows(end - 1, JOIN) ? strengthsAt(end) : 0;
    const number =
      !strength && (name.listed || before) && follows(end - 1, JOIN) ? numberAt(end, quote, { before: before > 0 }) : 0;
    end += strength + number;
    // "Telma 40-H"
    if (strength + number && name.listed && !shouted && follows(end - 1, JOIN))
      if (AFTER_STRENGTH.test(tokens[end].lower) && /^[A-Z]+$/.test(tokens[end].text)) end++;
    // In "Dolo tab Pan 40" the form belongs to the next name.
    const form =
      follows(end - 1) && !(SHORT_FORMS_BEFORE.has(tokens[end].lower) && follows(end) && nameAt(end + 1)?.listed)
        ? formAt(end)
        : 0;
    if (!name.listed) {
      // An ordinary word beside a form or number is not a name; "injection site" needs more than the form.
      const word = tokens[at];
      if (ENGLISH_ENDING.test(word.lower) && !(short && /^[A-Z]/.test(word.text))) return 0;
      if (before && !short && !strength && !/^[A-Z][a-z]/.test(word.text)) return 0;
      if (!before && !form && tokens[end - 1].text === "%") return 0;
    }
    // "Dolo 650" is a medicine; "sodium 130" a test result.
    const numbered = number && name.listed && !PLAIN_WORDS.has(firstPart(tokens[at].lower));
    if (!before && !name.alone && !strength && !form && !numbered) return 0;
    end += form;
    // "Amoxicillin capsule 500 mg", "Dolo tablet 650": the strength can come after the form. Units and ml are a dose.
    if (form && !strength && !number && follows(end - 1)) {
      if (strengthAt(end)) end += isMass(end + 1) || tokens[end + 1].text === "%" ? strengthsAt(end) : 0;
      else if (name.listed && COUNTED_FORM.test(tokens[end - 1].lower)) end += numberAt(end, quote, { after: true });
    }
    return end;
  };

  const found: { start: number; end: number }[] = [];
  for (let i = 0; i < tokens.length;) {
    const end = mentionEnd(i);
    if (end) found.push({ start: tokens[i].start, end: tokens[end - 1].end });
    i = end || i + 1;
  }
  for (const name of named) {
    const start = text.toLowerCase().indexOf(name.toLowerCase());
    const end = start + name.length;
    if (name.trim() && start >= 0 && !found.some((f) => start < f.end && end > f.start)) found.push({ start, end });
  }
  found.sort((a, b) => a.start - b.start);

  const between = found.map((f, k) => (k + 1 < found.length ? text.slice(f.end, found[k + 1].start) : "\n"));
  const notTaken = found.map(
    (f) =>
      NOT_TAKEN.test(text.slice(Math.max(0, f.start - 80), f.start)) && !TAKEN_ONCE.test(text.slice(f.end, f.end + 40)),
  );
  const notGiven = found.map((f, k) => {
    const said = text.slice(f.end, f.end + 80).match(NOT_GIVEN)?.[0];
    // "Gave cetirizine but not given avil" says it of the next medicine.
    if (said === undefined || (k + 1 < found.length && !between[k].slice(said.length).trim())) return false;
    return !TAKEN_ONCE.test(text.slice(f.end + said.length, f.end + said.length + 40));
  });
  // One "no" covers a list: "no paracetamol, ibuprofen or aspirin"; so does "... and ibuprofen were not given".
  found.forEach((_, k) => {
    if (!notTaken[k]) return;
    let last = k;
    while (COMMA.test(between[last])) last++;
    if (OR.test(between[last]) || (last === k && AND.test(between[k]))) notTaken.fill(true, k, last + 2);
  });
  for (let k = found.length - 1; k > 0; k--)
    if (notGiven[k] && (AND.test(between[k - 1]) || OR.test(between[k - 1]))) notGiven[k - 1] = true;

  return found.map((f, k) => ({
    quote: text.slice(f.start, f.end),
    at: f.start,
    taken: !notTaken[k] && !notGiven[k],
  }));
}

/**
 * Medicine names written with a dosage form or strength, or a listed name on its own, as { name, quote }.
 * Deliberately narrow: a bare word with no form or strength is left to the AI
 * reading, and medicines that were not taken ("no paracetamol tablets") are ignored. The
 * name has misspelt form words corrected; the quote is as written.
 */
export function findMedicineMentions(text: string): { name: string; quote: string }[] {
  // One entry per medicine; the longest wording wins ("Amoxycillin 500mg caps" over "Amoxycillin 500mg").
  const byKey = new Map<string, { quote: string; at: number }>();
  for (const { quote, at, taken } of mentionsIn(text)) {
    if (!taken) continue;
    const key = medicineKey(quote);
    const existing = byKey.get(key);
    if (!existing || quote.length > existing.quote.length) byKey.set(key, { quote, at });
  }
  return [...byKey.values()].sort((a, b) => a.at - b.at).map(({ quote }) => ({ name: tidyMedicineName(quote), quote }));
}

/** The medicines a text says were not taken ("patient refused cetirizine"), unless it also says that they were. */
export function medicinesNotTaken(text: string, named: string[] = []): string[] {
  const all = mentionsIn(text, named);
  const taken = all.filter((m) => m.taken);
  const names = all
    .filter((m) => !m.taken && !taken.some((t) => sameMedicine(t.quote, m.quote)))
    .map((m) => tidyMedicineName(m.quote));
  return [...new Set(names)];
}

/** "A/F", "p.c.", "before meals": says how a medicine is taken with food, and nothing of how often. */
const FOOD_NOTE = String.raw`\(?(?:[ab] ?[/-] ?f|[ap]c|(?:after|before|with) (?:food|meals?))\)?`;
const FOOD_BESIDE = new RegExp(`^${FOOD_NOTE}[ ,]+|[ ,]+${FOOD_NOTE}$`, "g");
const plainFrequency = (text: string) => text.toLowerCase().replace(/[.]/g, "").replace(/\s+/g, " ").trim();
/** Whether a frequency is before, after or with food, or null when it does not say. */
export function foodOf(text: string): "before" | "after" | "with" | null {
  const note = plainFrequency(text)
    .match(new RegExp(`(?:^|[ ,])${FOOD_NOTE}(?=[ ,]|$)`))?.[0]
    .replace(/[ ,(]+/, "");
  if (!note) return null;
  return note.startsWith("with") ? "with" : /^b|^ac/.test(note) ? "before" : "after";
}
/**
 * A frequency in one wording ("TDS", "1-1-1", "three times a day" are all "3/day"), or null when unrecognised. What it
 * says of food ("1-0-0 A/F") is left out: see foodOf.
 */
export function frequencyCode(text: string): string | null {
  const v = plainFrequency(text).replace(FOOD_BESIDE, "");
  const rules: [RegExp, string][] = [
    [/^(?:od|qd|once (?:a |per )?day|once daily|daily|every day|1-0-0|0-1-0|1 time (?:a|per) day|q24h)$/, "1/day"],
    [
      /^(?:bd|bid|twice (?:a |per )?day|twice daily|2 times (?:a |per )?day|two times (?:a |per )?day|1-0-1|1-1-0|0-1-1|q12h|every 12 hours)$/,
      "2/day",
    ],
    [
      /^(?:tds|tid|thrice (?:a |per )?day|thrice daily|3 times (?:a |per )?day|three times (?:a |per )?day|three times daily|1-1-1|q8h|every 8 hours)$/,
      "3/day",
    ],
    [
      /^(?:qid|qds|4 times (?:a |per )?day|four times (?:a |per )?day|four times daily|1-1-1-1|q6h|every 6 hours)$/,
      "4/day",
    ],
    [/^(?:hs|at night|at bedtime|nightly|every night|once at night|0-0-1)$/, "night"],
    [/^(?:sos|prn|as needed|as required|when needed|when required|if needed|as and when required)$/, "as needed"],
    [/^(?:stat|single dose|once only|one dose)$/, "once"],
    [/^(?:weekly|once (?:a |per )?week|once weekly)$/, "1/week"],
  ];
  return rules.find(([pattern]) => pattern.test(v))?.[1] ?? null;
}

const COUNT_WORDS = "half one two three four five six seven eight nine ten".split(" ");
const COUNT_WORD = `(?:${COUNT_WORDS.join("|")})`;
/** "1 1/2", "1 / 2", "½", "5,000", "0,125", "2,5", "2.5", ".5", "40", "one and a half", "half a" */
const AMOUNT =
  String.raw`(?:(?:\d|\b${COUNT_WORD})\s+and\s+(?:(?:an?\s+)?half\b|\d\s*\/\s*\d(?!\d)|[½¼¾])|\bhalf(?:\s+an?)?\b|\b${COUNT_WORD}\b|` +
  String.raw`\d\s+\d\s*\/\s*\d(?!\d)|\d\s*\/\s*\d(?!\d)|\d?\s*[½¼¾]|\d{1,3}(?:,\d{2,3})*,\d{3}(?!\d)|0,\d+|\d{1,2},\d{1,2}|\d+(?:\.\d+)?|\.\d+)`;
const DOSE_UNIT =
  "(?:mg|mcg|[µμ]g|ug|gm|g|ml|iu|units?|amps?|ampoules?|vials?|tabs?|tablets?|caps?|capsules?|puffs?|drops?|sprays?|sachets?)\\b";
/** An amount, or a range of it ("1-2 tabs"), and its unit. */
const DOSE_TEXT = new RegExp(
  String.raw`(?<!\w|\d[.,]|(?:^|[\s(])\.)(${AMOUNT})(?:(\s*(?:[-–—]|\bto\b|\bor\b)\s*)(${AMOUNT}))?\s*(${DOSE_UNIT})`,
  "gi",
);
/** What follows an amount when another comes after it: " - 0 - 8 units", " to 10 mg", " or two tabs". */
const AND_AGAIN = new RegExp(String.raw`^(?:\s*(?:[-–—]|to\b|or\b)\s*${AMOUNT}(?:\s*${DOSE_UNIT})?)+`, "i");
/** The start of an amount of which the rest follows: "40 /", "2 x", "four and a". */
const CUT_OFF = new RegExp(
  String.raw`(?:[\d½¼¾]|\b${COUNT_WORD})\s*(?:[-–—/x×*+]|\b(?:to|or|and(?:\s+an?)?)\b)\s*$`,
  "i",
);
/** The strengths of a combination ("40/12.5 mg", "40/5") and of a syrup ("250/5 ml"), but no half of a tablet. */
const STRENGTHS_TOLD =
  /(?<![\d./])(?:(?!\d\s*\/\s*\d(?![\d.]))\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)+(?:\s*(?:mg|mcg|[µμ]g|ug|gm|g)\b|(?=\s+[\d½¼¾]))|\d{3,}\s*\/\s*\d+\s*ml\b)/gi;
/** What it is mixed with, or the most that may be taken: "in 100 ml", "max 3 tabs". */
const NO_DOSE = /\b(?:in|max(?:imum)?\.?(?:\s+of)?|up\s?to|not\s+more\s+than)\s*$/i;
/** How much an amount is, to see which end of a range is the larger one. */
const sizeOf = (amount: string) =>
  [...plainAmounts(amount.toLowerCase()).matchAll(/(\d+(?:\.\d+)?)(?:\s*\/\s*(\d))?|[½¼¾]|[a-z]+/g)].reduce(
    (sum, [text, number, part]) =>
      sum +
      (number
        ? Number(number) / Number(part || 1)
        : ({ "½": 0.5, "¼": 0.25, "¾": 0.75, half: 0.5 }[text] ?? Math.max(COUNT_WORDS.indexOf(text), 0))),
    0,
  );
/**
 * Whether the larger number before a dash is how strong the medicine is, and the smaller one after it the dose: "Dolo
 * 650 - 1 tab", "Calpol 250 - 5 ml", "Mixtard 30 - 10 units". "40 - 20 mg" and "10 - 6 units" may be morning and night.
 */
const strengthBeforeDash = (first: number, second: number, unit: string, before: string) =>
  /^(?:m?c?g|[µμ]g|ug)/i.test(unit)
    ? false
    : /^(?:iu|unit)/i.test(unit)
      ? /mix/i.test(before) && [25, 30, 50].includes(first)
      : /^ml/i.test(unit)
        ? first >= 100
        : first >= 5 && second <= 4;
/**
 * The dose written after a medicine whose name stands from `start` to `named`, or else the amount in its name. A part of
 * an amount is another dose ("1 / 2 tablet" is no "2 tablet"), so one that cannot be read whole gives none.
 */
function doseWritten(text: string, start: number, named: number, end: number): string | undefined {
  // "1-0-1" says when, not how much.
  const line = text
    .slice(0, end)
    .replace(STRENGTHS_TOLD, (strengths) => "#".repeat(strengths.length))
    .replace(/(?<![\d/.])\d(?:\s*-\s*\d){2,3}(?![\d/])/g, (times) => " ".repeat(times.length));
  let inName: string | undefined;
  for (const m of line.matchAll(DOSE_TEXT)) {
    const [whole, first, join = "", second = "", unit] = m;
    const till = m.index + whole.length;
    if (m.index < start) continue;
    const before = line.slice(start, m.index);
    const after = line.slice(till);
    // How strong it is, or how fast it is given: "250 mg/5 ml", "15 mg/kg", "25 mcg/hour".
    if (/(?:[a-z%]\s*\/|\bper)\s*$/i.test(before) || NO_DOSE.test(before)) continue;
    if (
      /^\s*(?:\/|per\b)\s*(?:\d+(?:\.\d+)?\s*)?(?:ml|l|kg|mc?g|gm?|m2|m²|puff|dose|spray|actuation|h(?:(?:ou)?rs?)?|min(?:ute)?s?)(?![a-z])/i.test(
        after,
      )
    )
      continue;
    // "10 units - 0 - 8 units", "5 mg to 10 mg": more than one amount, unless it is the same one again.
    const more = after.match(AND_AGAIN)?.[0] ?? "";
    const units = more.match(new RegExp(`(?<![a-z])${DOSE_UNIT}`, "gi")) ?? [];
    const kind = (u: string) => (/^(?:m?c?g|[µμ]g|ug)/i.test(u) ? "weight" : u.slice(0, 3).toLowerCase());
    if (units.some((u) => kind(u) === kind(unit)) || (units.length && /^\s*(?:to|or)\b/i.test(more))) {
      const same =
        units.every((u) => u.slice(0, 3).toLowerCase() === unit.slice(0, 3).toLowerCase()) &&
        // "1 tab - 0 - 1 tab" is one tablet each time; "1 tab or 0 tabs" is one or none.
        (more.match(new RegExp(AMOUNT, "gi")) ?? []).every(
          (n) => sizeOf(n) === sizeOf(first) || (!sizeOf(n) && !/\b(?:to|or)\b/i.test(more)),
        );
      return same && !second ? whole.trim() : undefined;
    }
    if (till <= named) {
      inName ??= whole;
      continue;
    }
    if (CUT_OFF.test(before)) return undefined;
    if (second && sizeOf(second) <= sizeOf(first))
      return /^\s+[-–—]/.test(join) &&
        strengthBeforeDash(sizeOf(first), sizeOf(second), unit, before) &&
        !/(?<![a-z\d])\d|#/i.test(before)
        ? whole.slice(first.length + join.length)
        : undefined;
    if (/^(?:tab|cap)/i.test(unit)) {
      // "Amlodipine 5 1/2 tab": half a tablet of 5 mg, or five and a half tablets.
      if (m.index < named || (/^\d\s+[\d½¼¾]/.test(first) && !/[\d#]/.test(before))) return undefined;
    } else if (/\d\s+$/.test(before) && /^(?:\d\s*\/|[½¼¾])/.test(first.trim())) return undefined; // "10 1/2 ml"
    return whole.trim();
  }
  return inName?.trim();
}
const ROUTE_TEXT =
  /\b(?:i\.?m\.?|i\.?v\.?|s\.?c\.?|s\/c|p\.?o\.?|s\/l|per oral|orally|oral|intramuscular(?:ly)?|intravenous(?:ly)?|subcutaneous(?:ly)?|sublingual)(?![a-z])/i;
const FREQUENCY_TEXT =
  /\b(?:od|bd|bid|tds|tid|qid|qds|hs|sos|prn|stat|once daily|twice daily|thrice daily|once a day|twice a day|three times a day|four times a day|at bedtime|at night|[01]-[01]-[01](?:-[01])?)\b/i;

/**
 * Dose, route and frequency written next to a medicine in prescription style:
 * "T. Cetrizine 10mg HS", "Inj. Avil 1 amp IM stat", "T. Metformin 500 BD".
 * Each value comes with the words it was read from.
 */
export function prescriptionDetails(text: string): {
  name: string;
  dose?: string;
  route?: string;
  frequency?: string;
}[] {
  const out: { name: string; dose?: string; route?: string; frequency?: string }[] = [];
  let from = 0;
  for (const mention of findMedicineMentions(text)) {
    const at = text.indexOf(mention.quote, from);
    if (at < 0) continue;
    from = at + mention.quote.length;
    // The words after the name, up to the next medicine or sentence. A comma inside a number ends nothing.
    const tail =
      text
        .slice(from)
        .match(
          /^(?:[^,;\n+]|(?<=\d),(?=\d))*?(?=[;\n+]|,(?!\d)|(?<!\d),|\.(?:\s|$)|\s(?:and(?!\s+(?:an?\s+)?(?:half\b|[½¼¾]|\d\s*\/\s*\d))|with|then)\s|$)/i,
        )?.[0] ?? "";
    const dose = doseWritten(text, at, from, from + tail.length);
    const route = tail.match(ROUTE_TEXT)?.[0];
    const frequency = tail.match(FREQUENCY_TEXT)?.[0];
    if (dose || route || frequency)
      out.push({
        name: mention.name,
        ...(dose ? { dose } : {}),
        ...(route ? { route: route.trim() } : {}),
        ...(frequency ? { frequency: frequency.trim() } : {}),
      });
  }
  return out;
}
