import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { checkUpload, IMAGE_LIMITS, imageSize, PDF_LIMITS } from "@/server/workflow/upload-check";

const picture = (format: "png" | "jpeg", width = 400, height = 300) =>
  sharp({ create: { width, height, channels: 3, background: { r: 40, g: 120, b: 200 } } })
    .toFormat(format)
    .toBuffer()
    .then((b) => new Uint8Array(b));
const file = (bytes: Uint8Array, name: string) => new File([new Uint8Array(bytes)], name);
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** A PNG whose header claims a size; nothing behind it. A small file can describe a huge picture. */
function pngClaiming(width: number, height: number) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const header = [...be32(13), ...ascii("IHDR"), ...be32(width), ...be32(height), 8, 2, 0, 0, 0, ...be32(0)];
  const end = [...be32(0), ...ascii("IEND"), ...be32(0xae426082)];
  return new Uint8Array([...signature, ...header, ...end]);
}

/** JPEG pieces: a marker segment, a frame header (3 colour parts), and a whole file around given segments. */
const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 255,
  ...body,
];
const frame = (width: number, height: number) =>
  segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const scan = segment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
const jpeg = (...segments: number[][]) =>
  new Uint8Array([0xff, 0xd8, ...segments.flat(), ...scan, 0x12, 0x34, 0xff, 0xd9]);
const jpegClaiming = (width: number, height: number) => jpeg(frame(width, height));

/**
 * A one-page PDF with object streams that unpack to the given sizes. `twice` packs each one twice over (two filters).
 * A few kilobytes of file can unpack to gigabytes when its pages are counted.
 */
function pdfUnpacking(sizes: number[], twice = false) {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>\nendobj\n",
  ].map((s) => Buffer.from(s, "latin1"));
  const streams = sizes.map((size, k) => {
    const content = Buffer.concat([Buffer.from(`${10 + k} 0 null`), Buffer.alloc(size, 0x20)]);
    const packed = twice ? deflateSync(deflateSync(content)) : deflateSync(content);
    const filter = twice ? "[/FlateDecode /FlateDecode]" : "/FlateDecode";
    const head = `${4 + k} 0 obj\n<< /Type /ObjStm /N 1 /First ${`${10 + k} 0 `.length} /Filter ${filter} /Length ${packed.length} >>\nstream\n`;
    return Buffer.concat([Buffer.from(head, "latin1"), packed, Buffer.from("\nendstream\nendobj\n", "latin1")]);
  });
  const tail = Buffer.from(`trailer\n<< /Root 1 0 R /Size ${4 + sizes.length} >>\n%%EOF\n`, "latin1");
  return new Uint8Array(Buffer.concat([Buffer.from("%PDF-1.7\n"), ...objects, ...streams, tail]));
}
const MB = 1024 * 1024;

const onePage = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /MediaBox [0 0 10 10] >>",
];

/** A PDF of plain objects numbered from 1; object 1 is the catalog. */
function pdfFrom(objects: string[]) {
  const body = objects.map((o, k) => `${k + 1} 0 obj\n${o}\nendobj\n`).join("");
  const tail = `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\n%%EOF\n`;
  return new Uint8Array(Buffer.from(`%PDF-1.7\n${body}${tail}`, "latin1"));
}

/** A one-page PDF with one more stream object (number 4): its dictionary entries and its packed bytes. */
function pdfWithStream(dict: string, body: Uint8Array) {
  const page = [
    "%PDF-1.7\n",
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>\nendobj\n",
    `4 0 obj\n<< ${dict} /Length ${body.length} >>\nstream\n`,
  ].join("");
  const tail = "\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Size 5 >>\n%%EOF\n";
  return new Uint8Array(Buffer.concat([Buffer.from(page, "latin1"), body, Buffer.from(tail, "latin1")]));
}

describe("one check for every upload", () => {
  it("reads the size of real PNG and JPEG photos, also with bytes after the end", async () => {
    expect(imageSize(await picture("png"), "png")).toEqual({ width: 400, height: 300 });
    expect(imageSize(await picture("jpeg", 640, 480), "jpg")).toEqual({ width: 640, height: 480 });
    expect(imageSize(jpegClaiming(400, 300), "jpg")).toEqual({ width: 400, height: 300 });
    const tail = new Uint8Array([...(await picture("jpeg")), ...ascii("photo-2.jpg")]);
    const checked = await checkUpload(file(tail, "photo-2.jpg"));
    expect(checked).toMatchObject({ pageCount: 1, name: "photo-2.jpg", type: { extension: "jpg" } });
  });

  it("refuses a photo cut off in the middle, as on a weak connection, and names it", async () => {
    const jpg = await picture("jpeg");
    const png = await picture("png");
    await expect(checkUpload(file(jpg.slice(0, jpg.length >> 1), "strip.jpg"))).rejects.toThrow(
      "strip.jpg is incomplete or damaged. Choose the photo again or take a new one.",
    );
    await expect(checkUpload(file(png.slice(0, png.length - 20), "box.png"))).rejects.toThrow(
      "box.png is incomplete or damaged. Choose the photo again or take a new one.",
    );
    await expect(checkUpload(file(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]), "x.jpg"))).rejects.toThrow(
      "x.jpg is incomplete or damaged.",
    );
  });

  it("refuses a picture that claims more pixels than a phone photo (opening it would use gigabytes)", async () => {
    await expect(checkUpload(file(pngClaiming(30_000, 30_000), "bomb.png"))).rejects.toThrow(
      "bomb.png is too large in pixels (30000 × 30000). Take the photo again at the phone's normal size.",
    );
    await expect(checkUpload(file(jpegClaiming(65_000, 65_000), "bomb.jpg"))).rejects.toThrow(
      "bomb.jpg is too large in pixels (65000 × 65000).",
    );
    // One side far too long, even with few pixels in all.
    await expect(checkUpload(file(pngClaiming(IMAGE_LIMITS.maxSide + 1, 10), "line.png"))).rejects.toThrow(
      "too large in pixels",
    );
    await expect(checkUpload(file(pngClaiming(0, 10), "zero.png"))).rejects.toThrow("incomplete or damaged");
    // A 50-megapixel phone photo (8160 × 6120) is fine.
    expect((await checkUpload(file(pngClaiming(8160, 6120), "phone.png"))).name).toBe("phone.png");
  });

  it("refuses a JPEG whose size a photo viewer could read differently (hidden or second frame header)", async () => {
    const damaged = "incomplete or damaged";
    // A large frame header hidden in a segment that is not a JPEG segment, before a small one.
    await expect(
      checkUpload(file(jpeg(segment(0x00, frame(30_000, 30_000)), frame(400, 300)), "a.jpg")),
    ).rejects.toThrow(damaged);
    await expect(checkUpload(file(jpeg(segment(0x02, [1, 2, 3]), frame(400, 300)), "b.jpg"))).rejects.toThrow(damaged);
    // Two frame headers, in either order: viewers take the first, so only one is allowed.
    await expect(checkUpload(file(jpeg(frame(400, 300), frame(30_000, 30_000)), "c.jpg"))).rejects.toThrow(damaged);
    await expect(checkUpload(file(jpeg(frame(30_000, 30_000), frame(400, 300)), "d.jpg"))).rejects.toThrow(damaged);
    // A frame header shorter than its colour parts say.
    await expect(checkUpload(file(jpeg(segment(0xc0, [8, 1, 44, 1, 144, 3])), "e.jpg"))).rejects.toThrow(damaged);
    // A second start mark before the picture data.
    await expect(checkUpload(file(jpeg([0xff, 0xd8], frame(400, 300)), "f.jpg"))).rejects.toThrow(damaged);
  });

  it("refuses a PDF that unpacks to more than the server can hold while its pages are counted", async () => {
    const tooLarge = "this PDF is too large to open safely. Add clear photos of its pages instead.";
    expect((await checkUpload(file(pdfUnpacking([1000, 1000]), "small.pdf"))).pageCount).toBe(1);
    const big = PDF_LIMITS.unpackedBytes + MB;
    const one = pdfUnpacking([big]);
    expect(one.length).toBeLessThan(2 * MB); // small on the way in
    await expect(checkUpload(file(one, "bomb.pdf"))).rejects.toThrow(`bomb.pdf: ${tooLarge}`);
    await expect(checkUpload(file(pdfUnpacking([big], true), "twice.pdf"))).rejects.toThrow(tooLarge);
    // The limit is for the whole file, not for each part.
    const half = PDF_LIMITS.unpackedBytes / 2 + MB;
    await expect(checkUpload(file(pdfUnpacking([half, half]), "parts.pdf"))).rejects.toThrow(tooLarge);
    // Only uploads are limited: the same file still opens elsewhere (making the report PDF uses the same library).
    expect((await PDFDocument.load(one, { updateMetadata: false })).getPageCount()).toBe(1);
  }, 60_000);

  it("refuses a PDF whose parts claim more entries than they hold, or pack too many times in a row", async () => {
    const tooLarge = "this PDF is too large to open safely";
    // A cross-reference list of a million and a half entries of no size each: nothing to unpack, yet each entry
    // would become a record in memory.
    const empty = pdfWithStream("/Type /XRef /W [0 0 0] /Index [0 1500000] /Size 1500000", new Uint8Array());
    await expect(checkUpload(file(empty, "xref.pdf"))).rejects.toThrow(`xref.pdf: ${tooLarge}`);
    // An object list claiming a million objects in a few bytes.
    const claims = pdfWithStream("/Type /ObjStm /N 1000000 /First 4", new Uint8Array(Buffer.from("9 0 null")));
    await expect(checkUpload(file(claims, "objects.pdf"))).rejects.toThrow(tooLarge);
    // Packed six times over: a few bytes, many unpackers in a row.
    let packed: Uint8Array = Buffer.from("9 0 null");
    for (let k = 0; k < 6; k++) packed = deflateSync(packed);
    const chain = pdfWithStream(`/Type /ObjStm /N 1 /First 4 /Filter [${"/FlateDecode ".repeat(6)}]`, packed);
    await expect(checkUpload(file(chain, "chain.pdf"))).rejects.toThrow(tooLarge);
    // Real lists pass: a cross-reference list sized by its entries, and an object list packed once.
    const xref = new Uint8Array(5 * 3);
    expect(
      (await checkUpload(file(pdfWithStream("/Type /XRef /W [1 3 1] /Index [100 3] /Size 103", xref), "ok.pdf")))
        .pageCount,
    ).toBe(1);
    const once = pdfWithStream(
      "/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode",
      deflateSync(Buffer.from("9 0 null")),
    );
    expect((await checkUpload(file(once, "once.pdf"))).pageCount).toBe(1);
  }, 60_000);

  it("counts pages without walking a branch twice, and refuses a PDF holding more values than an upload may", async () => {
    // Branches that all lead to one sub-branch: walked naively, the count multiplies at every level.
    const wide = (ref: number) => Array.from({ length: 200 }, () => `${ref} 0 R`).join(" ");
    const shared = pdfFrom([
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${wide(3)}] /Count 40000 >>`,
      `<< /Type /Pages /Kids [${wide(4)}] /Count 200 >>`,
      "<< /Type /Page /MediaBox [0 0 10 10] >>",
    ]);
    await expect(checkUpload(file(shared, "tree.pdf"))).rejects.toThrow(
      "tree.pdf: this PDF cannot be read. Remove its password or use clear photos.",
    );
    // A page tree deeper than any real one.
    const deep = pdfFrom([
      "<< /Type /Catalog /Pages 2 0 R >>",
      ...Array.from({ length: 60 }, (_, k) => `<< /Type /Pages /Kids [${k + 3} 0 R] /Count 1 >>`),
      "<< /Type /Page /MediaBox [0 0 10 10] >>",
    ]);
    await expect(checkUpload(file(deep, "deep.pdf"))).rejects.toThrow("this PDF cannot be read");
    // 600,000 values in one list: about a megabyte of file, each value a record in memory.
    const values = pdfFrom([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /MediaBox [0 0 10 10] >>",
      `[${"0 ".repeat(600_000)}]`,
    ]);
    await expect(checkUpload(file(values, "values.pdf"))).rejects.toThrow("this PDF is too large to open safely");
    // A two-level tree of 5 pages, each reached once, is counted.
    const five = pdfFrom([
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 5 >>",
      "<< /Type /Pages /Kids [5 0 R 6 0 R 7 0 R] /Count 3 >>",
      "<< /Type /Pages /Kids [8 0 R 9 0 R] /Count 2 >>",
      ...Array.from({ length: 5 }, () => "<< /Type /Page /MediaBox [0 0 10 10] >>"),
    ]);
    expect((await checkUpload(file(five, "five.pdf"))).pageCount).toBe(5);
  }, 60_000);

  it("refuses many page branches leading through one shared list of missing pages", async () => {
    // 2,000 branches that each lead through one shared list of 2,000 pages that do not exist.
    const missing = Array.from({ length: 2000 }, (_, k) => `${k + 9000} 0 R`).join(" ");
    const branches = Array.from({ length: 2000 }, (_, k) => `${k + 4} 0 R`).join(" ");
    const sharedList = pdfFrom([
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Kids [${branches}] /Count 1 >>`,
      `[${missing}]`,
      ...Array.from({ length: 2000 }, () => "<< /Type /Pages /Kids 3 0 R /Count 0 >>"),
    ]);
    await expect(checkUpload(file(sharedList, "list.pdf"))).rejects.toThrow("list.pdf: this PDF cannot be read");
  }, 60_000);

  it("counts each entry of a plain reference table against the limit", async () => {
    // A plain reference table of 400,000 entries, each a record in memory.
    const table = `xref\n0 400000\n${"0000000000 65535 f\r\n".repeat(400_000)}`;
    const withTable = Buffer.concat([
      Buffer.from(pdfFrom(onePage)).subarray(0, -"trailer\n<< /Root 1 0 R /Size 4 >>\n%%EOF\n".length),
      Buffer.from(`${table}trailer\n<< /Root 1 0 R /Size 4 >>\n%%EOF\n`, "latin1"),
    ]);
    await expect(checkUpload(file(new Uint8Array(withTable), "table.pdf"))).rejects.toThrow(
      "this PDF is too large to open safely",
    );
  }, 60_000);

  it("limits how far the library may search for the ends of packed parts", async () => {
    // 3,000 packed parts with no end: the library searches the rest of the file for each one's end.
    const unended = pdfFrom([...onePage, ...Array.from({ length: 3000 }, () => "<< >>\nstream\nx")]);
    const started = Date.now();
    await expect(checkUpload(file(unended, "unended.pdf"))).rejects.toThrow("this PDF is too large to open safely");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 120_000);

  it("limits how often the library may go back over a file: a part whose length points backwards", async () => {
    // A long comment near the start, then 100 packed parts whose lengths point back to it.
    const head = `%PDF-1.7\n\n\n%${"c".repeat(1_000_000)}\nendstream\n`;
    const back = 10; // where the comment's blank lines start
    let body = head + onePage.map((o, k) => `${k + 1} 0 obj\n${o}\nendobj\n`).join("");
    for (let k = 4; k < 104; k++) {
      const before = `${k} 0 obj\n<< /Length `;
      const after = ` >>\nstream\n`;
      const start = body.length + before.length + 10 + after.length;
      body += `${before}-${String(start - back).padStart(9, "0")}${after}\nendstream\nendobj\n`;
    }
    const pdf = new Uint8Array(Buffer.from(`${body}trailer\n<< /Root 1 0 R /Size 104 >>\n%%EOF\n`, "latin1"));
    const started = Date.now();
    await expect(checkUpload(file(pdf, "back.pdf"))).rejects.toThrow("this PDF is too large to open safely");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("limits how often the library may go back over a file: values left open", async () => {
    // 3,000 strings never closed: each is read to the end of the file, then the library goes back.
    const open = pdfFrom([...onePage, ...Array.from({ length: 3000 }, () => "(x")]);
    const started = Date.now();
    await expect(checkUpload(file(open, "open.pdf"))).rejects.toThrow("this PDF is too large to open safely");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("limits how often the library may go back over a file: a long run of digits", async () => {
    // Junk, then a run of 300,000 digits the library tries to read as an object number again and again.
    const tail = `x${"1".repeat(300_000)}\n`;
    const digits = new Uint8Array(Buffer.concat([Buffer.from(pdfFrom(onePage)), Buffer.from(tail, "latin1")]));
    const started = Date.now();
    await expect(checkUpload(file(digits, "digits.pdf"))).rejects.toThrow("this PDF is too large to open safely");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 60_000);

  it("keeps the earlier answers for empty, large, unknown and unreadable files, and counts PDF pages", async () => {
    await expect(checkUpload(file(new Uint8Array(), "empty.jpg"))).rejects.toThrow("empty.jpg is empty.");
    await expect(checkUpload(file(new Uint8Array(10 * 1024 * 1024 + 1), "large.jpg"))).rejects.toThrow(
      "large.jpg is larger than 10 MB.",
    );
    await expect(checkUpload(file(new Uint8Array(64).fill(7), "IMG.HEIC"))).rejects.toThrow(
      "IMG.HEIC cannot be used. Add a JPG or PNG photo, or a PDF.",
    );
    await expect(checkUpload(file(new Uint8Array(ascii("%PDF-1.7 nothing")), "broken.pdf"))).rejects.toThrow(
      "broken.pdf: this PDF cannot be read. Remove its password or use clear photos.",
    );
    const pdf = await PDFDocument.create();
    for (let i = 0; i < 21; i++) pdf.addPage();
    await expect(checkUpload(file(await pdf.save(), "long.pdf"))).rejects.toThrow(
      "long.pdf has more than 20 pages. Split it into smaller files.",
    );
    pdf.removePage(20);
    pdf.removePage(19);
    expect((await checkUpload(file(await pdf.save(), "ok.pdf"))).pageCount).toBe(19);
  });
});
