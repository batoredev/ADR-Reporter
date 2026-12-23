import { AsyncLocalStorage } from "node:async_hooks";
import { deflateSync } from "node:zlib";
import {
  decodePDFRawStream,
  PDFArray,
  PDFContext,
  type PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObjectParser,
  PDFObjectStreamParser,
  PDFPageLeaf,
  PDFPageTree,
  PDFRawStream,
  PDFRef,
  PDFXRefStreamParser,
} from "pdf-lib";
import { MAX_PDF_BYTES, MAX_PDF_PAGES, PDF_LIMITS } from "./inspection-limits.mjs";

type Budget = { left: number; objects: number; values: number; searched: number; reread: number; over: boolean };
const unpacking = new AsyncLocalStorage<Budget>();
const asked = new WeakMap<object, number>();
let guarded = false;

function overBudget(budget: Budget): never {
  budget.over = true;
  throw new Error("This PDF holds more than an upload may.");
}
const whole = (value: unknown) => (value instanceof PDFNumber ? value.asNumber() : NaN);

/**
 * Before the library unpacks a list of objects or of cross-references and loops over its entries: at most a few
 * packings in a row, and the entries it claims are counted against the budget (a claim that is not a plain number
 * is refused). Cross-reference entries must each take at least one byte.
 */
function checkList(raw: PDFRawStream, entries: (dict: PDFDict) => number) {
  const budget = unpacking.getStore();
  if (!budget) return;
  const filter = raw.dict.lookup(PDFName.of("Filter"));
  if (filter instanceof PDFArray && filter.size() > PDF_LIMITS.packingsInARow) overBudget(budget);
  const n = entries(raw.dict);
  if (!Number.isInteger(n) || n < 0) overBudget(budget);
  budget.objects -= n;
  if (budget.objects < 0) overBudget(budget);
}
const objectCount = (dict: PDFDict) => whole(dict.lookup(PDFName.of("N")));
function referenceCount(dict: PDFDict) {
  const widths = dict.lookup(PDFName.of("W"));
  if (!(widths instanceof PDFArray)) return NaN;
  const w = widths.asArray().map(whole);
  if (w.some((x) => !Number.isInteger(x) || x < 0 || x > 8) || w.reduce((a, b) => a + b, 0) < 1) return NaN;
  const index = dict.lookup(PDFName.of("Index"));
  if (!(index instanceof PDFArray)) return whole(dict.lookup(PDFName.of("Size")));
  const counts = index
    .asArray()
    .filter((_, k) => k % 2 === 1)
    .map(whole);
  return counts.some((x) => !Number.isInteger(x) || x < 0) ? NaN : counts.reduce((a, b) => a + b, 0);
}

/**
 * pdf-lib (pinned at 1.17.1) unpacks every kind of packing, and packings in a row, through one method,
 * DecodeStream.ensureBuffer, reached here through a stream the library itself unpacks, so it is the very copy that
 * PDFDocument uses. Its loader reads lists of objects and cross-references through the parsers' `forStream`, looked
 * up at each use, every value through PDFObjectParser.parseObject (inside lists and objects too), every reference
 * (also each entry of a plain cross-reference table) through PDFRef.of, and searches a damaged file for the end of a
 * packed part through PDFObjectParser.findEndOfStreamFallback. Its parsers only step forward through a file, except
 * through ByteStream.moveTo, so going back is limited there; once over the limit, every move refuses, also inside the
 * library's own catch blocks, which all move back before trying again. Only counts run inside `unpacking` are
 * limited; making the report PDF and everything else is not.
 */
function guardUnpacking() {
  if (guarded) return;
  const raw = PDFRawStream.of(PDFContext.create().obj({ Filter: "FlateDecode" }), deflateSync(Buffer.alloc(1)));
  const shared = Object.getPrototypeOf(Object.getPrototypeOf(decodePDFRawStream(raw)));
  const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
  if (
    !own(shared, "ensureBuffer") ||
    !own(PDFObjectStreamParser, "forStream") ||
    !own(PDFXRefStreamParser, "forStream") ||
    !own(PDFObjectParser.prototype, "parseObject") ||
    !own(PDFObjectParser.prototype, "findEndOfStreamFallback") ||
    !own(PDFRef, "of")
  )
    throw new Error("pdf-lib has changed: PDF uploads can no longer be limited. See inspect-worker.mts.");
  type Moving = { offset(): number; moveTo(to: number): void };
  const stepper = PDFObjectParser.forBytes(new Uint8Array(1), PDFContext.create()) as unknown as { bytes: Moving };
  const bytes = Object.getPrototypeOf(stepper.bytes) as Moving;
  if (!own(bytes, "moveTo") || !own(bytes, "offset"))
    throw new Error("pdf-lib has changed: PDF uploads can no longer be limited. See inspect-worker.mts.");
  const moveTo = bytes.moveTo;
  bytes.moveTo = function (this: Moving, to: number) {
    const budget = unpacking.getStore();
    if (budget) {
      if (budget.over || !Number.isFinite(to)) overBudget(budget);
      const back = this.offset() - to;
      if (back > 0 && (budget.reread -= back) < 0) overBudget(budget);
    }
    return moveTo.call(this, to);
  };
  const parseObject = PDFObjectParser.prototype.parseObject;
  PDFObjectParser.prototype.parseObject = function (this: PDFObjectParser) {
    const budget = unpacking.getStore();
    if (budget && --budget.values < 0) overBudget(budget);
    return parseObject.call(this);
  };
  const reference = PDFRef.of;
  PDFRef.of = (objectNumber: number, generationNumber?: number) => {
    const budget = unpacking.getStore();
    if (budget && --budget.values < 0) overBudget(budget);
    return reference(objectNumber, generationNumber);
  };
  // Each search runs from the part's start to its end mark, or to the end of the file when there is none.
  type Searching = { bytes: { offset(): number } };
  const proto = PDFObjectParser.prototype as unknown as Record<string, (this: Searching, start: number) => number>;
  const search = proto.findEndOfStreamFallback;
  proto.findEndOfStreamFallback = function (this: Searching, start: number) {
    const budget = unpacking.getStore();
    if (!budget) return search.call(this, start);
    if (budget.searched < 0) overBudget(budget);
    const from = this.bytes.offset();
    try {
      return search.call(this, start);
    } finally {
      budget.searched -= this.bytes.offset() - from;
    }
  };
  const ensureBuffer = shared.ensureBuffer as (this: object, requested: number) => Uint8Array;
  shared.ensureBuffer = function (this: object, requested: number) {
    const budget = unpacking.getStore();
    const before = asked.get(this);
    const grown = requested - (before ?? 0) + (before === undefined ? PDF_LIMITS.perUnpacker : 0);
    if (budget && grown > 0) {
      asked.set(this, requested);
      budget.left -= grown;
      if (budget.left < 0) overBudget(budget);
    }
    return ensureBuffer.call(this, requested);
  };
  const objects = PDFObjectStreamParser.forStream;
  PDFObjectStreamParser.forStream = (raw, shouldWaitForTick) => {
    checkList(raw, objectCount);
    return objects(raw, shouldWaitForTick);
  };
  const references = PDFXRefStreamParser.forStream;
  PDFXRefStreamParser.forStream = (raw) => {
    checkList(raw, referenceCount);
    return references(raw);
  };
  guarded = true;
}

/**
 * Pages found by walking the page tree once (the library's own count walks a shared branch again for every branch
 * leading to it, which multiplies at each level). A branch or list of branches reached twice, a tree deeper than any
 * real one, or one with far more entries than its pages need, is not a readable PDF. Stops once past the most pages an
 * upload may have.
 */
function pagesIn(doc: PDFDocument) {
  const root = doc.catalog.Pages();
  const seen = new Set<object>([root]);
  let pages = 0;
  let entries = 0;
  const walk = (tree: PDFPageTree, depth: number) => {
    if (depth > PDF_LIMITS.treeDepth) throw new Error("The page tree is deeper than a PDF's may be.");
    const kids = tree.Kids();
    if (seen.has(kids)) throw new Error("A list of the page tree is reached twice.");
    seen.add(kids);
    for (let k = 0; k < kids.size() && pages <= MAX_PDF_PAGES; k++) {
      if (++entries > PDF_LIMITS.treeEntries) throw new Error("The page tree has more entries than its pages need.");
      const kid = doc.context.lookup(kids.get(k));
      if (!kid) continue;
      if (seen.has(kid)) throw new Error("A part of the page tree is reached twice.");
      seen.add(kid);
      if (kid instanceof PDFPageTree) walk(kid, depth + 1);
      else if (kid instanceof PDFPageLeaf) pages++;
    }
  };
  walk(root, 0);
  return pages;
}

/** Pages of a PDF within PDF_LIMITS; "too large" when counting them would take more. */
async function countPages(bytes: Uint8Array) {
  guardUnpacking();
  const budget: Budget = {
    left: PDF_LIMITS.unpackedBytes,
    objects: PDF_LIMITS.objects,
    values: PDF_LIMITS.values,
    searched: PDF_LIMITS.searchedBytes,
    reread: PDF_LIMITS.rereadBytes,
    over: false,
  };
  try {
    const pages = await unpacking.run(budget, async () =>
      pagesIn(await PDFDocument.load(bytes, { updateMetadata: false })),
    );
    // The library sets some reading errors aside and goes on; the limit still counts.
    return budget.over ? ("too large" as const) : pages;
  } catch (error) {
    if (budget.over) return "too large" as const;
    throw error;
  }
}

// One PDF per process. No filenames, report identifiers, storage paths or credentials.
const chunks: Buffer[] = [];
let length = 0;
for await (const chunk of process.stdin) {
  length += chunk.length;
  if (length > MAX_PDF_BYTES) process.exit(1);
  chunks.push(chunk);
}
guardUnpacking();
const result = await countPages(Buffer.concat(chunks, length)).catch(() => null);
process.stdout.write(JSON.stringify(result));
