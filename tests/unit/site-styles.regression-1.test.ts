// Regression: ISSUE-001 — building the site read the local model files in ml/ (25 GB) and ran out of system resources
// Found by /qa on 2026-12-19
// Report: .gstack/qa-reports/qa-report-adr-reporter-2026-12-19.md
import { readFileSync } from "node:fs";
import path from "node:path";
import tailwindLoader from "@tailwindcss/turbopack";
import { expect, it } from "vitest";

const root = process.cwd();
const stylesheet = path.join(root, "src/app/globals.css");

/** Runs the same loader the build uses and returns every folder it asks the build to watch (and so to read). */
function watchedFolders(): Promise<string[]> {
  const folders: string[] = [];
  return new Promise((resolve, reject) => {
    const context = {
      async: () => (error: Error | null) => (error ? reject(error) : resolve(folders)),
      getOptions: () => ({}),
      resource: stylesheet,
      resourcePath: stylesheet,
      addDependency: () => {},
      addContextDependency: (folder: string) => folders.push(path.relative(root, folder).replaceAll("\\", "/")),
    };
    const loader = tailwindLoader as unknown as (this: typeof context, source: string) => Promise<void>;
    loader.call(context, readFileSync(stylesheet, "utf8")).catch(reject);
  });
}

it("styles are collected from src/ only, so a build never reads model files or datasets", async () => {
  const folders = await watchedFolders();
  expect(folders).toContain("src/components");
  expect(folders.filter((f) => f !== "src" && !f.startsWith("src/"))).toEqual([]);
});
