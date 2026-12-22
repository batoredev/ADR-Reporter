// One medicine is photographed several times: the prescription, the front of the box, its back, the strip. These rules
// decide which photos show the same medicine, which show the same pack, and what the medicine is called in the report.
// Nothing here guesses: a name or a pack that could be two things is put to the reporter as one question.

import type { CaseFormValues } from "./case-form";
import { BRAND_NAMES, GENERIC_NAMES, PHRASES } from "./drug-names";
import {
  compareMedicines,
  correctMedicineSpelling,
  differentProducts,
  medicineKey,
  slipDistance,
  strengthOf,
} from "./medicines";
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
  batch?: string;
  batchUncertain?: boolean;
  expiry?: string;
  manufacturer?: string;
}

/** One pack, put together from all the photos of it. */
export interface MedicinePack {
  name?: string;
  batch?: string;
  /** The other reading of the batch number, when two photos of the pack differ by one character. */
  alternative?: string;
  expiry?: string;
  manufacturer?: string;
  /** The photos that show this pack ("document id:page"). */
  photos: string[];
}

/** Everything the photos say about one medicine, saved once with the conversation. */
export interface MedicineRecord {
  /** The name the app gave it in the report, so that a name changed by hand is noticed and kept. */
  name: string;
  /** The reporter changed the name in the form: it is never rewritten. */
  edited?: boolean;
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

/**
 * Photos with the same batch number show the same pack, whatever the names on them were read as ("Flutifer" on the box,
 * "Flutiler" on the strip). `join` pairs are one medicine, written [name, name to use]. Where both names are real
 * medicines, one photo was misread and nobody but the reporter knows which: those are in `ask`.
 */
export function joinByBatch(readings: Omit<MedicineReading, "key">[], prescribed: string[]) {
  const join: [string, string][] = [];
  const ask: [string, string][] = [];
  const named = readings.filter((r) => r.pack && r.name && telling(r.batch));
  const onPrescription = (name: string) => prescribed.some((p) => ["SAME", "TYPO"].includes(compareMedicines(p, name)));
  const trust = (r: (typeof named)[number]) =>
    (onPrescription(r.name!) ? 4 : 0) + (isRecognised(r.name!) ? 2 : 0) + (r.uncertain ? 0 : 1);
  named.forEach((a, i) => {
    for (const b of named.slice(i + 1)) {
      if (telling(a.batch) !== telling(b.batch) || !sameExpiry(a.expiry, b.expiry)) continue;
      if (a.documentId === b.documentId && a.page === b.page) continue;
      if (["SAME", "TYPO"].includes(compareMedicines(a.name!, b.name!))) continue;
      if (isRecognised(a.name!) && isRecognised(b.name!)) ask.push([a.name!, b.name!]);
      else join.push(trust(b) > trust(a) ? [a.name!, b.name!] : [b.name!, a.name!]);
    }
  });
  return { join, ask };
}

/** The packs of one medicine: the front, the back and the strip of one pack are one entry, two bought packs are two. */
export function groupPacks(readings: MedicineReading[]): MedicinePack[] {
  type Draft = MedicinePack & { unsure?: boolean };
  const packs: Draft[] = [];
  const photo = (r: MedicineReading) => `${r.documentId}:${r.page}`;
  const add = (pack: Draft, r: MedicineReading) => {
    pack.name ??= r.uncertain ? undefined : r.name;
    pack.expiry ??= r.expiry;
    pack.manufacturer ??= r.manufacturer;
    if (!pack.photos.includes(photo(r))) pack.photos.push(photo(r));
  };
  const start = (r: MedicineReading, batch?: string) => {
    const pack: Draft = { batch, unsure: r.batchUncertain, photos: [] };
    add(pack, r);
    packs.push(pack);
  };
  const shown = readings.filter((r) => r.pack && (r.batch || r.expiry || r.manufacturer));
  for (const r of shown.filter((r) => r.batch)) {
    const code = packCode(r.batch!);
    const same = packs.find((p) => packCode(p.batch!) === code);
    const pack =
      same ??
      packs.find((p) => oneApart(packCode(p.batch!), code) && p.expiry && r.expiry && sameExpiry(p.expiry, r.expiry));
    if (!pack) {
      start(r, r.batch);
      continue;
    }
    if (same) same.unsure &&= r.batchUncertain;
    else if (pack.unsure && !r.batchUncertain) {
      // The clear photo settles what the unclear one could not.
      pack.batch = r.batch;
      pack.unsure = false;
      pack.alternative = undefined;
    } else if (Boolean(pack.unsure) === Boolean(r.batchUncertain)) pack.alternative ??= r.batch;
    add(pack, r);
  }
  for (const r of shown.filter((r) => !r.batch)) {
    const fitting = packs.filter((p) => sameExpiry(p.expiry, r.expiry));
    if (!fitting.length) start(r);
    // An expiry that fits two packs, or a maker alone, says nothing new.
    else if (fitting.length === 1) add(fitting[0], r);
  }
  return packs.map((p) => ({
    ...(p.name ? { name: p.name } : {}),
    ...(p.batch ? { batch: p.batch } : {}),
    ...(p.alternative ? { alternative: p.alternative } : {}),
    ...(p.expiry ? { expiry: p.expiry } : {}),
    ...(p.manufacturer ? { manufacturer: p.manufacturer } : {}),
    photos: p.photos,
  }));
}

/** The pack whose details the report holds or, before that, the one the photos say most about. */
export function choosePack(packs: MedicinePack[], current: { batch: string; expiry: string }): MedicinePack | null {
  if (current.batch || current.expiry)
    return (
      packs.find((p) =>
        current.batch
          ? Boolean(p.batch) && packCode(p.batch!) === packCode(current.batch)
          : p.expiry === current.expiry,
      ) ?? null
    );
  const told = (p: MedicinePack) => [p.batch, p.expiry, p.manufacturer, p.name].filter(Boolean).length;
  return packs.reduce<MedicinePack | null>((best, p) => (!best || told(p) >= told(best) ? p : best), null);
}

/**
 * The brand the packs show: of several spellings the one most photos agree on, then the one printed beside its
 * composition (the front of the box). Packs of different brands of one medicine ("Crocin", "Dolo") are not spellings
 * of each other: there the pack in the report decides. So it does for two packs that are two products of one medicine
 * ("Dolo 500" and "Dolo 650", "Metformin" and "Metformin XR"), but never for two photos of one pack: a strip read
 * without its "XR" is still the box that says it.
 */
export function brandOnPacks(
  readings: MedicineReading[],
  chosen: MedicinePack | null,
): { brand?: string; several: boolean } {
  const packs = readings.filter((r) => r.pack && r.name);
  const clear = packs.filter((r) => !r.uncertain);
  const pool = clear.length ? clear : packs;
  const photo = (r: MedicineReading) => `${r.documentId}:${r.page}`;
  const inChosen = (r: MedicineReading) => Boolean(chosen?.photos.includes(photo(r)));
  const otherPacks = new Set(
    chosen
      ? groupPacks(readings)
          .filter((p) => !p.photos.some((shown) => chosen.photos.includes(shown)))
          .flatMap((p) => p.photos)
      : [],
  );
  const several =
    clear.some((r) =>
      clear.some((o) => {
        const [x, y] = [firstWord(r.name!), firstWord(o.name!)];
        return x !== y && isRecognised(r.name!) && isRecognised(o.name!) && slipDistance(x, y) > 2;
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
  return (inBrackets.length ? `${base} (${inBrackets.join(", ")})` : base).slice(0, 200);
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
