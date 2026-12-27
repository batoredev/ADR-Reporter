import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { form } from "../fixtures/form";
import { extractedMedicationSchema } from "@/lib/domain/extraction";
import { chatExtractionSchema, type ChatExtraction } from "@/lib/domain/chat-extraction";
import { asInitials, tidyReading } from "@/lib/domain/extraction-quality";
import { nameForForm } from "@/lib/domain/long-text";
import { chatState, fitsForm, putFact, type ChatFact } from "@/lib/domain/report-chat";
import { AiError, configuredProviders, generateWithFallback } from "@/server/ai/provider";
import { replyJsonSchema } from "@/server/ai/json-schema";
import { parseReply } from "@/server/ai/types";

type Medicine = ChatExtraction["medications"][number];
const none = { value: null, sourceText: null, uncertain: false, approximate: false };
const medicine = (details: object) => ({
  ...Object.fromEntries(Object.keys(extractedMedicationSchema.shape).map((key) => [key, none])),
  ...details,
});
const schema = z.object({ medications: z.array(extractedMedicationSchema), count: z.string().max(5) });
const label = `Vitaplex capsule (${"Thiamine Mononitrate IP 10 mg, Riboflavin IP 10 mg, ".repeat(6)}colour: approved)`;

describe("a detail longer than its field", () => {
  const endless = `${label} `.repeat(4);
  const long = medicine({
    name: { ...none, value: endless, sourceText: endless },
    dose: { ...none, value: "1 capsule" },
  });

  it("a label is taken as printed, though the reader is asked for a name of 200 characters at most", () => {
    const name = { ...none, value: label, sourceText: label };
    const reply = parseReply(schema, JSON.stringify({ medications: [medicine({ name })], count: "1" }), "Test");
    expect(reply.medications[0].name).toEqual(name);
    const asked = JSON.stringify(replyJsonSchema(schema)).match(/"maxLength":\d+/g);
    expect(asked).toContain('"maxLength":200');
    expect(asked).not.toContain('"maxLength":1000');
  });

  it("is shortened and marked as unclear, and the rest of the page is kept", () => {
    const { medications } = parseReply(schema, JSON.stringify({ medications: [long], count: "1" }), "Test");
    expect(medications[0].name).toMatchObject({ uncertain: true, sourceText: long.name.sourceText });
    expect(medications[0].name.value).toMatch(/^Vitaplex capsule .*…$/);
    expect(medications[0].name.value!.length).toBeLessThanOrEqual(1000);
    expect(medications[0].dose).toMatchObject({ value: "1 capsule", uncertain: false });
  });

  it("another possible reading that is too long does not make the reading itself unclear", () => {
    const name = { ...none, value: "Vitaplex", sourceText: "Vitaplex", alternative: label };
    const reply = parseReply(schema, JSON.stringify({ medications: [medicine({ name })], count: "1" }), "Test");
    expect(reply.medications[0].name).toMatchObject({ value: "Vitaplex", uncertain: false });
  });

  it.each([
    ["a text that is no reading", { medications: [long], count: "123456" }],
    ["a wrong type beside it", { medications: [{ ...long, dose: 5 }], count: "1" }],
    ["no object at all", "text"],
  ])("%s is refused as before", (_what, reply) => {
    expect(() => parseReply(schema, JSON.stringify(reply), "Test")).toThrow(AiError);
  });

  it("holds for a provider that gives an object back", async () => {
    const generate = vi.fn().mockResolvedValue({ output: { medications: [long], count: "1" }, meta: {} });
    const { output } = await generateWithFallback(
      { task: "extract-document", system: "", prompt: "", schema },
      { providers: [{ name: "test", model: "test", generate } as never] },
    );
    expect(output.medications[0].name.uncertain).toBe(true);
  });
});

describe("a character the database cannot store", () => {
  it("is taken out of the reply, whole characters stay", async () => {
    const name = { ...none, value: "Dolo\0 650 \ud83d", sourceText: "Dolo\0 650 \ud83d\ude00 µg" };
    const generate = vi.fn().mockResolvedValue({
      output: { medications: [medicine({ name })], count: "1" },
      meta: { learning: { text: "a\0b" }, steps: 2 },
    });
    const { output, meta } = await generateWithFallback(
      { task: "extract-document", system: "", prompt: "", schema },
      { providers: [{ name: "test", model: "test", generate } as never] },
    );
    expect(output.medications[0].name).toMatchObject({ value: "Dolo 650 ", sourceText: "Dolo 650 \ud83d\ude00 µg" });
    expect(meta).toEqual({ learning: { text: "ab" }, steps: 2 });
  });
});

describe("a value the form refuses", () => {
  const base: ChatFact = {
    id: "1",
    entity: "medicine",
    entityKey: "medicine:telmisartan",
    entityName: "Telmisartan 40 mg tablet",
    field: "frequency",
    value: "",
    quote: "",
    approximate: false,
    uncertain: false,
  };
  const long = "one tablet after food ".repeat(20);
  const start = () => {
    const state = chatState({});
    state.roles[base.entityKey] = "SUSPECTED";
    return { values: form({ suspectedMedicines: [] }), state };
  };

  it("leaves the entry as it was, and the next value goes in", () => {
    const { values, state } = start();
    putFact(values, state, { ...base, field: "name" }, base.entityName);
    putFact(values, state, base, "Twice daily");
    const before = structuredClone({ values, state });
    expect(() => putFact(values, state, base, long)).toThrow(/under 100 characters/);
    expect({ values, state }).toEqual(before);
    putFact(values, state, { ...base, field: "dose" }, "1 tablet");
    expect(values.suspectedMedicines).toMatchObject([{ frequency: "Twice daily", dose: "1 tablet" }]);
  });

  it("is no reason to leave out a new entry", () => {
    const { values, state } = start();
    expect(() => putFact(values, state, base, long)).toThrow();
    expect(values.suspectedMedicines).toMatchObject([{ name: base.entityName, frequency: "" }]);
  });

  it("a new entry with a name that is too long shows its start and its end", () => {
    const { values, state } = start();
    putFact(values, state, { ...base, entityName: label, field: "dose" }, "1 capsule");
    expect(values.suspectedMedicines).toMatchObject([{ dose: "1 capsule" }]);
    expect(values.suspectedMedicines[0].name).toMatch(
      /^Vitaplex capsule \(Thiamine .* … Thiamine Mononitrate IP 10 mg, .*colour: approved\)$/,
    );
    expect(values.suspectedMedicines[0].name.length).toBeLessThanOrEqual(200);
  });

  it.each([
    ["Dolo 650 tablet", "Dolo 650 tablet"],
    ["x".repeat(200), "x".repeat(200)],
    [`Brand (${"word ".repeat(30)}, ${"y".repeat(400)})`, `Brand (${"word ".repeat(26).trim()} … ${"y".repeat(59)})`],
    ["x".repeat(300), `${"x".repeat(137)} … ${"x".repeat(60)}`],
    [`Brand ${"word ".repeat(60)}end`, `Brand ${"word ".repeat(26).trim()} … ${"word ".repeat(11)}end`],
  ])("a name for the form: %s", (name, shown) => {
    expect(nameForForm(name)).toBe(shown);
    expect(nameForForm(name).length).toBeLessThanOrEqual(200);
  });

  it.each<[ChatFact["entity"], string, string, boolean]>([
    ["medicine", "frequency", "Twice daily", true],
    ["medicine", "frequency", long, false],
    ["medicine", "startDate", "2026-10", true],
    ["medicine", "startDate", "2026-13", false],
    ["medicine", "usedToTreatReaction", "true", true],
    ["case", "weightKg", "61", true],
    ["case", "weightKg", "5200000", false],
    ["case", "outcome", "RECOVERED", true],
    ["case", "outcome", "BETTER", false],
    ["investigation", "result", "2.1 mg/dL", true],
    ["investigation", "result", long, false],
  ])("fits the form: %s %s %s", (entity, field, value, fits) => {
    expect(fitsForm({ entity, field, value })).toBe(fits);
  });
});

describe("words for a detail that is not on the paper", async () => {
  const { output } = await configuredProviders({ AI_PROVIDER: "fixture" })[0].generate({
    task: "extract-document",
    system: "",
    prompt: "",
    schema: chatExtractionSchema,
  });
  const read = (value: string) => ({ ...none, value, sourceText: value });
  const reading = (value: string) =>
    tidyReading({
      ...output,
      patient: { initials: read(value), age: none, ageUnit: none, gender: none, weightKg: read(value) },
      medications: [medicine({ name: read(value), batchLot: read(value), frequency: read(value) }) as Medicine],
      investigations: [{ testName: read(value), result: read(value), date: read(value) }],
      extraFields: [
        { entity: "medicine", medicationIndex: 0, field: "composition", reading: read(value) },
        { entity: "case", medicationIndex: null, field: "outcome", reading: read(value) },
      ],
    });
  const values = (r: ReturnType<typeof reading>) => ({
    name: r.medications[0].name.value,
    batch: r.medications[0].batchLot.value,
    frequency: r.medications[0].frequency.value,
    test: r.investigations[0].testName.value,
    weight: r.patient.weightKg.value,
    composition: r.extraFields[0].reading.value,
  });

  it.each([
    "N/A",
    "n / a",
    "null",
    "NULL",
    "",
    "   ",
    "\n",
    "-",
    "--",
    "?",
    "Not visible",
    "not mentioned.",
    "Illegible",
  ])("%j is no detail", (word) => expect(new Set(Object.values(values(reading(word))))).toEqual(new Set([null])));

  it.each(["Nausex", "Nadolol", "Unknownin", "Not-A-Cold 10 mg", "NA-300", "Nil", "Null-Cide 5%", "N"])(
    "%j is kept",
    (word) => expect(new Set(Object.values(values(reading(word))))).toEqual(new Set([word])),
  );

  it("a result says something also when it is short or a denial", () => {
    for (const word of ["-", "Not found", "Not seen", "NA", "Nil", "Unknown"])
      expect(reading(word).investigations[0].result.value).toBe(word);
    expect(reading("null").investigations[0].result.value).toBeNull();
  });

  it("initials and the answers of the form stay", () => {
    expect(reading("N.A.").patient.initials.value).toBe("N.A.");
    expect(reading("NA").patient.initials.value).toBe("NA");
    expect(reading("NA").medications[0].name.value).toBeNull();
    expect(reading("N/A").patient.initials.value).toBeNull();
    expect(reading("UNKNOWN").extraFields[1].reading.value).toBe("UNKNOWN");
  });

  it("changes nothing in the reading it is given", () => {
    const given = { ...output, patient: { ...output.patient, initials: read("Fictional Longname") } };
    const before = structuredClone(given);
    expect(tidyReading(given).patient.initials).toMatchObject({ value: "F.L.", sourceText: null });
    expect(given).toEqual(before);
  });
});

describe("the patient's name", () => {
  it.each([
    ["R.K.", "R.K."],
    ["RKS", "RKS"],
    ["r k", "r k"],
    ["A. Kumar", "A.K."],
    ["Fictional Long Patient", "F.L."],
    ["RAVI", "R."],
  ])("%s is stored as %s", (written, stored) => expect(asInitials(written)).toBe(stored));
});
