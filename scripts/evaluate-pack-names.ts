// Does the reader get a medicine pack's brand name and composition right? Scores the app's reading path on phone photos
// of real medicine boxes (Kaggle "Mobile Captured Pharmaceutical Medication Packages", CC BY-SA 4.0). The true brand and
// contents of each photo, read by eye, are in samples/pack-names-benchmark.json (50 boxes the rules were written with)
// and samples/pack-names-unseen.json (25 other products, kept for checking rules on boxes they were not written with).
// Report exact token matches. Count unparsed text as unresolved. Do not infer clinical accuracy from these scores.
//   npm run ai:evaluate-pack-names [-- --set=unseen] [--limit=20]
import "./cached-models";
import { exactBrand, scoreComposition } from "./pack-score";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chatExtractionSchema } from "../src/lib/domain/chat-extraction";
import { configuredProviders } from "../src/server/ai/provider";

/** contents: [ingredient, strength] pairs printed on this photo; a strength is null when none is printed. */
type Photo = { id: number; file: string; brand: string; contents?: [string, string | null][] };
const OUT = "ml/data/pack-names-test";
async function main() {
  const provider = configuredProviders()[0];
  if (!provider) throw new Error("No AI service is configured.");
  const set = process.argv.find((a) => a.startsWith("--set="))?.slice(6) ?? "benchmark";
  if (!/^[a-z]+$/.test(set)) throw new Error("--set is the last part of a samples/pack-names-*.json file name.");
  const bench = JSON.parse(readFileSync(`samples/pack-names-${set}.json`, "utf8")) as {
    folder: string;
    photos: Photo[];
  };
  const limit = Number(process.argv.find((a) => a.startsWith("--limit="))?.slice(8)) || bench.photos.length;
  const photos = bench.photos.slice(0, limit);
  const tally = { right: 0, wrongTrusted: 0, missed: 0, flagged: 0, several: 0 };
  const contents = {
    ingredients: 0,
    found: 0,
    strengths: 0,
    strengthsFound: 0,
    whole: 0,
    nameAndComposition: 0,
    boxes: 0,
    extra: 0,
    invented: 0,
    /** Wrong, incomplete or not on the photo, and shown without asking the reporter to check it. */
    wrongTrusted: 0,
  };
  const results: Record<string, unknown>[] = [];
  const started = Date.now();
  for (const p of photos) {
    const begun = Date.now();
    let name: string | null = null;
    let composition: string | null = null;
    let uncertain = false;
    let compositionUncertain = false;
    let medicines = 0;
    let repeatedComposition = false;
    let error: string | undefined;
    try {
      const { output } = await provider.generate({
        task: "extract-document",
        system: "",
        prompt: "",
        document: { bytes: new Uint8Array(readFileSync(`${bench.folder}/${p.file}`)), mimeType: "image/jpeg" },
        schema: chatExtractionSchema,
      });
      const index = Math.max(
        0,
        output.medications.findIndex((x) => x.name.value),
      );
      medicines = output.medications.length;
      const m = output.medications[index];
      name = m?.name.value ?? null;
      const readings = output.extraFields.filter((f) => f.field === "composition");
      const read = readings.find((f) => (f.medicationIndex ?? 0) === index);
      repeatedComposition = readings.length > 1 || (readings.length === 1 && !read);
      composition = read?.reading.value ?? null;
      compositionUncertain = !!read?.reading.uncertain;
      uncertain = !!m?.name.uncertain;
    } catch (e) {
      error = String(e).slice(0, 100);
    }
    // A pack with no brand ("Ceftriaxone 1000 mg") is named by its composition, as the app does.
    const shown = name ?? composition;
    const right = medicines === 1 && exactBrand(shown, p.brand);
    tally.right += Number(right);
    if (shown && !right && !(name ? uncertain : compositionUncertain)) tally.wrongTrusted++;
    if (!shown) tally.missed++;
    if (right && (name ? uncertain : compositionUncertain)) tally.flagged++;
    const problems: string[] = medicines > 1 ? [`${medicines} medicines from one pack`] : [];
    if (medicines > 1) tally.several++;
    if (repeatedComposition) problems.push("multiple or unassigned composition readings");
    let compositionExact: boolean | null = null;
    if (p.contents?.length) {
      const score = scoreComposition(composition, p.contents);
      contents.ingredients += p.contents.length;
      contents.found += score.found;
      contents.strengths += p.contents.filter(([, strength]) => strength).length;
      contents.strengthsFound += score.strengthsFound;
      contents.boxes++;
      problems.push(...score.problems);
      compositionExact = score.exact && !repeatedComposition && medicines === 1;
      if (compositionExact) contents.whole++;
      if (compositionExact && right) contents.nameAndComposition++;
      if (score.problems.some((reason) => reason.startsWith("extra"))) contents.extra++;
    } else if (p.contents && composition) {
      contents.invented++;
      problems.push("a composition this photo does not show");
    }
    if (composition && !compositionUncertain && problems.length) contents.wrongTrusted++;
    results.push({
      id: p.id,
      brand: p.brand,
      name,
      composition,
      medicines,
      nameExact: right,
      compositionExact,
      uncertain,
      compositionUncertain,
      problems,
      error,
      seconds: Math.round((Date.now() - begun) / 1000),
    });
    console.log(
      `${String(p.id).padStart(2, "0")} ${p.brand}: ${name ?? "-"} ${right ? "ok" : "WRONG"}${uncertain ? " (flagged)" : ""}` +
        (composition ? ` | ${composition.slice(0, 90)}${compositionUncertain ? " (flagged)" : ""}` : "") +
        (problems.length ? ` !! ${problems.join(", ")}` : "") +
        (error ? ` | ${error}` : ""),
    );
  }
  console.log(
    `== names exact ${tally.right}/${photos.length}, unmatched and unflagged ${tally.wrongTrusted}, no name ${tally.missed}, ` +
      `right but flagged ${tally.flagged}, more than one medicine ${tally.several}, ${Math.round((Date.now() - started) / photos.length / 1000)}s per photo`,
  );
  if (contents.boxes)
    console.log(
      `== exact name and composition together ${contents.nameAndComposition}/${contents.boxes} on boxes with printed ingredients, ` +
        `exact compositions ${contents.whole}/${contents.boxes}, ingredients ${contents.found}/${contents.ingredients}, ` +
        `strengths ${contents.strengthsFound}/${contents.strengths}, with unparsed text ${contents.extra}, not on the photo ${contents.invented}, unmatched and unflagged ${contents.wrongTrusted}`,
    );
  mkdirSync(OUT, { recursive: true });
  // Each run keeps its own file, so a later run never replaces an earlier result.
  const when = new Date().toISOString().replace(/[:T]/g, "-");
  writeFileSync(
    `${OUT}/results-${set === "benchmark" ? "" : `${set}-`}${provider.model.replace(/[^\w.-]+/g, "_")}-${when}.json`,
    JSON.stringify(results, null, 1),
  );
}

void main();
