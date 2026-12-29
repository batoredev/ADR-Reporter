import type { CaseFormValues } from "./case-form";
import { medicineKey, otherBrand, strengthDifference } from "./medicines";
import {
  namesProduct,
  oneApart,
  packCode,
  packsCalled,
  sameExpiry,
  sameWording,
  type MedicinePack,
} from "./pack-groups";
import { displayValue, expiriesOf, medicineDisplayName, recordOf, type ChatState } from "./report-chat";

type Row = Pick<
  CaseFormValues["suspectedMedicines"][number],
  "id" | "name" | "batchLot" | "expiryDate" | "manufacturer"
>;
const DETAILS = { batchLot: "batch number", expiryDate: "expiry date", manufacturer: "manufacturer" } as const;
export type PackDetail = keyof typeof DETAILS;
const valueOf = (row: Row, field: PackDetail) => (field === "expiryDate" ? row.expiryDate.value : row[field]).trim();
/** The pack shows this detail of the row. */
function shows(pack: MedicinePack, row: Row, field: PackDetail) {
  const value = valueOf(row, field);
  if (!value) return false;
  if (field === "batchLot") return [pack.batch, pack.alternative].some((b) => b && packCode(b) === packCode(value));
  if (field === "expiryDate") return expiriesOf(pack).some((d) => sameExpiry(d, value));
  return [pack.manufacturer, ...(pack.otherManufacturers ?? [])].some((m) => m?.toLowerCase() === value.toLowerCase());
}
const listed = (row: Row, fields: PackDetail[]) => {
  const all = fields.map((f) => `${DETAILS[f]} ${displayValue(f, valueOf(row, f))}`);
  const text = all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0];
  return text[0].toUpperCase() + text.slice(1);
};

/** Where the app took the details of the suspected medicines from: the photo, or null for an answer in the chat. */
export type DetailSources = Map<string, string | null>;
export const detailPath = (row: Pick<Row, "id">, field: PackDetail) => `suspectedMedicines.${row.id}.${field}`;

/** Details of a medicine that only the photo of another product's pack shows: it was renamed since they were read. */
export interface OtherPackDetails {
  row: Row;
  index: number;
  product: string;
  fields: PackDetail[];
  /** No other entry has the name of its pack: the chat reads in the details of that one when it is opened. */
  readIn: boolean;
  /** Its pack belongs to its entry already. */
  placed: boolean;
  /** Another box of the same product: what was typed in the report that is not on that box. */
  typed?: string;
  /** Only pointed out: it may well be right, a batch number that was misread and corrected by hand. */
  kept?: boolean;
}
type Known = Pick<ChatState, "medicines" | "entities" | "pairs" | "unplaced">;
const renamed = (record: { name: string; edited?: boolean }, row: Row) =>
  Boolean(record.edited) || record.name.trim() !== row.name.trim();
const printedOn = (p: MedicinePack) => p.product ?? p.name;
/**
 * Of several boxes of one product, what was typed in the form says which one it was, or else the batch number does.
 * What the app filled in stays beside it only when that box shows it too: each detail alone may be on some box, and
 * all of them together on none. A box on which the typed one was not read contradicts nothing.
 */
function ofAnotherBox(row: Row, own: MedicinePack[], sources: DetailSources) {
  // From a photo, or null: said in the chat, or filled in with the pack that was chosen there.
  const source = (field: PackDetail) => sources.get(detailPath(row, field));
  const filled = (field: PackDetail) => source(field) !== undefined;
  const inForm = (["batchLot", "expiryDate"] as const).find((f) => valueOf(row, f) && !filled(f));
  const typed = inForm ?? "batchLot";
  if (!valueOf(row, typed)) return [];
  const tells = (p: MedicinePack, field: PackDetail) =>
    Boolean(field === "batchLot" ? p.batch : field === "expiryDate" ? expiriesOf(p).length : p.manufacturer);
  const known = own.some((p) => shows(p, row, typed));
  // A batch number from the photo of another product: that is told apart by its name.
  if (!inForm && !known && source("batchLot")) return [];
  const code = packCode(row.batchLot);
  const batches = new Set(own.flatMap((p) => (p.batch ? [packCode(p.batch)] : [])));
  const found = (Object.keys(DETAILS) as PackDetail[]).flatMap((field) => {
    if (field === typed || !valueOf(row, field)) return [];
    const showing = own.filter((p) => shows(p, row, field));
    if (!showing.length || showing.some((p) => !tells(p, typed) || shows(p, row, typed))) return [];
    // On every box of it, so on this one too.
    if (!known && own.length > 1 && own.every((p) => !tells(p, field) || shows(p, row, field))) return [];
    // A date that is on no photo is one corrected by hand: the batch number stands.
    if (!known && typed === "expiryDate") return [];
    const corrected = showing.some((p) => p.batch && oneApart(packCode(p.batch), code));
    const kept = !filled(field) || (!inForm && known && !source(field)) || (!known && (batches.size < 2 || corrected));
    return kept && field === "manufacturer" ? [] : [{ field, kept, pack: showing[0] }];
  });
  return [false, true].flatMap((kept) => {
    const those = found.filter((f) => f.kept === kept);
    if (!those.length) return [];
    const { batch, expiry } = those[0].pack;
    return [
      {
        fields: those.map((f) => f.field),
        product: batch ? `batch ${batch}` : `expiry ${displayValue("expiryDate", expiry ?? "")}`,
        typed: `${DETAILS[typed]} ${displayValue(typed, valueOf(row, typed))}`,
        kept,
      },
    ];
  });
}
/**
 * Compared with every pack on the photos of this report, never with those of the entry alone: which pack belongs to
 * which entry changes with each name that is changed, and the details that were read before stay where they are.
 */
export function detailsOfOtherPacks(
  rows: Row[],
  state: Known,
  sources?: DetailSources,
  report: { name: string }[] = rows,
) {
  const records: [string, { packs: MedicinePack[] }][] = [
    ...Object.entries(state.medicines),
    ...Object.values(state.unplaced ?? {}).map((packs): [string, { packs: MedicinePack[] }] => ["", { packs }]),
  ];
  return rows.flatMap((row, index): OtherPackDetails[] => {
    if (!row.name.trim()) return [];
    const named = (name?: string) => Boolean(name) && namesProduct(row.name, name!);
    const rowKeys = records.map(([key]) => key).filter((key) => row.id && state.entities[key]?.rowId === row.id);
    // Two names that the reporter said are one medicine, while the entry has one of them.
    const same = Object.entries(state.pairs).flatMap(([pair, { a, b, answer }]) =>
      answer === "SAME" && pair.split("|").some((key) => rowKeys.includes(key)) && (named(a) || named(b))
        ? pair.split("|")
        : [],
    );
    const own = new Set<MedicinePack>();
    for (const [key, { packs }] of records) {
      // Packs that are not told apart by a product are of one medicine, however each photo writes its name.
      const one = same.includes(key) || packs.some((p) => !p.product && named(p.name));
      for (const p of packs)
        if (named(printedOn(p)) || (!p.product && one) || (!printedOn(p) && rowKeys.includes(key))) own.add(p);
    }
    const placed = rowKeys.some((key) => state.medicines[key].packs.some((p) => own.has(p)));
    const boxes = (sources ? ofAnotherBox(row, [...own], sources) : []).map((box): OtherPackDetails => ({
      row,
      index,
      readIn: placed,
      placed,
      ...box,
    }));
    if (![...own].some(printedOn)) return boxes;
    const others = records.flatMap(([, { packs }]) => packs.filter((p) => printedOn(p) && !own.has(p)));
    const from = (field: PackDetail) => {
      const document = sources?.get(detailPath(row, field));
      return others.find(
        (p) => shows(p, row, field) && (!document || p.photos.some((photo) => photo.startsWith(`${document}:`))),
      );
    };
    const found = (Object.keys(DETAILS) as PackDetail[]).filter(
      (field) => ![...own].some((p) => shows(p, row, field)) && from(field),
    );
    // Two brands may have one maker: chosen with a pack or said in the chat, that alone is only pointed out.
    const source = (field: PackDetail) => sources?.get(detailPath(row, field));
    const sure = found.some((f) => f !== "manufacturer" || source(f));
    const fields = sure || found.some((f) => source(f) === null) ? found : [];
    if (!fields.length) return boxes;
    return [
      ...boxes,
      {
        row,
        index,
        product: medicineDisplayName(printedOn(from(fields[0])!)!),
        fields,
        readIn: [...own].some((p) => {
          const printed = printedOn(p);
          return printed && report.filter((m) => m.name.trim() && namesProduct(m.name, printed)).length < 2;
        }),
        placed: rowKeys.some((key) => state.medicines[key].packs.some((p) => own.has(p) && printedOn(p))),
        ...(sure ? {} : { kept: true }),
      },
    ];
  });
}
export const otherPackFound = ({ row, product, fields }: OtherPackDetails) =>
  `${listed(row, fields)} of ${row.name} ${fields.length > 1 ? "are" : "is"} from the photo of another pack, ${product}`;
export const otherPackBlocks = (m: OtherPackDetails) =>
  `${otherPackFound(m)}. ${m.readIn ? `Open the chat, so that the details of ${m.row.name} are filled in, or correct them in the form` : "Correct them in the form"}`;

/** A suspected medicine was renamed in the form to another photographed product, and its pack was not read in yet. */
export const renamedToPack = (rows: Row[], state: Pick<ChatState, "medicines" | "entities">) =>
  rows.some((row) => {
    const record = recordOf(state as ChatState, row);
    return record && record.name.trim() !== row.name.trim() && packsCalled(record.packs, row.name).length > 0;
  });

/** What the photos say against the name or the details of a medicine that was changed in the form, for both people. */
export function changedAgainstPacks(rows: Row[], state: Known, sources?: DetailSources) {
  const other = detailsOfOtherPacks(rows, state, sources);
  const mixed = other.map(({ row, index, product, fields, typed }) => ({
    index,
    name: row.name,
    message: `${listed(row, fields)} ${fields.length > 1 ? "are" : "is"} on the photo of ${typed ? `the pack with ${product}, and the report has the ${typed}` : `a pack of ${product}, and the report says "${row.name}"`}. Check which pack the patient took.`,
  }));
  const unlike = rows.flatMap((row, index) => {
    const record = recordOf(state as ChatState, row);
    if (!record || !row.name.trim() || !renamed(record, row)) return [];
    if (other.some((o) => o.row === row) || packsCalled(record.packs, row.name).length) return [];
    // The entry may have been told apart from the pack since: then it is the one whose photo gave the details.
    const gave = (p: MedicinePack, field: PackDetail) => {
      const document = sources?.get(detailPath(row, field));
      return Boolean(document) && p.photos.some((photo) => photo.startsWith(`${document}:`));
    };
    const fields = Object.keys(DETAILS) as PackDetail[];
    const pack =
      record.packs.find((p) => fields.some((f) => shows(p, row, f))) ??
      Object.values(state.medicines)
        .flatMap((m) => m.packs)
        .find((p) => fields.some((f) => shows(p, row, f) && gave(p, f)));
    const printed = pack && (pack.product ?? pack.name);
    if (!printed) return [];
    // The prescribed brand too: the pharmacy may give another one, but the details are those of its pack.
    if (!otherBrand(row.name, printed) && sameMedicine(row.name, printed, [record.composition, record.prescribed]))
      return [];
    return [
      {
        index,
        name: row.name,
        message: `The photo of the pack says "${medicineDisplayName(printed)}", and the report says "${row.name}". Check which one the patient took.`,
      },
    ];
  });
  return [...mixed, ...unlike];
}
/** A slip corrected, more or less written, or the ingredient in place of the brand: still what the pack says. */
function sameMedicine(name: string, printed: string, also: (string | undefined)[]) {
  const plain = name.replace(/\s*\([^()]*\)\s*$/, "");
  if ([name, plain].some((n) => namesProduct(n, printed) || sameWording(n, printed))) return true;
  return [printed, ...also].some(
    (other) => other && medicineKey(plain) === medicineKey(other) && !strengthDifference(plain, other),
  );
}
