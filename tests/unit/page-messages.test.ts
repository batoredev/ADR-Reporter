import { describe, expect, it } from "vitest";
import { PAGE_MESSAGES, unreadPagesMessage } from "@/lib/domain/page-messages";

const page = (pageNumber: number, errorMessage: string | null) => ({ pageNumber, errorMessage });
const photo = { name: "strip.jpg", pageCount: 1, photo: true };
const pdf = (pageCount: number) => ({ name: "discharge.pdf", pageCount, photo: false });

describe("what the conversation says about pages that could not be read", () => {
  it("a photo", () => {
    expect(unreadPagesMessage(photo, [page(1, PAGE_MESSAGES.UNREADABLE)])).toBe(
      "strip.jpg is not clear enough to read. Take a closer photo in good light, or type its details here.",
    );
    expect(unreadPagesMessage(photo, [page(1, PAGE_MESSAGES.FAILED)])).toBe(
      "strip.jpg could not be read. Retry it under Files, or type its details here.",
    );
    expect(unreadPagesMessage(photo, [page(1, PAGE_MESSAGES.UNAVAILABLE)])).toBe(
      "Photos cannot be read at the moment. Type the details of strip.jpg here instead.",
    );
  });

  it("a whole PDF, with one page or several", () => {
    expect(unreadPagesMessage(pdf(1), [page(1, PAGE_MESSAGES.UNREADABLE)])).toBe(
      "discharge.pdf is not clear enough to read. Add a clear photo of it, or type its details here.",
    );
    expect(
      unreadPagesMessage(
        pdf(2),
        [1, 2].map((n) => page(n, PAGE_MESSAGES.NOT_OPENED)),
      ),
    ).toBe("discharge.pdf could not be opened. Add clear photos of its pages, or type its details here.");
  });

  it("some pages of a PDF, in order and by reason", () => {
    expect(unreadPagesMessage(pdf(4), [page(2, PAGE_MESSAGES.UNREADABLE)])).toBe(
      "Page 2 of discharge.pdf is not clear enough to read. Add a clear photo of it, or type its details here.",
    );
    expect(
      unreadPagesMessage(pdf(5), [
        page(4, PAGE_MESSAGES.UNREADABLE),
        page(3, PAGE_MESSAGES.FAILED),
        page(1, PAGE_MESSAGES.UNREADABLE),
        page(2, PAGE_MESSAGES.UNREADABLE),
      ]),
    ).toBe(
      "Pages 1, 2 and 4 of discharge.pdf are not clear enough to read. Add clear photos of them, or type their details here. " +
        "Page 3 of discharge.pdf could not be read. Retry it under Files, or type its details here.",
    );
    expect(
      unreadPagesMessage(
        pdf(3),
        [1, 3].map((n) => page(n, PAGE_MESSAGES.UNAVAILABLE)),
      ),
    ).toBe("Photos cannot be read at the moment. Type the details of pages 1 and 3 of discharge.pdf here instead.");
  });

  it("a reason it does not know counts as not read", () => {
    for (const reason of [null, "Reading was interrupted."])
      expect(unreadPagesMessage(photo, [page(1, reason)])).toMatch(/^strip\.jpg could not be read\. Retry it/);
  });
});
