import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { preparePdfPages } from "@/lib/api/prepare-pdf";

/** The PDF reader as the browser gives it; each test says how far it gets. */
const pdfjs = vi.hoisted(() => ({
  version: "test",
  GlobalWorkerOptions: {} as Record<string, unknown>,
  getDocument: vi.fn(),
  ended: 0,
}));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  ...pdfjs,
  PDFWorker: class {
    destroy() {
      pdfjs.ended++;
    }
  },
}));

const never = <T>() => new Promise<T>(() => undefined);
const task = (promise: Promise<unknown>, destroy: () => Promise<void> = async () => undefined) => ({
  promise,
  destroy: vi.fn(destroy),
});
const page = (draw: () => Promise<void>) => ({
  getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
  render: () => ({ promise: draw() }),
  cleanup: () => undefined,
});
const browser = { visibilityState: "visible" };

beforeEach(() => {
  vi.useFakeTimers();
  pdfjs.ended = 0;
  browser.visibilityState = "visible";
  vi.stubGlobal("document", {
    get visibilityState() {
      return browser.visibilityState;
    },
    createElement: () => ({
      toBlob: (done: (b: Blob) => void) => done(new Blob(["page"], { type: "image/jpeg" })),
    }),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** How preparing ended, or "still working" after the given seconds. */
async function after(seconds: number, work: Promise<unknown>) {
  let end = "still working";
  work.then(
    () => (end = "done"),
    (e: Error) => (end = e.message),
  );
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  return end;
}
const prepare = (save = async (pageNumber: number, file: File) => void [pageNumber, file]) =>
  preparePdfPages(new Blob(["pdf"]), [1], save, () => undefined);

describe("preparing the pages of a PDF", () => {
  it("gives up a PDF that never opens, and ends its reader even when that never answers", async () => {
    pdfjs.getDocument.mockReturnValue(task(never(), never));
    const work = prepare();
    expect(await after(50, work)).toBe("still working");
    expect(await after(30, work)).toBe("It takes too long to open.");
    expect(pdfjs.ended).toBe(1);
  });

  it("gives up a page that is never drawn", async () => {
    pdfjs.getDocument.mockReturnValue(task(Promise.resolve({ numPages: 1, getPage: async () => page(never) })));
    expect(await after(80, prepare())).toBe("Page 1 takes too long to draw.");
    expect(pdfjs.ended).toBe(1);
  });

  it("does not count the time in which the reporter looks at another tab: nothing is drawn there", async () => {
    let drawn: () => void = () => undefined;
    const drawing = new Promise<void>((done) => (drawn = done));
    pdfjs.getDocument.mockReturnValue(task(Promise.resolve({ numPages: 1, getPage: async () => page(() => drawing) })));
    const saved: number[] = [];
    const work = prepare(async (pageNumber) => void saved.push(pageNumber));
    browser.visibilityState = "hidden";
    expect(await after(600, work)).toBe("still working");
    browser.visibilityState = "visible";
    drawn();
    expect(await after(1, work)).toBe("done");
    expect(saved).toEqual([1]);
  });

  it("gives a slow upload the time it needs", async () => {
    pdfjs.getDocument.mockReturnValue(
      task(Promise.resolve({ numPages: 1, getPage: async () => page(async () => undefined) })),
    );
    const slow = () => new Promise<undefined>((done) => setTimeout(() => done(undefined), 200_000));
    const work = prepare(slow);
    expect(await after(190, work)).toBe("still working");
    expect(await after(20, work)).toBe("done");
  });
});
