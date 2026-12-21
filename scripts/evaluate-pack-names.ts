// Does the reader get a medicine pack's brand name and composition right? Scores the app's reading path on phone photos
// of real medicine boxes (Kaggle "Mobile Captured Pharmaceutical Medication Packages", CC BY-SA 4.0). The true brand and
// contents of each photo, read by eye, are in samples/pack-names-benchmark.json (50 boxes the rules were written with)
// and samples/pack-names-unseen.json (25 other products, kept for checking rules on boxes they were not written with).
// A name is right when it contains the brand (letters and digits only, any case); a different name not flagged for
// checking counts as "wrong shown as certain". Contents are scored one by one: each ingredient printed on the photo must
// be in the composition (or the name), and each strength printed must be too, with its unit.
//   npm run ai:evaluate-pack-names [-- --set=unseen] [--limit=20]
import "./cached-models";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chatExtractionSchema } from "../src/lib/domain/chat-extraction";
import { configuredProviders } from "../src/server/ai/provider";

/** contents: [ingredient, strength] pairs printed on this photo; a strength is null when none is printed. */
type Photo = { id: number; file: string; brand: string; contents?: [string, string | null][] };
const OUT = "ml/data/pack-names-test";
const plain = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** Amounts in one wording: "12 µg" and "12mcg", "0.325 gm/5ml" and "0.325g/5 ml" are the same. */
const amounts = (s: string) =>
  s
    .toLowerCase()
    .replace(/[µμ]\s?g/g, "mcg")
    .replace(/\s+/g, "")
    .replace(/gm(?![a-z])/g, "g")
    .replace(/\/1ml/g, "/ml");
const hasAmount = (text: string, amount: string) =>
  new RegExp(`(?<![\\d.])${amounts(amount).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9%])`).test(
    // A space before each number keeps "B12 250 mcg" from becoming "b12250mcg".
    amounts(
      text
        .replace(/(?<=[^\d\s/])\s+(?=\d)/g, "|")
        .replace(/(?<=\d)\s+(?=\d)/g, "|")
        .replace(/(?<=[a-z%])\s+(?=[a-z])/gi, "|"),
    ),
  );
/** Words on a box that are not part of what the medicine is made of. */
const EXTRA =
  /\b(?:anti(?!oxidant)[a-z-]+|bronchodilator|spasmolytic|mucolytic|expectorant|analgesic|antibiotic|artificial|lubricant|sterile|broad|spectrum|sachets?\s+of|\d+\s+(?:film[\s-]coated\s+)?tablets?|pharma\w*|for\s+\w+|relie\w+)\b/i;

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
    let medicines = 1;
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
      const read = output.extraFields.find((f) => f.field === "composition" && (f.medicationIndex ?? 0) === index);
      composition = read?.reading.value ?? null;
      compositionUncertain = !!read?.reading.uncertain;
      uncertain = !!m?.name.uncertain;
    } catch (e) {
      error = String(e).slice(0, 100);
    }
    // A pack with no brand ("Ceftriaxone 1000 mg") is named by its composition, as the app does.
    const shown = name ?? composition;
    const right = !!shown && plain(shown).includes(plain(p.brand));
    tally.right += Number(right);
    if (name && !right && !uncertain) tally.wrongTrusted++;
    if (!shown) tally.missed++;
    if (right && uncertain) tally.flagged++;
    const problems: string[] = medicines > 1 ? [`${medicines} medicines from one pack`] : [];
    if (medicines > 1) tally.several++;
    const before = problems.length;
    if (p.contents?.length) {
      const all = `${name ?? ""} | ${composition ?? ""}`;
      for (const [ingredient, strength] of p.contents) {
        contents.ingredients++;
        if (plain(all).includes(plain(ingredient))) contents.found++;
        else problems.push(`no ${ingredient}`);
        if (!strength) continue;
        contents.strengths++;
        if (hasAmount(all, strength)) contents.strengthsFound++;
        else problems.push(`no ${strength}`);
      }
      contents.boxes++;
      if (problems.length === before) contents.whole++;
    } else if (p.contents && composition) {
      contents.invented++;
      problems.push("a composition this photo does not show");
    }
    if (composition && !compositionUncertain && problems.length > before) contents.wrongTrusted++;
    if (composition && EXTRA.test(composition)) {
      contents.extra++;
      problems.push("extra words");
    }
    results.push({
      id: p.id,
      brand: p.brand,
      name,
      composition,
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
    `== names right ${tally.right}/${photos.length}, wrong shown as certain ${tally.wrongTrusted}, no name ${tally.missed}, ` +
      `right but flagged ${tally.flagged}, more than one medicine ${tally.several}, ${Math.round((Date.now() - started) / photos.length / 1000)}s per photo`,
  );
  if (contents.boxes)
    console.log(
      `== contents complete on ${contents.whole}/${contents.boxes} boxes that print them; ingredients ${contents.found}/${contents.ingredients}, ` +
        `strengths ${contents.strengthsFound}/${contents.strengths}, with extra words ${contents.extra}, not on the photo ${contents.invented}, wrong or incomplete shown as certain ${contents.wrongTrusted}`,
    );
  mkdirSync(OUT, { recursive: true });
  // Each run keeps its own file, so a later run never replaces an earlier result.
  const when = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  writeFileSync(
    `${OUT}/results-${set === "benchmark" ? "" : `${set}-`}${provider.model.replace(/[^\w.-]+/g, "_")}-${when}.json`,
    JSON.stringify(results, null, 1),
  );
}

void main();
