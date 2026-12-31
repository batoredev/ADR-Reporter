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
import { displayValue, expiriesOf, medicineDisplayName, onlyContents, recordOf, type ChatState } from "./report-chat";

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
/** "Vega Labs" and "Vega Laboratories Pvt. Ltd." may be one company. */
const sameCompany = (a: string, b: string) => {
  const [first, second] = [a, b].map((m) => m.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.[0]);
  return first === second;
};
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
    // One company is written in several ways: a maker is another box's only when the box of that number names its own.
    const makers = own.filter((p) => shows(p, row, typed)).flatMap((p) => p.manufacturer ?? []);
    if (kept && field === "manufacturer" && !(makers.length && makers.every((m) => !sameCompany(m, row.manufacturer))))
      return [];
    return [{ field, kept, pack: showing[0] }];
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
  const records: [string, { name?: string; edited?: boolean; packs: MedicinePack[] }][] = [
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
    for (const [key, { name, edited, packs }] of records) {
      // "Crocin 500 (Calpol 500)" has a pack that says "Calpol 500", as long as its name is the one the app gave it.
      const its = rowKeys.includes(key) && !renamed({ name: name ?? "", edited }, row);
      // Packs that are not told apart by a product are of one medicine, however each photo writes its name.
      const one = same.includes(key) || packs.some((p) => !p.product && named(p.name));
      for (const p of packs)
        if (named(printedOn(p)) || (!p.product && (one || its)) || (!printedOn(p) && rowKeys.includes(key))) own.add(p);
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

/** Another batch number was typed in the form since the chat was last open: what is empty is on the photo of that pack. */
export const emptyOfPack = (rows: Row[], state: Pick<ChatState, "medicines" | "entities">) =>
  rows.some((row) => {
    const { seen, packs = [] } = recordOf(state as ChatState, row) ?? {};
    if (!seen || packCode(seen.batchLot) === packCode(row.batchLot)) return false;
    const pack = packs.find((p) => shows(p, row, "batchLot"));
    return Boolean(
      pack && ((pack.expiry && !valueOf(row, "expiryDate")) || (pack.manufacturer && !valueOf(row, "manufacturer"))),
    );
  });

/** What the photos say against the name or the details of a medicine that was changed in the form, for both people. */
export function changedAgainstPacks(
  rows: Row[],
  state: Known,
  sources?: DetailSources,
): { index: number; name: string; message: string; path?: string }[] {
  const other = detailsOfOtherPacks(rows, state, sources);
  const mixed = other.map(({ row, index, product, fields, typed }) => ({
    index,
    name: row.name,
    message: `${listed(row, fields)} ${fields.length > 1 ? "are" : "is"} on the photo of ${typed ? `the pack with ${product}, and the report has the ${typed}` : `a pack of ${product}, and the report says "${row.name}"`}. Check which pack the patient took.`,
  }));
  // A batch number given by hand that is on none of its packs, and no detail beside it that says so already.
  const unknown = rows.flatMap((row, index) => {
    const source = sources?.get(detailPath(row, "batchLot"));
    const record = recordOf(state as ChatState, row);
    if (!sources || source || !record || !valueOf(row, "batchLot") || other.some((o) => o.row === row)) return [];
    const all = [...Object.values(state.medicines), ...Object.values(state.unplaced ?? {}).map((packs) => ({ packs }))];
    if (all.some(({ packs }) => packs.some((p) => shows(p, row, "batchLot")))) return [];
    const batches = [...new Set(record.packs.flatMap((p) => (p.batch ? [p.batch] : [])))];
    if (!batches.length || record.packs.some((p) => !p.batch)) return [];
    return [
      {
        index,
        name: row.name,
        path: detailPath(row, "batchLot"),
        message: `The report has the batch number ${row.batchLot.trim()}, and the ${batches.length > 1 ? "photos show the packs" : "photo shows the pack"} with batch ${batches.join(", ")}. Check which pack the patient took.`,
      },
    ];
  });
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
    // The side with the batch number may only say what is in it: the brand is on the front.
    const front = pack && !pack.product && (!pack.name || onlyContents(pack.name)) ? record.brand : undefined;
    const printed = pack && (front ?? printedOn(pack));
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
  return [...mixed, ...unlike, ...unknown.filter((u) => !unlike.some((n) => n.index === u.index))];
}
/** A slip corrected, more or less written, or the ingredient in place of the brand: still what the pack says. */
function sameMedicine(name: string, printed: string, also: (string | undefined)[]) {
  const plain = name.replace(/\s*\([^()]*\)\s*$/, "");
  if ([name, plain].some((n) => namesProduct(n, printed) || sameWording(n, printed))) return true;
  return [printed, ...also].some(
    (other) => other && medicineKey(plain) === medicineKey(other) && !strengthDifference(plain, other),
  );
}
