// One medicine is photographed several times: the prescription, the front of the box, its back, the strip. These rules
// decide which photos show the same medicine, which show the same pack, and what the medicine is called in the report.
// Nothing here guesses: a name or a pack that could be two things is put to the reporter as one question.

import type { CaseFormValues } from "./case-form";
import { BRAND_NAMES, GENERIC_NAMES, PHRASES } from "./drug-names";
import {
  bestMedicineName,
  brandsOf,
  compareMedicines,
  correctMedicineSpelling,
  differentIngredients,
  differentProducts,
  headOf,
  medicineKey,
  moreInside,
  numberIsStrength,
  productDifference,
  slipDistance,
  strengthDifference,
  strengthOf,
} from "./medicines";
import { oneProduct } from "./pack-fit";
import { nameForForm } from "./long-text";
import { SIMILAR_BRANDS } from "./similar-brands";

/** What one photo shows of one medicine. */
export interface MedicineReading {
  key: string;
  documentId: string;
  documentName: string;
  page: number;
  /** A box, strip or bottle; otherwise a prescription or another written document. */
  pack: boolean;
  name?: string;
  uncertain?: boolean;
  composition?: string;
  compositionUncertain?: boolean;
  batch?: string;
  batchUncertain?: boolean;
  expiry?: string;
  expiryUncertain?: boolean;
  manufacturer?: string;
  /** The entry that the reporter said a pack without a name is of. */
  saidOf?: string;
}

/** One pack, put together from all the photos of it. */
export interface MedicinePack {
  name?: string;
  batch?: string;
  /** The other reading of the batch number, when two photos of the pack differ by one character. */
  alternative?: string;
  expiry?: string;
  /** The other dates that photos of this one batch show: only the reporter can say which is printed on the pack. */
  otherExpiries?: string[];
  manufacturer?: string;
  /** Other companies that photos of this pack name: often its marketer, or else a maker that was misread. */
  otherManufacturers?: string[];
  /** What this pack is, when the photos show packs of several products of the medicine: "Dolo 500", "Dolo 650". */
  product?: string;
  /** The photos that show this pack ("document id:page"). */
  photos: string[];
}

/** Everything the photos say about one medicine, saved once with the conversation. */
export interface MedicineRecord {
  /** The name the app gave it in the report, so that a name changed by hand is noticed and kept. */
  name: string;
  /** The reporter changed the name in the form: it is never rewritten. */
  edited?: boolean;
  /** The name as the reporter typed it in the form, before a photo completed it. */
  typed?: string;
  /** Answers given before the name was changed in the form to another photographed product: they are about the old one. */
  before?: string[];
  /** The details of its pack that the reporter said in the chat: they count like those typed in the form. */
  held?: string[];
  /** Its name and its pack when the chat was last open: changed since, what was said until then is about the old one. */
  seen?: { name: string; batchLot: string; expiryDate: string };
  prescribed?: string;
  brand?: string;
  composition?: string;
  /** Every way the photos write the name. */
  spellings: string[];
  packs: MedicinePack[];
  documents: string[];
}

/** Two names that may be one medicine; only the reporter can say. */
export interface MedicinePair {
  a: string;
  b: string;
  answer?: "SAME" | "DIFFERENT";
}

const RECOGNISED = new Set([
  ...[GENERIC_NAMES].flat().flatMap((names) => String(names).split(" ")),
  ...Object.values(BRAND_NAMES).flatMap((key) => key.split("+")),
  ...Object.values(PHRASES).flatMap((key) => key.split("+")),
  ...SIMILAR_BRANDS,
]);
/** The name is that of a medicine on the app's list, and not something that could be a misreading of one. */
export const isRecognised = (name: string) =>
  medicineKey(name)
    .split("+")
    .some((part) => RECOGNISED.has(part));

const firstWord = (name: string) => name.toLowerCase().match(/[a-z]{3,}/)?.[0] ?? "";
/**
 * Two names that are written almost alike, when one of them is no medicine the app knows: "Flutiler" on a strip may be
 * the prescribed Flutifer misread, or another medicine. That is asked, never decided here. Two known medicines that
 * look alike (ampicillin, amoxicillin) are two medicines.
 */
export function looksAlike(a: string, b: string): boolean {
  if (isRecognised(a) && isRecognised(b)) return false;
  const [x, y] = [firstWord(a), firstWord(b)];
  const length = Math.min(x.length, y.length);
  return length >= 5 && x !== y && slipDistance(x, y) <= (length >= 7 ? 2 : 1);
}

export const packCode = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** A batch number long enough that two medicines do not share it by chance ("001" and "B12" say nothing). */
const telling = (batch: string | undefined) => {
  const code = packCode(batch ?? "");
  return code.length >= 5 && /\d/.test(code) ? code : "";
};
/** "2027-10" and "2027-10-31" are one expiry; a missing one contradicts nothing. */
export const sameExpiry = (a?: string, b?: string) => !a || !b || a.startsWith(b) || b.startsWith(a);
/** One character read differently: NND0361A and HND0361A. */
export const oneApart = (a: string, b: string) =>
  a.length === b.length && a.length >= 5 && [...a].filter((c, i) => c !== b[i]).length === 1;

/** What many makers have in their name, and what is printed before it. */
const MAKER_FILLERS = new Set(
  (
    "m s dr pvt private ltd limited llp inc co company corp corporation india in the and by for made mfd mfg mktd " +
    "manufactured marketed pharma pharmaceutical pharmaceuticals pharmaceutics laboratories laboratory labs lab " +
    "industries healthcare lifesciences sciences drugs"
  ).split(" "),
);
const makerWords = (maker: string) =>
  (
    maker
      .normalize("NFKC")
      .toLowerCase()
      .replace(/['\u2019]/g, "")
      .match(/\p{L}+/gu) ?? []
  ).filter((word) => !MAKER_FILLERS.has(word));
/**
 * Two makers that are not one written in two ways ("Cipla", "CIPLA LTD."; "Mfd. by Akums for Mankind Pharma" names
 * Mankind too). A name that says nothing ("Pvt. Ltd.") contradicts nothing.
 */
export function otherMaker(a: string, b: string) {
  const same = (x: string, y: string) => x === y || (Math.min(x.length, y.length) >= 5 && slipDistance(x, y) <= 1);
  const [few, many] = [makerWords(a), makerWords(b)].sort((x, y) => x.length - y.length);
  return !few.every((x) => many.some((y) => same(x, y)));
}
/** The companies named on the photos of one pack, each once, the one most photos show first. */
function companies(makers: string[]): string[] {
  let groups: string[][] = [];
  for (const maker of makers.filter((m) => makerWords(m).length)) {
    const same = groups.filter((group) => group.some((name) => !otherMaker(name, maker)));
    groups = [...groups.filter((group) => !same.includes(group)), [...same.flat(), maker]];
  }
  return groups.length ? groups.sort((a, b) => b.length - a.length).map(([name]) => name) : makers.slice(0, 1);
}

type Dated = { value: string; unsure: boolean; seen: number };
/**
 * The expiry dates on the photos of one pack, the one most photos show first. What was hard to read says nothing beside
 * a clear date. After that, "2028-09" is said by "2028-09-05" too, but it never hides that two days in it differ.
 */
function expiries(dates: Dated[]): string[] {
  const read = dates.filter((d) => !d.unsure || dates.every((o) => o.unsure));
  const seen = (d: Dated) => read.reduce((sum, o) => sum + (d.value.startsWith(o.value) ? o.seen : 0), 0);
  return read
    .filter((d) => !read.some((o) => o !== d && o.value.startsWith(d.value)))
    .sort((a, b) => seen(b) - seen(a))
    .map((d) => d.value);
}

/**
 * Photos with the same batch number most likely show the same pack, though the names on them were read differently
 * ("Flutifer" on the box, "Flutiler" on the strip). `join` pairs are one medicine, written [name, name to use]: one
 * name is a misreading of the other, or is what the other's pack says it contains. The batch number alone never makes
 * two names one medicine: every other pair is in `ask`, and only the reporter can say.
 */
export function joinByBatch(readings: Omit<MedicineReading, "key">[], prescribed: string[]) {
  const join: [string, string][] = [];
  const ask: [string, string][] = [];
  const named = readings.filter((r) => r.pack && r.name && telling(r.batch));
  const onPrescription = (name: string) => prescribed.some((p) => ["SAME", "TYPO"].includes(compareMedicines(p, name)));
  const trust = (r: (typeof named)[number]) =>
    (onPrescription(r.name!) ? 4 : 0) + (isRecognised(r.name!) ? 2 : 0) + (r.uncertain ? 0 : 1);
  const saysSame = (text: string, name: string) =>
    ["SAME", "TYPO"].includes(compareMedicines(text, name)) && !differentProducts(text, name);
  const oneMedicine = (a: (typeof named)[number], b: (typeof named)[number]) => {
    if (isRecognised(a.name!) && isRecognised(b.name!)) return false;
    if (
      [
        [a, b],
        [b, a],
      ].some(([x, y]) => x.composition && saysSame(x.composition, y.name!))
    )
      return true;
    const makersDiffer = Boolean(a.manufacturer && b.manufacturer) && otherMaker(a.manufacturer!, b.manufacturer!);
    // A name that was hard to read, and is none the app knows, says nothing against the clear one.
    const misread = looksAlike(a.name!, b.name!) || [a, b].some((r) => r.uncertain && !isRecognised(r.name!));
    return misread && !differentProducts(a.name!, b.name!) && !makersDiffer;
  };
  named.forEach((a, i) => {
    for (const b of named.slice(i + 1)) {
      if (telling(a.batch) !== telling(b.batch) || !sameExpiry(a.expiry, b.expiry)) continue;
      if (a.documentId === b.documentId && a.page === b.page) continue;
      if (["SAME", "TYPO"].includes(compareMedicines(a.name!, b.name!))) continue;
      if (oneMedicine(a, b)) join.push(trust(b) > trust(a) ? [a.name!, b.name!] : [b.name!, a.name!]);
      else if (!ask.some((pair) => pair.includes(a.name!) && pair.includes(b.name!))) ask.push([a.name!, b.name!]);
    }
  });
  return { join, ask };
}

const printedName = (r: MedicineReading) => r.name ?? r.saidOf ?? "";
/** "XR", "DS", "Prolonged-Release": what a name or a label says of its kind. */
export const tellsKind = (name: string) => productDifference(name, "-") === "kind";
/**
 * What the sides of one box say is in it, the side in hand first. One side says "Prolonged-Release Tablets" and another
 * only "Metformin 500 mg": the box is slow release, whichever side is in the photo.
 */
export function labelsOfBox(own: string[], sides: string[]): string[] {
  const agrees = (side: string) =>
    own.every((label) => !differentIngredients(label, side) && !strengthDifference(label, side));
  const telling = [...own, ...sides.filter(agrees)].filter(tellsKind);
  return telling.length ? [...new Set(telling)] : own;
}
/**
 * Two photos whose names cannot both be printed on one pack: 250 mg and 500 mg, a tablet and a capsule. A strip read
 * without the "XR" that the label confirms is still that pack.
 */
function twoNames(a: MedicineReading, b: MedicineReading) {
  const [x, y] = [printedName(a), printedName(b)];
  const difference = productDifference(x, y);
  if (difference !== "kind") return difference !== null;
  const [told, ...both] = [a, b].filter((r) => tellsKind(printedName(r)));
  if (both.length || !told.composition || !tellsKind(told.composition)) return true;
  return strengthDifference(x, y);
}
const sameLetters = (text: string) => text.toLowerCase().replace(/[^a-z]/g, "");
/**
 * Two brands, also when the app knows neither: "Velpran 40" and "Zorvix 40", both of telmisartan 40 mg. An ingredient, a
 * maker, a part of the other name or a slip in reading it is no brand of its own.
 */
function twoBrands(a: MedicineReading, b: MedicineReading) {
  if (a.uncertain || b.uncertain) return false;
  const [x, y] = [a, b].map((r) => sameLetters(headOf(printedName(r))));
  if (Math.min(x.length, y.length) < 4 || slipDistance(x, y) <= 2) return false;
  const around = [a, b].map((r) => sameLetters(`${r.composition ?? ""} ${r.manufacturer ?? ""}`)).join(" ");
  const names = [a, b].map((r) => sameLetters(printedName(r)));
  return ![x, y].some(
    (word) =>
      around.includes(word) || names.every((name) => name.includes(word)) || (isRecognised(word) && isIngredient(word)),
  );
}
const isIngredient = (word: string) => medicineKey(word) === word;
/**
 * Two photos whose labels, both clear, name different active ingredients, or one of them an ingredient more: a part of
 * the label may be missing on the photo, but it may be another product as well.
 */
const otherLabel = (a: MedicineReading, b: MedicineReading) => {
  const [x, y] = [a.composition ?? "", b.composition ?? ""];
  return !a.compositionUncertain && !b.compositionUncertain && (differentIngredients(x, y) || moreInside(x, y));
};
/**
 * Two fronts of which one does not say its strength ("Quelmar", "Quelmar B12"), and what is in them, both clear, tells
 * two strengths.
 */
const otherContents = (a: MedicineReading, b: MedicineReading) => {
  if (!a.composition || !b.composition || a.compositionUncertain || b.compositionUncertain) return false;
  const labels = [a.composition, b.composition];
  if ([a, b].every((r) => numberIsStrength(printedName(r), labels))) return false;
  const [x, y] = [a, b].map((r) => `${printedName(r)} (${r.composition})`);
  return productDifference(x, y) === "strength";
};
/** The same name with a digit read differently: "260 mg", hard to read, beside a clear "250 mg". */
function digitSlip(a: string, b: string) {
  const [x, y] = [a, b].map((name): string[] => name.match(/\d+(?:\.\d+)?/g) ?? []);
  const slips = x.map((n, i) => (n.length === y[i]?.length ? [...n].filter((c, at) => c !== y[i][at]).length : 2));
  return x.length > 0 && x.length === y.length && slips.every((n) => n <= 1);
}
/** What a clear photo says, for a pack's name that was hard to read and is that but for a digit. */
export function clearName(r: MedicineReading, readings: MedicineReading[]): string | undefined {
  const says = (c: MedicineReading) =>
    productDifference(printedName(r), c.name!) === "strength" && digitSlip(printedName(r), c.name!);
  return r.pack && r.uncertain ? readings.find((c) => c.pack && c.name && !c.uncertain && says(c))?.name : undefined;
}
/**
 * The product each photo shows, by number, when the packs of one medicine are of several products. A name that fits two
 * of them ("Dolo") tells nothing, and neither does one that was hard to read and is a clear one with a digit changed.
 * Empty when every photo may show the same product.
 */
function productsOf(readings: MedicineReading[]): Map<MedicineReading, number> {
  const named = readings.filter((r) => r.pack && printedName(r));
  const read = named.filter((r) => !clearName(r, named));
  // Most photos of one medicine print the same few names: each of those is compared once, not each photo with each.
  const printed = (r: MedicineReading) => JSON.stringify([printedName(r), r.composition, r.compositionUncertain]);
  const names = [...new Map(read.map((r) => [printed(r), r])).values()];
  // Labels with other ingredients on photos of one batch number: one of them was read wrongly.
  const batches = new Map<string, Set<string>>();
  for (const r of read)
    if (r.batch) batches.set(printed(r), (batches.get(printed(r)) ?? new Set()).add(packCode(r.batch)));
  const oneBatch = (a: MedicineReading, b: MedicineReading) =>
    [...(batches.get(printed(a)) ?? [])].some((batch) => batches.get(printed(b))?.has(batch));
  const twoProducts = (a: MedicineReading, b: MedicineReading) =>
    twoNames(a, b) || ((twoBrands(a, b) || otherLabel(a, b) || otherContents(a, b)) && !oneBatch(a, b));
  const differing = names.filter((r) => names.some((o) => twoProducts(r, o)));
  const fitsTwo = (r: MedicineReading) => {
    const fitting = differing.filter((o) => !twoProducts(r, o));
    return fitting.some((a) => fitting.some((b) => twoProducts(a, b)));
  };
  const products: MedicineReading[][] = [];
  for (const r of differing.filter((r) => !fitsTwo(r))) {
    const same = products.find((group) => !group.some((o) => twoProducts(r, o)));
    if (same) same.push(r);
    else products.push([r]);
  }
  if (products.length < 2) return new Map();
  const product = new Map(products.flatMap((group, i) => group.map((r) => [printed(r), i] as const)));
  return new Map(read.flatMap((r) => (product.has(printed(r)) ? [[r, product.get(printed(r))!] as const] : [])));
}

/**
 * The packs of one medicine: the front, the back and the strip of one pack are one entry, two bought packs are two. So
 * are photos of one batch number that name two products: only the reporter can say which of them was taken.
 */
export function groupPacks(readings: MedicineReading[]): MedicinePack[] {
  type Draft = MedicinePack & { unsure?: boolean; makers: string[]; dates: Dated[]; of?: number };
  const products = productsOf(readings);
  const packs: Draft[] = [];
  const photo = (r: MedicineReading) => `${r.documentId}:${r.page}`;
  const date = (pack: Draft, shown: Dated) => {
    const same = pack.dates.find((d) => d.value === shown.value);
    if (!same) return void pack.dates.push({ ...shown });
    same.unsure &&= shown.unsure;
    same.seen += shown.seen;
  };
  const add = (pack: Draft, r: MedicineReading) => {
    pack.name ??= r.uncertain ? undefined : r.name;
    pack.of ??= products.get(r);
    if (r.expiry) date(pack, { value: r.expiry, unsure: Boolean(r.expiryUncertain), seen: 1 });
    if (r.manufacturer) pack.makers.push(r.manufacturer);
    if (!pack.photos.includes(photo(r))) pack.photos.push(photo(r));
  };
  const start = (r: MedicineReading, batch?: string) => {
    const pack: Draft = { batch, unsure: r.batchUncertain, makers: [], dates: [], photos: [] };
    add(pack, r);
    packs.push(pack);
  };
  const shown = readings.filter((r) => r.pack && (r.batch || r.expiry || r.manufacturer || products.has(r)));
  const another = (p: Draft, r: MedicineReading) => p.of !== undefined && products.has(r) && p.of !== products.get(r);
  const sameBatch = (p: { batch?: string }, r: MedicineReading) =>
    Boolean(p.batch && r.batch) && packCode(p.batch!) === packCode(r.batch!);
  // The back of either: its batch number is on photos of two products, and it does not say which it is.
  const ofEither = (r: MedicineReading) =>
    !products.has(r) && new Set(shown.flatMap((o) => (sameBatch(o, r) ? (products.get(o) ?? []) : []))).size > 1;
  for (const r of shown.filter((r) => r.batch && !ofEither(r))) {
    const same = packs.find((p) => sameBatch(p, r) && !another(p, r));
    if (!same) {
      start(r, r.batch);
      continue;
    }
    same.unsure &&= r.batchUncertain;
    add(same, r);
  }
  // Only now one character read two ways, so that the order of the photos changes nothing: the clear reading first, then
  // the one most photos show. Three numbers in a row ("AX001", "AX002", "AX003") are three packs, not one misread twice:
  // joined, one of them would be lost.
  packs.sort((a, b) => Number(Boolean(a.unsure)) - Number(Boolean(b.unsure)) || b.photos.length - a.photos.length);
  // Two makers are two packs: joined, the batch of one would stand beside the maker of the other.
  const rivals = (a: Draft, b: Draft) =>
    (a.of !== undefined && b.of !== undefined && a.of !== b.of) ||
    (a.makers.length > 0 && b.makers.length > 0 && a.makers.every((x) => b.makers.every((y) => otherMaker(x, y))));
  const near = (a: Draft, b: Draft) =>
    a !== b &&
    a.dates.some((x) => b.dates.some((y) => sameExpiry(x.value, y.value))) &&
    !rivals(a, b) &&
    [a.batch, a.alternative].some((batch) => batch && oneApart(packCode(batch), packCode(b.batch!)));
  const alike = (a: Draft, b: Draft) => Boolean(a.unsure) === Boolean(b.unsure);
  const single = shown.filter((r) => !r.batch);
  const dated = (p: Draft, r: MedicineReading) => !p.dates.length || p.dates.some((d) => sameExpiry(d.value, r.expiry));
  const fits = (p: Draft, r: MedicineReading) =>
    dated(p, r) &&
    !another(p, r) &&
    !(
      products.size &&
      r.manufacturer &&
      p.makers.length &&
      p.makers.every((maker) => otherMaker(maker, r.manufacturer!))
    );
  const mayShow = (p: Draft, r: MedicineReading) =>
    fits(p, r) &&
    (!r.batch || [p.batch, p.alternative].some((batch) => batch && oneApart(packCode(batch), packCode(r.batch!))));
  // A back that photos of two products fit is none of theirs until the reporter says so.
  const ofTwo = (p: Draft) =>
    p.of === undefined && new Set([...products].flatMap(([r, of]) => (mayShow(p, r) ? of : []))).size > 1;
  const neighbours = new Map(packs.map((p) => [p, packs.filter((o) => alike(p, o) && near(p, o))]));
  const unclear = packs.filter((p) => p.unsure);
  for (let i = 1; i < packs.length; i++) {
    const other = packs[i];
    const fitting = packs.slice(0, i).filter((p) => near(p, other));
    const clearer = fitting.filter((p) => !alike(p, other));
    const [pack, ...more] = clearer.length ? clearer : fitting;
    if (!pack || more.length) continue;
    if (!clearer.length && [pack, other].some((p) => neighbours.get(p)!.length > 1)) continue;
    if (clearer.length && unclear.some((o) => near(pack, o) && rivals(o, other))) continue;
    if (ofTwo(pack) || ofTwo(other)) continue;
    // A clear photo settles what an unclear one could not.
    if (!clearer.length) pack.alternative = other.batch;
    pack.name ??= other.name;
    pack.of ??= other.of;
    pack.makers.push(...other.makers);
    for (const shownDate of other.dates) date(pack, shownDate);
    pack.photos.push(...other.photos.filter((shownOn) => !pack.photos.includes(shownOn)));
    packs.splice(i--, 1);
  }
  for (const r of shown.filter((r) => r.batch && ofEither(r))) {
    const here = packs.filter((p) => sameBatch(p, r));
    const byMaker = here.filter((p) => r.manufacturer && p.makers.some((maker) => !otherMaker(maker, r.manufacturer!)));
    for (const pack of byMaker.length ? byMaker : here) add(pack, r);
  }
  const unclaimed = new Set(packs.filter(ofTwo));
  const open = (p: Draft, r: MedicineReading) => fits(p, r) && !(products.has(r) && unclaimed.has(p));
  // Two dates (or two makers) that could both be of this one pack: neither is, until the reporter says so.
  const contested = (p: Draft, r: MedicineReading) =>
    single.some(
      (o) =>
        ((!p.dates.length && r.expiry && o.expiry && !sameExpiry(o.expiry, r.expiry)) ||
          (!p.makers.length && r.manufacturer && o.manufacturer && otherMaker(o.manufacturer, r.manufacturer))) &&
        packs.every((q) => (q === p ? open(q, o) : !open(q, o) || q.photos.includes(photo(o)))),
    );
  const place = (r: MedicineReading, fitting: Draft[]) => {
    const own = fitting.filter((p) => products.has(r) && p.of === products.get(r));
    // A front that fits two backs is a pack of its own, or its product would be shown nowhere.
    if (!fitting.length || (products.has(r) && !own.length && fitting.length > 1)) start(r);
    // An expiry that fits two packs, or a maker alone, says nothing new.
    else if (fitting.length === 1 || own.length === 1) add(own[0] ?? fitting[0], r);
  };
  if (!products.size)
    for (const r of single)
      place(
        r,
        packs.filter((p) => dated(p, r)),
      );
  // With two products the order of the photos must not decide whose a back is. The fronts that tell their product come
  // first, then the backs, each time the photos that show most; those that show equally much are all judged before the
  // first of them is placed.
  const shows = (r: MedicineReading) => (products.has(r) ? 4 : 0) + (r.expiry ? 2 : 0) + (r.manufacturer ? 1 : 0);
  for (let much = products.size ? 7 : 0; much > 0; much--) {
    const judged = single
      .filter((r) => shows(r) === much)
      .map((r) => ({ r, fitting: packs.filter((p) => open(p, r) && !contested(p, r)) }));
    const before = packs.length;
    for (const { r, fitting } of judged)
      place(r, fitting.length ? fitting : packs.slice(before).filter((p) => open(p, r)));
  }
  const nameOnly = (of: number) => {
    const names = [...products].flatMap(([r, i]) => (i === of ? [r] : []));
    const clear = names.filter((r) => !r.uncertain);
    return bestMedicineName((clear.length ? clear : names).map(printedName));
  };
  const productName = (of: number) => {
    const name = nameOnly(of);
    // "Zorvix 10" twice, with other ingredients: only what is in them tells the two apart.
    const twin = [...new Set(products.values())].some(
      (o) => o !== of && productDifference(name, nameOnly(o)) === null && headOf(name) === headOf(nameOnly(o)),
    );
    const contents = [...products].find(([r, i]) => i === of && r.composition && !r.compositionUncertain)?.[0]
      .composition;
    return twin && contents && !says(name, contents) ? nameForForm(`${name} (${contents})`) : name;
  };
  return packs.map((p) => {
    const [expiry, ...otherExpiries] = expiries(p.dates);
    const [manufacturer, ...otherManufacturers] = companies(p.makers);
    return {
      ...(p.name ? { name: p.name } : {}),
      ...(p.batch ? { batch: p.batch } : {}),
      ...(p.alternative ? { alternative: p.alternative } : {}),
      ...(expiry ? { expiry } : {}),
      ...(otherExpiries.length ? { otherExpiries } : {}),
      ...(manufacturer ? { manufacturer } : {}),
      ...(otherManufacturers.length ? { otherManufacturers } : {}),
      ...(p.of !== undefined ? { product: productName(p.of) } : {}),
      photos: p.photos,
    };
  });
}

/**
 * The packs of the product that was named, when the photos show packs of several. The first name that tells which one
 * decides; all the packs when none does. "Metformin 500" leaves open whether it was the XR, unless a pack says just that.
 */
export function packsNamed<T extends Pick<MedicinePack, "product">>(packs: T[], names: string[]): T[] {
  const another = (product: string, name: string) => {
    const difference = productDifference(product, name);
    return difference === "kind" && !tellsKind(name) ? strengthDifference(product, name) : difference !== null;
  };
  const of = (name: string) => {
    const exactly = packs.filter((p) => p.product && sameWording(p.product, name));
    if (exactly.length) return exactly;
    const fitting = packs.filter((p) => p.product && !another(p.product, name));
    // "Zorvix 40 mg" is the pack that says "Zorvix 40", not the one of "Velpran 40" with the same contents. "Tab.
    // Metformin 500" still may be the XR.
    const its = fitting.find((p) => namesProduct(name, p.product!))?.product;
    const mayBe = (product: string) => namesProduct(name, product) || productDifference(product, its!) === "kind";
    return its ? fitting.filter((p) => mayBe(p.product!)) : fitting;
  };
  return (
    names
      .filter((name) => name.trim())
      .map(of)
      .find((some) => some.length > 0 && some.length < packs.length) ?? packs
  );
}
/** The entry has the name of this product. It may tell more: "Velpran 40 mg", "Velpran 40 (Telmisartan 40 mg)". */
export const namesProduct = (entry: string, product: string) =>
  [entry, entry.replace(/\s*\([^()]*\)\s*$/, "")].some((name) => oneProduct({ name }, { name: product }));
/** The packs of the product with exactly this name, when the photos show packs of others too. */
export function packsCalled<T extends Pick<MedicinePack, "product">>(packs: T[], name: string): T[] {
  const its = packs.filter((p) => p.product && namesProduct(name, p.product));
  return its.length < packs.length ? its : [];
}
const showsExpiry = (p: MedicinePack) => [p.expiry, ...(p.otherExpiries ?? [])].filter((d) => d !== undefined);
/**
 * The packs that may still be the one taken after what the reporter said of it. One when that tells; a batch number
 * that is on packs of two products does not. A date that is on none of the packs with that batch number contradicts it,
 * and does not make it another pack.
 */
export function packsLeft(
  packs: MedicinePack[],
  said: { names: string[]; batch?: string; expiry?: string },
): MedicinePack[] {
  const named = packsNamed(packs, said.names);
  if (!said.batch && !said.expiry) return named;
  const numbered = named.filter(
    (p) => !said.batch || [p.batch, p.alternative].some((b) => b && packCode(b) === packCode(said.batch!)),
  );
  const dated = numbered.filter((p) => !said.expiry || showsExpiry(p).some((d) => sameExpiry(d, said.expiry)));
  const fitting = dated.length || !said.batch ? dated : numbered;
  return new Set(fitting.flatMap((p) => p.product ?? [])).size > 1 ? fitting : fitting.slice(0, 1);
}
/**
 * The pack whose details the report holds or, before that, the one the photos say most about. When the packs are of
 * several products, it is one of the first name that tells which. Of `packs`, which may be fewer than the photos show:
 * then what the report holds can be the details of another one.
 */
export function choosePack(
  packs: MedicinePack[],
  current: { batch: string; expiry: string; names?: string[] },
  all: MedicinePack[] = packs,
): MedicinePack | null {
  const inReport = (some: MedicinePack[]) =>
    current.batch
      ? some.find((p) => Boolean(p.batch) && packCode(p.batch!) === packCode(current.batch))
      : (some.find((p) => showsExpiry(p).includes(current.expiry)) ??
        some.find((p) => showsExpiry(p).some((d) => sameExpiry(d, current.expiry))));
  const those = packsNamed(packs, current.names ?? []);
  if (current.batch || current.expiry) {
    const held = inReport(those);
    if (held || those.length === all.length || !inReport(all)) return held ?? null;
  }
  const told = (p: MedicinePack) => [p.batch, p.expiry, p.manufacturer, p.name].filter(Boolean).length;
  return those.reduce<MedicinePack | null>((best, p) => (!best || told(p) >= told(best) ? p : best), null);
}

/**
 * The brand the packs show: of several spellings the one most photos agree on, then the one printed beside its
 * composition (the front of the box). Packs of different brands of one medicine ("Crocin", "Dolo") are not spellings
 * of each other: there the pack in the report decides. So it does for two packs that are two products of one medicine
 * ("Dolo 500" and "Dolo 650", "Metformin" and "Metformin XR"), but never for two photos of one pack: a strip read
 * without its "XR" is still the box that says it. A side that only says what is in it, "Paracetamol Tablets IP 500 mg",
 * is no other brand than the one on the front, unless it is on a pack of its own.
 */
export function brandOnPacks(
  readings: MedicineReading[],
  chosen: MedicinePack | null,
): { brand?: string; several: boolean } {
  const packs = readings.filter((r) => r.pack && r.name);
  const clear = packs.filter((r) => !r.uncertain);
  const photo = (r: MedicineReading) => `${r.documentId}:${r.page}`;
  const inChosen = (r: MedicineReading) => Boolean(chosen?.photos.includes(photo(r)));
  const packed = chosen ? groupPacks(readings) : [];
  const packsOf = (r: MedicineReading) => packed.filter((p) => p.photos.includes(photo(r)));
  const onlyContents = (r: MedicineReading) => isRecognised(r.name!) && !brandsOf(r.name!).length;
  /** A side without a brand, and the front that has one: of one box, as far as the photos tell. */
  const sideOf = (r: MedicineReading, front: MedicineReading) => {
    if (!onlyContents(r) || onlyContents(front)) return false;
    const [side, its] = [packsOf(r), packsOf(front)];
    return !side.length || !its.length || side.some((p) => its.includes(p));
  };
  const read = clear.length ? clear : packs;
  const pool = read.filter((r) => !read.some((front) => sideOf(r, front)));
  const otherPacks = new Set(packed.flatMap((p) => p.photos).filter((shown) => !chosen!.photos.includes(shown)));
  const several =
    // Also when neither brand is on the app's list: the photos show packs of two products.
    (Boolean(chosen?.product) && packed.some((p) => p.product && p.product !== chosen!.product)) ||
    clear.some((r) =>
      clear.some((o) => {
        const [x, y] = [firstWord(r.name!), firstWord(o.name!)];
        return (
          x !== y &&
          isRecognised(r.name!) &&
          isRecognised(o.name!) &&
          slipDistance(x, y) > 2 &&
          !sideOf(r, o) &&
          !sideOf(o, r)
        );
      }),
    ) ||
    clear.some(
      (r) => inChosen(r) && clear.some((o) => otherPacks.has(photo(o)) && differentProducts(r.name!, o.name!)),
    );
  const score = (r: MedicineReading) => {
    const inChosen = chosen?.photos.includes(photo(r)) ? 1 : 0;
    const agree = pool.filter((o) => o.name!.toLowerCase() === r.name!.toLowerCase()).length;
    return several ? inChosen * 100 + agree : agree * 10 + (r.composition ? 2 : 0) + inChosen;
  };
  const best = pool.reduce<MedicineReading | null>((b, r) => (!b || score(r) > score(b) ? r : b), null);
  return { brand: best?.name, several };
}

const wordsOf = (text: string) => text.toLowerCase().match(/[a-z]{3,}/g) ?? [];
/** The text already says this name, allowing for one slip in a long word ("Amoxycillin", "Amoxicillin"). */
function says(text: string, name: string) {
  const [first] = wordsOf(correctMedicineSpelling(name).name);
  if (!first) return true;
  return [...wordsOf(text), ...wordsOf(correctMedicineSpelling(text).name)].some(
    (word) => word === first || (Math.min(word.length, first.length) >= 6 && slipDistance(word, first) <= 1),
  );
}

/**
 * What a medicine is called in the report. The prescription is mostly typed, so its name is used as it is written
 * there, and the pack adds what it does not say: "Flutifer Nasal spray (Fluticasone Furoate Nasal Spray IP 27.5 mcg)".
 * A medicine that is not on the prescription is named from its own pack: "Brand (composition)".
 */
export function reportName(from: {
  /** The name as clearly written on the prescription. */
  prescribed?: string;
  /** The name in the report now. */
  written: string;
  brand?: string;
  composition?: string;
  /** Other clear wordings of the name, which may add its strength. */
  others?: string[];
  /** The photos show packs of several brands of this medicine, and this is the brand of the chosen one. */
  severalBrands?: boolean;
}): string {
  const { prescribed, brand, composition } = from;
  let base = (prescribed || (brand && (composition || from.severalBrands) ? brand : from.written)).trim();
  if (prescribed && !strengthOf(base))
    base =
      (from.others ?? []).find((o) => strengthOf(o) && o.toLowerCase().startsWith(`${base.toLowerCase()} `))?.trim() ??
      base;
  // A name that is no known medicine and stands alone is more likely a misreading than another brand.
  const trusted = brand && (isRecognised(brand) || composition) && !looksAlike(base, brand);
  const inBrackets = [
    brand && trusted && !says(base, brand) && !(composition && says(composition, brand)) ? brand.trim() : "",
    composition && !says(base, composition) ? composition.trim() : "",
  ].filter(Boolean);
  return nameForForm(inBrackets.length ? `${base} (${inBrackets.join(", ")})` : base);
}

type Row = Record<string, unknown> & { id?: string; name: string; unknownFields: string[] };
const NOT_COMPARED = new Set(["id", "name", "unknownFields", "ongoing", "usedToTreatReaction"]);
const textOf = (value: unknown) =>
  typeof value === "string"
    ? value.trim()
    : value && typeof value === "object" && "value" in value
      ? String((value as { value: unknown }).value ?? "").trim()
      : "";

export interface MergedRow {
  key: string;
  kept: string;
  dropped: string;
  keptId?: string;
  droppedId?: string;
  /** Details of the dropped entry that the kept one has differently (only when the reporter said they are one). */
  lost: { field: string; value: string }[];
}
/**
 * Two names worded the same but for slips in the spelling of a word ("Amoxycillin 500 mg", "Amoxicillin 500 mg"). Every
 * number, unit and sign / + % must be the same and in the same order ("120 mg/5 mL" is not "120 mg/mL", "5% Dextrose"
 * not "25% Dextrose"), and a brand is not the generic name ("Crocin 500 mg" is not "Paracetamol 500 mg").
 */
export function sameWording(a: string, b: string) {
  // Letters of any script ("µg" is not "g"), numbers with their decimal point (".5" is not "5") and every sign but
  // the separators , ; ( ) [ ] and a full stop outside a number ("5-10 mg" is not "5 10 mg", "1:1000" not "1 1000").
  const words = (name: string) =>
    name
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}+|\d*\.\d+|\d+|[^\s\p{L}\d.,;()[\]]/gu) ?? [];
  const [x, y] = [words(a), words(b)];
  // The two entries already name one medicine, so a slip is measured as in looksAlike, recognised spellings included.
  const slip = (v: string, w: string) => {
    const length = Math.min(v.length, w.length);
    return /^\p{L}+$/u.test(v) && /^\p{L}+$/u.test(w) && length >= 5 && slipDistance(v, w) <= (length >= 7 ? 2 : 1);
  };
  return x.length === y.length && x.every((w, i) => w === y[i] || slip(w, y[i]));
}

/**
 * Two entries of one medicine become one: the kept one takes what only the other says. Entries that contradict each
 * other (another dose, strength, salt, form, brand or batch) stay, unless the reporter said they are the same medicine; so do a medicine
 * taken before the reaction and the same one given to treat it. Two entries kept apart on purpose (`apart`: both typed
 * by the reporter, or two lines of one prescription) become one only when they are the same entry twice: nothing the
 * assistant reads may join what the reporter or the prescriber kept apart.
 */
export function mergeDuplicateRows(
  values: CaseFormValues,
  keyOf: (name: string) => string,
  confirmed: (key: string) => boolean,
  same: (field: string, a: string, b: string) => boolean,
  apart: (a: { id?: string }, b: { id?: string }) => boolean = () => false,
): MergedRow[] {
  const merged: MergedRow[] = [];
  const kept = new Map<string, Row[]>();
  const listOf = new Map<Row, string>();
  const approx = (value: unknown) =>
    Boolean(value && typeof value === "object" && (value as { approx?: unknown }).approx);
  const unknown = (row: Row) => [...new Set(row.unknownFields ?? [])].sort().join("|");
  for (const list of ["suspectedMedicines", "concomitantProducts"] as const) {
    const rows = values[list] as unknown as Row[];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row.name.trim()) continue;
      const key = keyOf(row.name);
      const earlier = kept.get(key) ?? [];
      const target = earlier.find((other) => {
        if (Boolean(other.usedToTreatReaction) !== Boolean(row.usedToTreatReaction)) return false;
        if (confirmed(key)) return true;
        if (apart(other, row))
          return (
            listOf.get(other) === list &&
            !differentProducts(other.name, row.name) &&
            sameWording(other.name, row.name) &&
            Boolean(other.ongoing) === Boolean(row.ongoing) &&
            unknown(other) === unknown(row) &&
            Object.keys(row).every((field) => {
              if (NOT_COMPARED.has(field) || !(field in other)) return true;
              if (approx(other[field]) !== approx(row[field])) return false;
              const [a, b] = [textOf(other[field]), textOf(row[field])];
              return a === b || (Boolean(a) && Boolean(b) && same(field, a, b));
            })
          );
        if (differentProducts(other.name, row.name)) return false;
        if ((other.ongoing && textOf(row.stopDate)) || (row.ongoing && textOf(other.stopDate))) return false;
        return Object.keys(row).every((field) => {
          if (NOT_COMPARED.has(field) || !(field in other)) return true;
          const [a, b] = [textOf(other[field]), textOf(row[field])];
          return !a || !b || same(field, a, b);
        });
      });
      if (!target) {
        listOf.set(row, list);
        kept.set(key, [...earlier, row]);
        continue;
      }
      const lost: MergedRow["lost"] = [];
      for (const field of Object.keys(row)) {
        if (NOT_COMPARED.has(field) || !(field in target)) continue;
        const [a, b] = [textOf(target[field]), textOf(row[field])];
        if (b && !a) target[field] = row[field];
        else if (b && !same(field, a, b)) lost.push({ field, value: b });
      }
      if (row.ongoing && !textOf(target.stopDate)) target.ongoing = true;
      target.unknownFields = target.unknownFields.filter((field) => !textOf(target[field]));
      merged.push({ key, kept: target.name, dropped: row.name, keptId: target.id, droppedId: row.id, lost });
      rows.splice(i--, 1);
    }
  }
  return merged;
}
