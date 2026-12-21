import { describe, expect, it } from "vitest";
import { jpegOrientation, sharpness, uploadBatches } from "@/lib/api/prepare-photo";

/** The start of a JPEG whose camera stored the given turn, as phones write it; `little` is the order of its bytes. */
function jpeg(turn: number | null, little = true) {
  const n = (value: number, size: number) => {
    const bytes = Array.from({ length: size }, (_, i) => (value >> (8 * i)) & 255);
    return little ? bytes : bytes.reverse();
  };
  const tiff = [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...[...n(42, 2), ...n(8, 4), ...n(2, 2)],
    ...[...n(0x010f, 2), ...n(2, 2), ...n(4, 4), ...n(0, 4)],
    ...[...n(0x0112, 2), ...n(3, 2), ...n(1, 4), ...n(turn ?? 1, 2), 0, 0],
    ...n(0, 4),
  ];
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const jfif = [0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const app1 = turn === null ? [] : [0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255, ...exif];
  return new Uint8Array([0xff, 0xd8, ...jfif, ...app1, 0xff, 0xda, 0, 2, 1, 2, 3]);
}

describe("preparing photos for upload", () => {
  it("finds how the phone was held, in both byte orders", () => {
    for (const turn of [1, 3, 6, 8])
      for (const little of [true, false]) expect(jpegOrientation(jpeg(turn, little))).toBe(turn);
  });

  it("takes a photo without that note, or a damaged one, as upright", () => {
    expect(jpegOrientation(jpeg(null))).toBe(1);
    expect(jpegOrientation(jpeg(6).slice(0, 40))).toBe(1);
    expect(jpegOrientation(jpeg(77))).toBe(1);
    expect(jpegOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
    expect(jpegOrientation(new Uint8Array())).toBe(1);
  });

  it("splits many files into uploads the server accepts, in their order", () => {
    const file = (name: string, mb: number) => ({ name, size: mb * 1024 * 1024 }) as File;
    const names = (batches: File[][]) => batches.map((b) => b.map((f) => f.name));
    const small = Array.from({ length: 45 }, (_, i) => file(`${i}`, 1));
    expect(uploadBatches(small).map((b) => b.length)).toEqual([20, 20, 5]);
    expect(uploadBatches(small).flat()).toEqual(small);
    expect(names(uploadBatches([file("a", 9), ...["b", "c", "d", "e", "f"].map((n) => file(n, 9))]))).toEqual([
      ["a", "b", "c", "d", "e"],
      ["f"],
    ]);
    expect(uploadBatches([])).toEqual([]);
  });

  it("tells sharp print on part of a photo from a blurred or a dark photo", () => {
    const size = 400;
    const photo = (at: (x: number, y: number) => number) => {
      const data = new Uint8ClampedArray(size * size * 4);
      for (let i = 0; i < size * size; i++) data.fill(at(i % size, Math.floor(i / size)), i * 4, i * 4 + 3);
      return sharpness(data, size, size);
    };
    const strip = (x: number, y: number) => x > 80 && x < 320 && y > 80 && y < 320;
    // Letters are three pixels wide; out of focus the same letters become soft waves.
    const print = (x: number, y: number) => (strip(x, y) && x % 6 < 3 !== y % 8 < 4 ? 40 : 200);
    const fade = (d: number) => 1 / (1 + Math.exp(-d / 6));
    const inside = (x: number, y: number) => fade(x - 80) * fade(320 - x) * fade(y - 80) * fade(320 - y);
    const soft = (x: number, y: number) => 200 - inside(x, y) * (80 + 10 * Math.sin(x / 5) * Math.sin(y / 5));
    expect(photo(print)).toBeGreaterThan(100);
    expect(photo(soft)).toBeLessThan(20);
    expect(photo((x, y) => print(x, y) / 60)).toBeLessThan(20);
    expect(photo(() => 128)).toBe(0);
  });
});
