// Does the reader get a medicine pack's brand name right? Scores the app's reading path on 50 phone photos of real
// medicine boxes (Kaggle "Mobile Captured Pharmaceutical Medication Packages", CC BY-SA 4.0) whose brands are listed
// in samples/pack-names-benchmark.json. A reading is right when its medicine name contains the brand (letters and
// digits only, any case); a different name not flagged for checking counts as "wrong shown as certain".
//   npm run ai:evaluate-pack-names [-- --limit=20]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chatExtractionSchema } from "../src/lib/domain/chat-extraction";
import { configuredProviders } from "../src/server/ai/provider";

type Photo = { id: number; file: string; brand: string };
const OUT = "ml/data/pack-names-test";
const plain = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function main() {
  const provider = configuredProviders()[0];
  if (!provider) throw new Error("No AI service is configured.");
  const bench = JSON.parse(readFileSync("samples/pack-names-benchmark.json", "utf8")) as {
    folder: string;
    photos: Photo[];
  };
  const limit = Number(process.argv.find((a) => a.startsWith("--limit="))?.slice(8)) || bench.photos.length;
  const photos = bench.photos.slice(0, limit);
  const tally = { right: 0, wrongTrusted: 0, missed: 0, withComposition: 0 };
  const results: Record<string, unknown>[] = [];
  const started = Date.now();
  for (const p of photos) {
    const begun = Date.now();
    let name: string | null = null;
    let composition: string | null = null;
    let uncertain = false;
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
      const m = output.medications[index];
      name = m?.name.value ?? null;
      composition =
        output.extraFields.find((f) => f.field === "composition" && (f.medicationIndex ?? 0) === index)?.reading
          .value ?? null;
      uncertain = !!m?.name.uncertain;
    } catch (e) {
      error = String(e).slice(0, 100);
    }
    const right = !!name && plain(name).includes(plain(p.brand));
    tally.right += Number(right);
    if (name && !right && !uncertain) tally.wrongTrusted++;
    if (!name) tally.missed++;
    if (composition) tally.withComposition++;
    results.push({
      id: p.id,
      brand: p.brand,
      name,
      composition,
      uncertain,
      error,
      seconds: Math.round((Date.now() - begun) / 1000),
    });
    console.log(
      `${String(p.id).padStart(2, "0")} ${p.brand}: ${name ?? "-"} ${right ? "ok" : "WRONG"}${uncertain ? " (flagged)" : ""}` +
        (composition ? ` | ${composition.slice(0, 60)}` : "") +
        (error ? ` | ${error}` : ""),
    );
  }
  console.log(
    `== names right ${tally.right}/${photos.length}, wrong shown as certain ${tally.wrongTrusted}, no name ${tally.missed}, ` +
      `composition read ${tally.withComposition}/${photos.length}, ${Math.round((Date.now() - started) / photos.length / 1000)}s per photo`,
  );
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/results-${provider.model.replace(/[^\w.-]+/g, "_")}.json`, JSON.stringify(results, null, 1));
}

void main();
