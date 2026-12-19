// Regression: ISSUE-006 — the report's medicine details were not a valid list, so screen readers lost label and value pairs
// Found by /qa on 2026-12-19
// Report: .gstack/qa-reports/qa-report-adr-reporter-2026-12-19.md
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CaseSummary } from "@/components/case/case-summary";
import { snapshot } from "../fixtures/snapshot";

/** The contents of every <dl>, which may hold only label and value rows: no headings, paragraphs or inner lists. */
const lists = (html: string) => [...html.matchAll(/<dl[^>]*>([\s\S]*?)<\/dl>/g)].map((m) => m[1]);

it("keeps every label and value of a report inside a valid list", () => {
  const full = snapshot();
  const empty = { ...full, suspectedMedicines: [], concomitantProducts: [] };
  for (const s of [full, empty]) {
    const html = renderToStaticMarkup(createElement(CaseSummary, { snapshot: s }));
    const found = lists(html);
    expect(found.join("").match(/<dt/g)?.length).toBe(html.match(/<dt/g)?.length);
    for (const list of found) expect(list).not.toMatch(/<(p|h\d|dl)[ >]/);
  }
});
