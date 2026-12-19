// Regression: ISSUE-002 — one malformed web address stopped the API
// Found by /qa on 2026-12-19
// Report: .gstack/qa-reports/qa-report-adr-reporter-2026-12-19.md
import { expect, it } from "vitest";
import { handleApiRequest } from "@/server/api/handler";

it("answers a malformed address with 'not found' instead of failing", async () => {
  const response = await handleApiRequest(new Request("http://localhost/api/cases/%E0%A4%A"));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found." });
});
