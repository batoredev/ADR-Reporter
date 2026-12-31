import type { CaseFormValues } from "./case-form";
import { packSaid, placeNamed } from "./chat-answers";
import { differenceBesidesBrand, strengthOf } from "./medicines";
import {
  BOTH_TAKEN,
  equivalentValues,
  readFactValue,
  rowFor,
  type ChatFact,
  type ChatState,
  type MedicineRole,
  type TakenChoice,
  type WrittenIn,
} from "./report-chat";

const SUBJECT = /^(?:(?:it|that)(?:['’]?s|\s+was|\s+is)|(?:the\s+)?patient|he|she|they)\s+/i;
const TOOK = /^(?:(?:was|were|is|are|had|has|have)\s+)?(?:took|taken|takes|taking|used|using|got|given)\s+/i;
/** "The patient took Crocin 500" without its first words. */
export const whatWasTaken = (text: string) => text.trim().replace(SUBJECT, "").replace(TOOK, "");

/**
 * The answer to "Which one did the patient take?": one of the names offered, the first of which is the one written, or
 * all of them. The batch number on the pack of one of them names it too. Null when it does not say one of them beyond
 * doubt: "80 mg?" asks back, and "both" of three leaves open which two. So does "the prescribed one" when the one written
 * is what the reporter typed or a laboratory report mentions, and not what a prescription says.
 */
export function takenSaid(
  content: string,
  names: string[],
  batches: string[][] = [],
  source: WrittenIn = "PRESCRIPTION",
): string | null {
  const text = content.trim().replace(/[.!]+$/, "");
  const exact = names.find((name) => name.toLowerCase() === text.toLowerCase());
  if (exact) return exact;
  if (text.includes("?")) return null;
  const said = whatWasTaken(text);
  const every = /^(both|all)(?:\s+(?:of\s+(?:them|these)|(two|three|four)|medicines))?$/i.exec(said);
  if (every) {
    const count = /^both$/i.test(every[1]) ? "two" : every[2]?.toLowerCase();
    return !count || ["two", "three", "four"].indexOf(count) + 2 === names.length ? BOTH_TAKEN : null;
  }
  const prescribed =
    /^(?:as\s+)?(?:the\s+)?(?:one\s+(?:on|in)\s+the\s+)?(?:prescribed|prescription)(?:\s+(?:one|medicine))?$/i;
  const typed =
    /^(?:(?:as|what|the\s+one(?:\s+that)?)\s+(?:i|we)\s+(?:typed|wrote|entered)|the\s+one\s+(?:on|in)\s+the\s+report)$/i;
  if (prescribed.test(said)) return source === "PRESCRIPTION" ? names[0] : null;
  if (source === "REPORT" && typed.test(said)) return names[0];
  if (
    names.length === 2 &&
    /^(?:the\s+)?(?:one\s+(?:on|in)\s+the\s+)?(?:pack|box|strip|bottle)(?:\s+one)?$/i.test(said)
  )
    return names[1];
  const number = said.replace(
    /^(?:the\s+)?(?:(?:one|pack)\s+with\s+)?(?:the\s+)?batch(?:\s+(?:no|number))?[.:#\s]*/i,
    "",
  );
  const having = names.filter((_, i) => batches[i]?.some((b) => b.toLowerCase() === number.toLowerCase()));
  if (having.length === 1) return having[0];
  return names[placeNamed(said) ?? packSaid(said, names) ?? -1] ?? null;
}

type Row = Record<string, unknown> & { id?: string; name: string; unknownFields: string[] };
const PACK_FIELDS = ["batchLot", "expiryDate", "manufacturer"];
const isEmpty = (value: unknown) =>
  value && typeof value === "object" && "value" in value
    ? !value.value
    : value === false || !String(value ?? "").trim();
const emptied = (value: unknown) =>
  typeof value === "boolean" ? false : value && typeof value === "object" ? { value: "", approx: false } : "";

/** How much and how often go with the strength and the form they were said of, and the route with the form. */
const ofAnotherProduct = (field: string, said: string, taken: string) => {
  const reason = ["dose", "frequency", "route"].includes(field) && differenceBesidesBrand(said, taken);
  return reason === "form" || (reason === "strength" && field !== "route");
};

/**
 * The reporter has said which product was taken. The others leave the report, and what a document gave for them goes
 * with them: the dose of the prescribed product is not that of the pack, and the batch of a pack is no other product's.
 * What the reporter said or typed is about the medicine that was taken, so it stays; only a dose that is no more than the
 * strength in the other one's name goes, and how much and how often when the two differ in strength or form: "Crocin 500
 * twice daily" tells nothing about a tablet of 650 mg. `fromDocument` tells for each value with a known source whether a document gave
 * it. Returns the places whose source is no longer true.
 */
export function settleTaken(
  values: CaseFormValues,
  state: ChatState,
  facts: ChatFact[],
  { pairs, offered }: TakenChoice,
  taken: string,
  fromDocument: Map<string, boolean>,
): string[] {
  const gone: string[] = [];
  const place = (key: string) => {
    const at = rowFor(values, state, { entity: "medicine", entityKey: key, entityName: "" });
    if (!at || at.list === "investigations") return null;
    return { list: at.list, row: values[at.list][at.index] as unknown as Row };
  };
  const remove = ({ list, row }: NonNullable<ReturnType<typeof place>>) => {
    (values[list] as unknown[]).splice((values[list] as unknown[]).indexOf(row), 1);
    gone.push(`${list}.${row.id}.`);
  };
  const link = (list: "suspectedMedicines" | "concomitantProducts", row: Row) => {
    state.entities[taken] = { rowId: row.id!, list };
  };
  /** What the reporter gave for one entry fills what the other leaves open. */
  const complete = (row: Row, from: Row) => {
    for (const field of Object.keys(row))
      if (!["id", "name", "unknownFields"].includes(field) && field in from && isEmpty(row[field]))
        row[field] = from[field];
    const known = new Set([...from.unknownFields, ...row.unknownFields].filter((f) => f in row && isEmpty(row[f])));
    row.unknownFields = [...known];
  };
  const itsPair = pairs.find((pair) => pair.endsWith(`|${taken}`));
  const name =
    offered.find((o) => o.key === taken)?.product ?? (itsPair ? state.pairs[itsPair].b : state.pairs[pairs[0]].a);
  for (const pair of pairs) Object.assign(state.pairs[pair], { answer: "DIFFERENT", taken });

  // A pack that was not taken had been chosen by its batch number: the number is the reporter's answer, and still that
  // of the pack, under whichever name it is kept.
  const isOffered = (key: string) => offered.some((o) => o.key === key);
  const shownOn = (f: ChatFact, its: (key: string) => boolean) =>
    facts.some(
      (o) => o.documentId && its(o.entityKey) && o.field === f.field && equivalentValues(f.field, o.value, f.value),
    );
  const ofPack = new Set(
    facts.filter(
      (f) =>
        f.messageId &&
        PACK_FIELDS.includes(f.field) &&
        isOffered(f.entityKey) &&
        shownOn(f, (key) => key !== taken && isOffered(key)) &&
        !shownOn(f, (key) => key === taken),
    ),
  );
  for (const dropped of new Set(offered.map((o) => o.key).filter((key) => key !== taken))) {
    const its = facts.filter((f) => f.entity === "medicine" && f.entityKey === dropped);
    const from = place(dropped);
    if (from) {
      const { list, row } = from;
      const path = (field: string) => `${list}.${row.id}.${field}`;
      const holds = (f: ChatFact) => equivalentValues(f.field, readFactValue(values, state, f), f.value);
      const said = new Set(its.filter((f) => f.messageId && holds(f)).map((f) => f.field));
      const made = Boolean(row.id && state.made?.includes(row.id));
      const cleared = new Set(
        its
          .filter((f) => f.documentId && f.field !== "name" && !said.has(f.field) && f.field in row && holds(f))
          .map((f) => f.field)
          .filter((field) => fromDocument.get(path(field)) ?? made),
      );
      // Worked out by the app from the form of the product that was not taken.
      if (state.notes.some((n) => n.key === path("route") && n.kind === "INFERRED" && n.value === row.route))
        cleared.add("route");
      const droppedPair = pairs.find((pair) => pair.endsWith(`|${dropped}`));
      const itsName = droppedPair ? state.pairs[droppedPair].b : state.pairs[pairs[0]].a;
      const strengths = offered.filter((o) => o.key === dropped).map((o) => strengthOf(o.product ?? itsName));
      const onlyIts = (dose: string) => {
        const strength = strengthOf(dose);
        return strength !== null && strength !== strengthOf(name) && strengths.includes(strength);
      };
      if (its.some((f) => f.messageId && f.field === "dose" && onlyIts(f.value) && holds(f))) cleared.add("dose");
      const itsNames = offered.filter((o) => o.key === dropped).map((o) => o.product ?? itsName);
      // "Crocin twice daily" leaves the strength out, and holds for the one that was taken as well.
      const itsOwn = (f: ChatFact) =>
        itsNames.some((n) => ofAnotherProduct(f.field, n, name)) &&
        (!f.entityName || ofAnotherProduct(f.field, f.entityName, name));
      for (const f of its) if (f.messageId && (itsOwn(f) || ofPack.has(f)) && holds(f)) cleared.add(f.field);
      for (const field of cleared) if (field in row) row[field] = emptied(row[field]);
      row.unknownFields = row.unknownFields.filter((f) => !PACK_FIELDS.includes(f));
      for (const field of [...cleared, "name"]) gone.push(path(field));
      // What was cleared is asked for the product that was taken; what is settled for this medicine is not asked again.
      const again = cleared.size ? [...cleared, "details", "pack"] : ["pack"];
      for (const key of state.deferred.filter((d) => d.startsWith(`${dropped}.`))) {
        const field = key.slice(dropped.length + 1);
        const now = `${taken}.${field}`;
        if (!again.includes(field) && !state.deferred.includes(now)) state.deferred.push(now);
      }
      // Typed before a photo told what is in it, the entry has its brand's own key too, which nothing
      // is read for any more: that is not a key of the product that was taken.
      for (const [key, entity] of Object.entries(state.entities))
        if (
          entity.rowId === row.id &&
          !key.includes("#") &&
          !offered.some((o) => o.key === key) &&
          !facts.some((f) => f.entityKey === key)
        ) {
          delete state.entities[key];
          delete state.roles[key];
          delete state.medicines[key];
        }
      const into = place(taken);
      if (!into) {
        row.name = name;
        link(list, row);
        // Named and completed from its pack from now on, like every entry made from a photo.
        if (row.id && !state.made?.includes(row.id)) state.made = [...(state.made ?? []), row.id];
      } else if (list === "suspectedMedicines" && into.list !== list) {
        complete(row, into.row);
        row.name = into.row.name;
        remove(into);
        link(list, row);
      } else {
        complete(into.row, row);
        remove(from);
      }
    }
    // Its part in the reaction is that of the medicine that was taken.
    const order: (MedicineRole | undefined)[] = ["SUSPECTED", "TREATMENT", "CONCOMITANT"];
    const role = order.find((r) => r && [state.roles[taken], state.roles[dropped]].includes(r));
    if (role) state.roles[taken] = role;
    state.roles[dropped] = "SKIP";
    delete state.entities[dropped];
    if (state.inferredSuspect === dropped) state.inferredSuspect = taken;
    state.undecided = [...new Set(state.undecided.map((key) => (key === dropped ? taken : key)))];
    const about = new Set(
      ["placed", "form", "product", "packs", "strength", "merged", "entry", "label"].map((n) => `${n}:${dropped}`),
    );
    state.notes = state.notes.filter((n) => !about.has(n.key));
    for (const f of its) if (f.documentId) state.decisions[f.id] = "SKIPPED";
  }
  state.notes = state.notes.filter(
    (n) => !gone.some((path) => (path.endsWith(".") ? n.key.startsWith(path) : n.key === path)),
  );
  // Asked again, the entry has the name of the product that was chosen before.
  const at = place(taken);
  const product = offered.find((o) => o.key === taken)?.product;
  if (at && product && !at.row.name.toLowerCase().includes(product.toLowerCase())) {
    // Known by another name until now ("Dolo 650" of a paper): what was said of that strength is not about this one.
    for (const f of facts) {
      if (f.entity !== "medicine" || f.entityKey !== taken || f.onPack || !f.entityName) continue;
      if (!(f.field in at.row) || !ofAnotherProduct(f.field, f.entityName, product)) continue;
      if (!equivalentValues(f.field, readFactValue(values, state, f), f.value)) continue;
      at.row[f.field] = emptied(at.row[f.field]);
      gone.push(`${at.list}.${at.row.id}.${f.field}`);
      state.deferred = state.deferred.filter((d) => d !== `${taken}.details` && d !== `${taken}.${f.field}`);
    }
    at.row.name = product;
    gone.push(`${at.list}.${at.row.id}.name`);
    if (at.row.id && !state.made?.includes(at.row.id)) state.made = [...(state.made ?? []), at.row.id];
  }
  // What was passed over for the product that was taken, or said about the others, is looked at again where it is open.
  const row = at?.row;
  for (const f of facts) {
    const itsOwn = f.entityKey === taken;
    if (ofPack.has(f)) {
      if (at && itsOwn && f.field in at.row && equivalentValues(f.field, readFactValue(values, state, f), f.value)) {
        at.row[f.field] = emptied(at.row[f.field]);
        gone.push(`${at.list}.${at.row.id}.${f.field}`);
      }
      state.decisions[f.id] = "SKIPPED";
      continue;
    }
    if (f.entity !== "medicine" || (!itsOwn && !(f.messageId && offered.some((o) => o.key === f.entityKey)))) continue;
    if (f.field === "name" ? itsOwn : !row || !(f.field in row) || isEmpty(row[f.field])) delete state.decisions[f.id];
  }
  return gone;
}
