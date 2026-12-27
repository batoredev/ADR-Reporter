/**
 * How long opening a PDF, or drawing one page, may take. A damaged file can keep the PDF reader busy for ever, and the
 * report's questions wait for it.
 */
const SECONDS = 60;

/** The PDF itself is at fault (damaged, locked, or a page that cannot be drawn), not the connection. */
export class PdfNotReadable extends Error {}
class TooSlow extends PdfNotReadable {}
/** The PDF reader itself did not load. An old browser never loads it, so waiting longer does not help. */
export class PdfReaderNotLoaded extends Error {}

/** Counts only the seconds in which the page is in view: browsers draw nothing in a tab in the background. */
function withinTime<T>(work: Promise<T>, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    let left = SECONDS;
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden" || --left > 0) return;
      clearInterval(timer);
      reject(new TooSlow(message));
    }, 1000);
    work.then(resolve, reject).finally(() => clearInterval(timer));
  });
}

/** Opens or draws; what goes wrong then is the PDF's fault, unless the PDF reader itself could not be loaded. */
async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/fake worker/i.test(message)) throw new PdfReaderNotLoaded(message);
    if (error instanceof PdfNotReadable) throw error;
    throw new PdfNotReadable(message);
  }
}

/**
 * Render every page locally; originals and page numbers remain the report's source of record. A page that cannot be
 * drawn does not keep the others from being saved: it is reported when they are done.
 */
export async function preparePdfPages(
  blob: Blob,
  pageNumbers: number[],
  save: (pageNumber: number, file: File) => Promise<void>,
  progress: (message: string) => void,
) {
  // The legacy build: the modern one needs Map.prototype.getOrInsertComputed, which many
  // current browsers (Safari, Firefox, Chrome before 2026 releases) do not have yet.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = `/pdfjs/pdf.worker-legacy-${pdfjs.version}.js`;
  const data = new Uint8Array(await blob.arrayBuffer());
  const worker = new pdfjs.PDFWorker();
  const task = pdfjs.getDocument({
    worker,
    data,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
  });
  try {
    const pdf = await reading(() => withinTime(task.promise, "It takes too long to open."));
    const draw = async (pageNumber: number) => {
      if (pageNumber < 1 || pageNumber > pdf.numPages) throw new Error("A saved page number does not match this PDF.");
      const tooSlow = `Page ${pageNumber} takes too long to draw.`;
      const page = await withinTime(pdf.getPage(pageNumber), tooSlow);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, 2400 / Math.max(base.width, base.height)) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await withinTime(page.render({ canvas, viewport, background: "rgb(255,255,255)" }).promise, tooSlow);
      let image: Blob | null = null;
      for (const quality of [0.92, 0.84, 0.75]) {
        image = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (image && image.size <= 2 * 1024 * 1024) break;
      }
      canvas.width = 0;
      canvas.height = 0;
      page.cleanup();
      if (!image || image.size > 2 * 1024 * 1024)
        throw new Error("This page could not be prepared clearly. Upload a clear photo of it instead.");
      return new File([image], `page-${pageNumber}.jpg`, { type: "image/jpeg" });
    };
    let undrawn: PdfNotReadable | undefined;
    for (const pageNumber of pageNumbers) {
      progress(`Preparing page ${pageNumber} of ${pdf.numPages}…`);
      let file: File;
      try {
        file = await reading(() => draw(pageNumber));
      } catch (error) {
        // After a page that takes for ever the PDF reader may be stuck, so the other pages are not tried.
        if (!(error instanceof PdfNotReadable) || error instanceof TooSlow) throw error;
        undrawn ??= error;
        continue;
      }
      await save(pageNumber, file);
    }
    if (undrawn) throw undrawn;
  } finally {
    // A stuck PDF reader never confirms that it has stopped, so it is ended after two seconds in any case.
    await Promise.race([task.destroy().catch(() => undefined), new Promise((done) => setTimeout(done, 2000))]);
    worker.destroy();
  }
}
