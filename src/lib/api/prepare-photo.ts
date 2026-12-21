import { UPLOAD_LIMITS } from "@/lib/domain/report-chat";

/**
 * Photos are sent with at most eight megapixels, the size of the box photos the reader was scored on. The reader makes
 * its own smaller copy, so sending less saves it no time: at three megapixels it took as long, and on one of 25 boxes it
 * named another ingredient where light hid part of the word.
 */
const PIXELS = 8_000_000;
/** Below this, print is blurred: 608 real pack photos were all above 40, and blurred copies mostly below 20. */
const BLURRED = 20;

export const isPdf = (file: { name: string; type: string }) =>
  file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** How the camera was held, as a JPEG notes it (1 is upright). Anything unreadable counts as upright. */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (view.getUint16(0) !== 0xffd8) return 1;
    for (let at = 2; view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda; at += 2 + view.getUint16(at + 2)) {
      if (view.getUint16(at) !== 0xffe1 || view.getUint32(at + 4) !== 0x45786966) continue;
      const tiff = at + 10;
      const little = view.getUint16(tiff) === 0x4949;
      const list = tiff + view.getUint32(tiff + 4, little);
      for (let i = 0; i < view.getUint16(list, little); i++) {
        const entry = list + 2 + i * 12;
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const turn = view.getUint16(entry + 8, little);
        return turn >= 1 && turn <= 8 ? turn : 1;
      }
    }
  } catch {
    // The note is cut off or damaged.
  }
  return 1;
}

/**
 * How sharp the sharpest tenth of a photo is (RGBA pixels). Only that part counts: a strip on a plain table is a good
 * photo although most of the picture is empty.
 */
export function sharpness(rgba: Uint8ClampedArray, width: number, height: number): number {
  const grey = new Float32Array(width * height);
  for (let i = 0; i < grey.length; i++)
    grey[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  const parts = 10;
  const tiles: number[] = [];
  const edge = (part: number, size: number) => 1 + Math.floor((part * (size - 2)) / parts);
  for (let row = 0; row < parts; row++)
    for (let column = 0; column < parts; column++) {
      let n = 0,
        sum = 0,
        squares = 0;
      for (let y = edge(row, height); y < edge(row + 1, height); y++)
        for (let x = edge(column, width); x < edge(column + 1, width); x++) {
          const i = y * width + x;
          const change = 4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - width] - grey[i + width];
          n++;
          sum += change;
          squares += change * change;
        }
      tiles.push(n ? squares / n - (sum / n) ** 2 : 0);
    }
  return tiles.sort((a, b) => a - b)[89];
}

/** Splits files into uploads that each stay within the server's limits, in the order they were chosen. */
export function uploadBatches(files: File[]): File[][] {
  const batches: File[][] = [];
  let bytes = 0;
  for (const file of files) {
    const last = batches.at(-1);
    if (last && last.length < UPLOAD_LIMITS.files && bytes + file.size <= UPLOAD_LIMITS.batchBytes) {
      last.push(file);
      bytes += file.size;
    } else {
      batches.push([file]);
      bytes = file.size;
    }
  }
  return batches;
}

function open(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    const end = (done: () => void) => () => {
      URL.revokeObjectURL(url);
      done();
    };
    image.onload = end(() => resolve(image));
    image.onerror = end(() => reject(new Error("The browser cannot open this picture.")));
    image.src = url;
  });
}

/** The photo, upright and at most `scale` times its size. Browsers apply the camera's turn when they draw. */
function draw(image: HTMLImageElement, scale: number, readBack = false) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: readBack })!;
  context.imageSmoothingQuality = "high";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

/**
 * Makes a chosen file ready to send: photos upright, of a sensible size and as JPG. PDFs stay as they are. Throws a
 * sentence for the reporter when the file cannot be used.
 */
export async function prepareFile(file: File): Promise<{ file: File; blurred: boolean }> {
  const tooLarge = `“${file.name}” is larger than 10 MB. Send a smaller copy.`;
  if (isPdf(file)) {
    if (file.size > UPLOAD_LIMITS.fileBytes) throw new Error(tooLarge);
    return { file, blurred: false };
  }
  const photo = file.type.startsWith("image/") || /\.(jpe?g|png|webp|hei[cf]|bmp|gif|avif)$/i.test(file.name);
  if (!photo) throw new Error(`“${file.name}” is not a photo or a PDF.`);
  let image: HTMLImageElement;
  try {
    image = await open(file);
  } catch {
    throw new Error(
      /hei[cf]/i.test(file.type + file.name)
        ? `“${file.name}” is in the iPhone format HEIC, which this browser cannot open. Send it as a JPG, or add it from the iPhone itself.`
        : `“${file.name}” is damaged or not a photo. Take the photo again.`,
    );
  }
  const [photoWidth, photoHeight] = [image.naturalWidth, image.naturalHeight];
  const small = draw(image, Math.min(1, 1000 / Math.max(photoWidth, photoHeight)), true);
  const { width, height } = small.canvas;
  const blurred = sharpness(small.context.getImageData(0, 0, width, height).data, width, height) < BLURRED;
  const asItIs =
    ["image/jpeg", "image/png"].includes(file.type) &&
    file.size <= UPLOAD_LIMITS.fileBytes &&
    photoWidth * photoHeight <= PIXELS &&
    jpegOrientation(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer())) === 1;
  if (asItIs) return { file, blurred };
  const { canvas } = draw(image, Math.min(1, Math.sqrt(PIXELS / (photoWidth * photoHeight))));
  const jpg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  // Phones keep little memory for pictures; give it back before the next photo.
  canvas.width = canvas.height = 0;
  if (!jpg) throw new Error(`“${file.name}” could not be prepared. Take the photo again.`);
  if (jpg.size > UPLOAD_LIMITS.fileBytes) throw new Error(tooLarge);
  const name = `${file.name.replace(/\.[^.]+$/, "")}.jpg`;
  return { file: new File([jpg], name, { type: "image/jpeg", lastModified: file.lastModified }), blurred };
}
