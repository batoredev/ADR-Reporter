import type { CaseFormValues } from "./case-form";
import { medicineKey, strengthDifference } from "./medicines";
import { namesProduct, packCode, packsCalled, sameExpiry, sameWording, type MedicinePack } from "./pack-groups";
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
}
type Known = Pick<ChatState, "medicines" | "entities" | "pairs" | "unplaced">;
const renamed = (record: { name: string; edited?: boolean }, row: Row) =>
  Boolean(record.edited) || record.name.trim() !== row.name.trim();
const printedOn = (p: MedicinePack) => p.product ?? p.name;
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
    if (![...own].some(printedOn)) return [];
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
    // Two brands may have one maker: said in the chat or typed, that alone is no detail of the other pack.
    const fields = found.some((f) => f !== "manufacturer" || sources?.get(detailPath(row, f))) ? found : [];
    if (!fields.length) return [];
    return [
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
  const mixed = other.map(({ row, index, product, fields }) => ({
    index,
    name: row.name,
    message: `${listed(row, fields)} ${fields.length > 1 ? "are" : "is"} on the photo of a pack of ${product}, and the report says "${row.name}". Check which pack the patient took.`,
  }));
  const unlike = rows.flatMap((row, index) => {
    const record = recordOf(state as ChatState, row);
    if (!record || !row.name.trim() || !renamed(record, row)) return [];
    if (other.some((o) => o.row === row) || packsCalled(record.packs, row.name).length) return [];
    const pack = record.packs.find((p) => (Object.keys(DETAILS) as PackDetail[]).some((f) => shows(p, row, f)));
    const printed = pack && (pack.product ?? pack.name);
    if (!printed || sameMedicine(row.name, printed, [record.composition, record.prescribed])) return [];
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
