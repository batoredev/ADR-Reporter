import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { decodePDFRawStream, PDFContext, PDFDocument, PDFRawStream } from "pdf-lib";
import { UPLOAD_LIMITS } from "@/lib/domain/report-chat";
import { sniffType } from "@/server/storage";
import { WorkflowError } from "./errors";

/**
 * The most a photo may describe. A phone photo is at most about 108 megapixels; a small file can claim far more, and
 * opening it would take gigabytes of memory on the server and the reading computer.
 */
export const IMAGE_LIMITS = { maxPixels: 120_000_000, maxSide: 20_000 };
/**
 * The most a PDF may unpack, in all, while its pages are counted. Real prescriptions and reports unpack a few hundred
 * kilobytes there; a 10 MB file can be made to unpack to gigabytes.
 */
export const PDF_LIMITS = { unpackedBytes: 32 * 1024 * 1024 };

const unpacking = new AsyncLocalStorage<{ left: number; over: boolean }>();
const asked = new WeakMap<object, number>();
let guarded = false;

/**
 * pdf-lib (pinned at 1.17.1) unpacks every kind of packing, and packings in a row, through one method,
 * DecodeStream.ensureBuffer. It is reached through a stream the library itself unpacks, so it is the very copy that
 * PDFDocument uses. Only counts run inside `unpacking` are limited; making the report PDF and everything else is not.
 */
function guardUnpacking() {
  if (guarded) return;
  const raw = PDFRawStream.of(PDFContext.create().obj({ Filter: "FlateDecode" }), deflateSync(Buffer.alloc(1)));
  const shared = Object.getPrototypeOf(Object.getPrototypeOf(decodePDFRawStream(raw)));
  if (!Object.prototype.hasOwnProperty.call(shared, "ensureBuffer"))
    throw new Error("pdf-lib has changed: PDF uploads can no longer be limited. See upload-check.ts.");
  const ensureBuffer = shared.ensureBuffer as (this: object, requested: number) => Uint8Array;
  shared.ensureBuffer = function (this: object, requested: number) {
    const budget = unpacking.getStore();
    const grown = requested - (asked.get(this) ?? 0);
    if (budget && grown > 0) {
      asked.set(this, requested);
      budget.left -= grown;
      if (budget.left < 0) {
        budget.over = true;
        throw new Error("This PDF unpacks to more than an upload may.");
      }
    }
    return ensureBuffer.call(this, requested);
  };
  guarded = true;
}

/** Pages of a PDF, unpacking at most PDF_LIMITS.unpackedBytes; "too large" when it would unpack more. */
async function countPages(bytes: Uint8Array) {
  guardUnpacking();
  const budget = { left: PDF_LIMITS.unpackedBytes, over: false };
  try {
    const pages = await unpacking.run(budget, async () =>
      (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount(),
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
