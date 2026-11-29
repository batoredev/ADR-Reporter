// Shows how the two-step reader read a photo: the vision model's transcript (de-identified, as kept for learning)
// and the medicines it took from it. For finding out why a name or date came out wrong.
//   npx tsx --conditions=react-server scripts/explain-reading.ts <photo> [<photo> ...]
import { readFileSync } from "node:fs";
import { chatExtractionSchema } from "../src/lib/domain/chat-extraction";
import { configuredProviders } from "../src/server/ai/provider";

async function main() {
  process.env.LEARN_FROM_REPORTS = "on";
  const provider = configuredProviders()[0];
  if (!provider) throw new Error("No AI service is configured.");
  for (const path of process.argv.slice(2)) {
    const mimeType = /\.png$/i.test(path) ? "image/png" : "image/jpeg";
    try {
      const { output, meta } = await provider.generate({
        task: "extract-document",
        system: "",
        prompt: "",
        document: { bytes: new Uint8Array(readFileSync(path)), mimeType },
        schema: chatExtractionSchema,
      });
      const learning = (meta as { learning?: { transcript?: string } }).learning;
      console.log(`##### ${path}`);
      console.log(learning?.transcript ?? "(no transcript: this provider does not read in two steps)");
      console.log("--- medicines");
      output.medications.forEach((m, i) =>
        console.log(
          `${i}: name=${m.name.value ?? "-"}${m.name.uncertain ? " (flagged)" : ""} maker=${m.manufacturer.value ?? "-"} ` +
            `batch=${m.batchLot.value ?? "-"} expiry=${m.expiryDate.value ?? "-"} | ` +
            output.extraFields
              .filter((f) => f.medicationIndex === i)
              .map((f) => `${f.field}=${f.reading.value}`)
              .join("; "),
        ),
      );
    } catch (error) {
      console.log(`##### ${path}\n${String(error).slice(0, 200)}`);
    }
  }
}

void main();
