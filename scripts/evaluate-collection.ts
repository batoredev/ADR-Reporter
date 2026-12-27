// How well does the app read the photos of the collection kit? Compares every photo with what a person wrote down in
// the kit's sheets, and counts above all the wrong values the reporter is not warned about.
//   npm run ai:evaluate-collection -- --dir="C:/path/to/collection" [--cases=C001,C002] [--check]
// The folder holds images.csv, medicines.csv, ingredients.csv and the photos, and stays outside the project. --check
// only checks the sheets and reads nothing. Each run writes a new results-<time> folder there and changes nothing else.
// With AI_REPLY_CACHE set (see cached-models.ts) a second run after a change to the rules takes seconds.
import "dotenv/config";
import "./cached-models";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chatExtractionSchema, type ChatExtraction } from "../src/lib/domain/chat-extraction";
import { configuredProviders } from "../src/server/ai/provider";
import { scorePhoto, summary, type Reading, type Scored, type Value } from "./collection/score";
import { readCollection } from "./collection/sheets";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const typeOf = (file: string) => (/\.jpe?g$/i.test(file) ? "image/jpeg" : /\.png$/i.test(file) ? "image/png" : null);

/** What the app read, under the names of the sheets. */
function reading(output: ChatExtraction): Reading {
  const medicines = output.medications.map((m, i) => {
    const composition = output.extraFields.find(
      (f) => f.field === "composition" && (f.medicationIndex ?? 0) === i,
    )?.reading;
    const { name, manufacturer, batchLot: batch, expiryDate: expiry, dose, route, frequency, duration } = m;
    const read = { name, composition, manufacturer, batch, expiry, dose, route, frequency, duration };
    return Object.fromEntries(
      Object.entries(read).flatMap(([field, v]): [string, Value][] =>
        v?.value ? [[field, { value: v.value, warned: v.uncertain }]] : [],
      ),
    );
  });
  return { medicines };
}

const cell = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

async function main() {
  const dir = arg("dir");
  if (!dir) throw new Error('Give the collection folder with --dir="C:/path/to/collection".');
  const inside = path.relative(process.cwd(), path.resolve(dir));
  if (!inside.startsWith("..") && !path.isAbsolute(inside) && !/^(?:test-results|ml[\\/]data)[\\/]/.test(inside))
    throw new Error("Keep the photos outside the project folder: it is published on GitHub.");
  const sheet = (name: string) => {
    const file = path.join(dir, `${name}.csv`);
    if (!existsSync(file)) throw new Error(`${file} is missing.`);
    return readFileSync(file, "utf8");
  };
  const { photos, problems } = readCollection(
    { images: sheet("images"), medicines: sheet("medicines"), ingredients: sheet("ingredients") },
    readdirSync(dir).filter(typeOf),
  );
  console.log(`${photos.length} photos, ${problems.length} problems in the sheets`);
  for (const p of problems) console.log(`  ${p}`);
  if (process.argv.includes("--check")) return;

  const provider = configuredProviders()[0];
  if (!provider) throw new Error("No AI service is configured.");
  const only = arg("cases")?.split(",");
  const scored: Scored[] = [];
  const failed: string[] = [];
  for (const photo of photos) {
    if ((only && !only.includes(photo.caseId)) || !existsSync(path.join(dir, photo.filename)) || !photo.lines.length)
      continue;
    let read: Reading;
    try {
      const { output } = await provider.generate({
        ...{ task: "extract-document", system: "", prompt: "", schema: chatExtractionSchema },
        document: {
          bytes: new Uint8Array(readFileSync(path.join(dir, photo.filename))),
          mimeType: typeOf(photo.filename)!,
        },
      });
      read = reading(output);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // The model being away says nothing about the photo.
      if (!/could not be read reliably/i.test(reason)) {
        failed.push(`${photo.filename}: not read, ${reason.slice(0, 120)}`);
        console.log(`${photo.filename}: NOT READ, ${reason.slice(0, 120)}`);
        continue;
      }
      read = { medicines: [], refused: reason };
    }
    const result = scorePhoto(photo, read);
    scored.push(result);
    const bad = result.items.filter((i) => i.mark !== "right");
    console.log(
      `${photo.filename}: ${result.refused ? "given back as unreadable" : `${result.items.length - bad.length} of ${result.items.length} right`}` +
        bad
          .map(
            (i) => `\n    ${i.silent ? "NO WARNING " : ""}${i.mark} ${i.field}: "${i.actual}", photo "${i.expected}"`,
          )
          .join(""),
    );
  }
  const text = summary(scored, [...problems, ...failed]);
  const out = path.join(dir, `results-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "")}`);
  mkdirSync(out);
  writeFileSync(path.join(out, "summary.md"), `${text}\n\nModel: ${provider.model}\n`);
  const columns = ["photo", "line", "field", "mark", "silent", "expected", "actual"] as const;
  const lines = scored.flatMap((s) => s.items.map((i) => columns.map((c) => cell(String(i[c]))).join(",")));
  // The mark at the start makes Excel read accents correctly.
  writeFileSync(path.join(out, "every-field.csv"), `\uFEFF${[columns.join(","), ...lines].join("\r\n")}\r\n`);
  console.log(`\n${text}\n\nSaved in ${out}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
