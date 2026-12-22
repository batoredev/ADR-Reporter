import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { checkUpload, IMAGE_LIMITS, imageSize } from "@/server/workflow/upload-check";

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
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    ...ascii("IHDR"),
    ...be32(width),
    ...be32(height),
    8,
    2,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...be32(0),
    ...ascii("IEND"),
    0xae,
    0x42,
    0x60,
    0x82,
  ]);
}
/** A whole JPEG (frame header, picture data, end mark) whose frame header claims a size. */
function jpegClaiming(width: number, height: number) {
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xc0,
    0x00,
    0x11,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
    0xff,
    0xda,
    0x00,
    0x0c,
    3,
    1,
    0,
    2,
    0x11,
    3,
    0x11,
    0,
    0x3f,
    0,
    0x12,
    0x34,
    0xff,
    0xd9,
  ]);
}

describe("one check for every upload", () => {
  it("reads the size of real PNG and JPEG photos, also with bytes after the end", async () => {
    expect(imageSize(await picture("png"), "png")).toEqual({ width: 400, height: 300 });
    expect(imageSize(await picture("jpeg", 640, 480), "jpg")).toEqual({ width: 640, height: 480 });
    const tail = new Uint8Array([...(await picture("jpeg")), ...ascii("photo-2.jpg")]);
    const checked = await checkUpload(file(tail, "photo-2.jpg"));
    expect(checked).toMatchObject({ pageCount: 1, name: "photo-2.jpg", type: { extension: "jpg" } });
  });

  it("refuses a photo cut off in the middle, as on a weak connection, and names it", async () => {
    const jpeg = await picture("jpeg");
    const png = await picture("png");
    await expect(checkUpload(file(jpeg.slice(0, jpeg.length >> 1), "strip.jpg"))).rejects.toThrow(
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
