import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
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
import { UPLOAD_LIMITS } from "@/lib/domain/report-chat";
import { sniffType } from "@/server/storage";
import { WorkflowError } from "./errors";

/**
 * The most a photo may describe. A phone photo is at most about 108 megapixels; a small file can claim far more, and
 * opening it would take gigabytes of memory on the server and the reading computer.
 */
export const IMAGE_LIMITS = { maxPixels: 120_000_000, maxSide: 20_000 };
/**
 * What counting a PDF's pages may cost. Real prescriptions and reports unpack a few hundred kilobytes and hold a few
 * thousand objects; a 10 MB file can be made to unpack to gigabytes or to claim millions of entries. Each unpacker
 * also costs a fixed amount, so many tiny packed parts add up. `values` counts every value and reference the library
 * reads (each becomes a record in memory). `searchedBytes` limits how far the library may search a damaged file for
 * the ends of packed parts, and `rereadBytes` how much it may go back over (real PDFs, also the official PvPI form
 * and browser prints, go back over at most about a quarter of their size; a damaged file could go back again and
 * again). `treeDepth` and `treeEntries` are far beyond any real page tree of up to 20 pages.
 */
export const PDF_LIMITS = {
  unpackedBytes: 32 * 1024 * 1024,
  perUnpacker: 16 * 1024,
  packingsInARow: 4,
  objects: 200_000,
  values: 300_000,
  searchedBytes: 32 * 1024 * 1024,
  rereadBytes: 16 * 1024 * 1024,
  treeDepth: 32,
  treeEntries: 1_000,
};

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
    throw new Error("pdf-lib has changed: PDF uploads can no longer be limited. See upload-check.ts.");
  type Moving = { offset(): number; moveTo(to: number): void };
  const stepper = PDFObjectParser.forBytes(new Uint8Array(1), PDFContext.create()) as unknown as { bytes: Moving };
  const bytes = Object.getPrototypeOf(stepper.bytes) as Moving;
  if (!own(bytes, "moveTo") || !own(bytes, "offset"))
    throw new Error("pdf-lib has changed: PDF uploads can no longer be limited. See upload-check.ts.");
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
    for (let k = 0; k < kids.size() && pages <= UPLOAD_LIMITS.pagesPerPdf; k++) {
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

const be16 = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const be32 = (b: Uint8Array, i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const type4 = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

/** Width and height of a whole PNG: every chunk present up to its end mark. Null when cut off or damaged. */
function pngSize(b: Uint8Array) {
  if (b.length < 33 || be32(b, 8) !== 13 || type4(b, 12) !== "IHDR") return null;
  const size = { width: be32(b, 16), height: be32(b, 20) };
  for (let i = 8; i + 12 <= b.length;) {
    const next = i + 12 + be32(b, i);
    if (next > b.length) return null;
    if (type4(b, i + 4) === "IEND") return size;
    i = next;
  }
  return null;
}

const FRAME = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
/** Segments allowed before the picture data: app data (EXIF, colour profile), comment, tables, restart interval. */
const HEADER = new Set([...FRAME, 0xfe, 0xdb, 0xc4, 0xcc, 0xdd, ...Array.from({ length: 16 }, (_, k) => 0xe0 + k)]);

/**
 * Width and height of a whole JPEG: its headers, then picture data up to the end mark. Null when cut off, damaged, or
 * open to two readings (an unknown segment, or more than one frame header), so the size checked is the size a viewer
 * uses. Bytes after the end mark are allowed (some phones and apps add them).
 */
function jpegSize(b: Uint8Array) {
  let size: { width: number; height: number } | null = null;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker !== 0xda && !HEADER.has(marker)) return null;
    const length = be16(b, i + 2);
    if (length < 2 || i + 2 + length > b.length) return null;
    if (FRAME.has(marker)) {
      if (size || length < 8 || length !== 8 + 3 * b[i + 9]) return null;
      size = { height: be16(b, i + 5), width: be16(b, i + 7) };
    }
    if (marker === 0xda) {
      if (!size) return null;
      // Picture data: inside it 0xFF is always followed by 0x00 or a restart mark, so 0xFF 0xD9 is the true end.
      for (let j = i + 2 + length; j + 1 < b.length; j++) if (b[j] === 0xff && b[j + 1] === 0xd9) return size;
      return null;
    }
    i += 2 + length;
  }
  return null;
}

/** The size a PNG or JPEG says it has, only when the file is whole. */
export function imageSize(bytes: Uint8Array, extension: "png" | "jpg") {
  const size = extension === "png" ? pngSize(bytes) : jpegSize(bytes);
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/**
 * One file of an upload, checked the same way on every path before anything is stored. The reason a file cannot be
 * used names it, so the reporter knows which one.
 */
export async function checkUpload(file: File) {
  if (!file.size) throw new WorkflowError(`${file.name} is empty.`);
  if (file.size > UPLOAD_LIMITS.fileBytes) throw new WorkflowError(`${file.name} is larger than 10 MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffType(bytes);
  if (!type) throw new WorkflowError(`${file.name} cannot be used. Add a JPG or PNG photo, or a PDF.`);
  let pageCount = 1;
  if (type.extension === "pdf") {
    const counted = await countPages(bytes).catch(() => null);
    if (counted === null)
      throw new WorkflowError(`${file.name}: this PDF cannot be read. Remove its password or use clear photos.`);
    if (counted === "too large")
      throw new WorkflowError(
        `${file.name}: this PDF is too large to open safely. Add clear photos of its pages instead.`,
      );
    pageCount = counted;
    if (!pageCount) throw new WorkflowError(`${file.name} has no pages.`);
    if (pageCount > UPLOAD_LIMITS.pagesPerPdf)
      throw new WorkflowError(`${file.name} has more than 20 pages. Split it into smaller files.`);
  } else {
    const size = imageSize(bytes, type.extension);
    if (!size)
      throw new WorkflowError(`${file.name} is incomplete or damaged. Choose the photo again or take a new one.`);
    if (size.width * size.height > IMAGE_LIMITS.maxPixels || Math.max(size.width, size.height) > IMAGE_LIMITS.maxSide)
      throw new WorkflowError(
        `${file.name} is too large in pixels (${size.width} × ${size.height}). Take the photo again at the phone's normal size.`,
      );
  }
  const name = file.name.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || `document.${type.extension}`;
  return { bytes, type, pageCount, hash: createHash("sha256").update(bytes).digest("hex"), name };
}

export type CheckedUpload = Awaited<ReturnType<typeof checkUpload>>;
