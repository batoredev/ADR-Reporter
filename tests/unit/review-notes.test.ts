import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ReviewNotes } from "@/components/report-chat/report-summary";
import type { ChatNote } from "@/lib/domain/report-chat";
import type { ReportSummary } from "@/server/workflow/report-summary";

const note = (kind: ChatNote["kind"], documentId?: string): ChatNote => ({
  key: `k-${kind}`,
  kind,
  label: "rx.jpg",
  value: "",
  message: "A message.",
  documentId,
});
const review = (...attention: ChatNote[]) => ({ attention, info: [] }) as unknown as ReportSummary;
const render = (r: ReportSummary) =>
  renderToStaticMarkup(createElement(ReviewNotes, { review: r, onBelongs: () => {}, onLeaveOut: () => {} }));

it("offers both answers for a photo of another patient, and says it must be answered before submitting", () => {
  const html = render(review(note("HELD", "doc-1")));
  expect(html).toContain("Confirm same patient and add details");
  expect(html).toContain("Not this patient: leave it out");
  expect(html).toContain("Confirm or leave out each photo of another patient before submitting.");
  expect(html).not.toContain("No other action is needed");
});

it("needs nothing more than corrections when no photo is held", () => {
  const html = render(review(note("UNCLEAR")));
  expect(html).not.toContain("Not this patient: leave it out");
  expect(html).toContain("Correct any errors in the form. No other action is needed.");
});
