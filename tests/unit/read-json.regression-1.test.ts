// Regression: ISSUE-004 — text with an invisible null character could not be saved ("Something went wrong on the server")
// Found by /qa on 2026-12-19
// Report: .gstack/qa-reports/qa-report-adr-reporter-2026-12-19.md
import { expect, it } from "vitest";
import { readJson } from "@/server/api/http";

it("drops null characters, which the database cannot store, and keeps every other character", async () => {
  const sent = { values: { note: "a\u0000b चकत्ते 🙂\n", rows: [{ name: "\u0000" }] }, lockVersion: 3 };
  const request = new Request("http://localhost/api", { method: "POST", body: JSON.stringify(sent) });
  expect(await readJson(request)).toEqual({
    values: { note: "ab चकत्ते 🙂\n", rows: [{ name: "" }] },
    lockVersion: 3,
  });
});
