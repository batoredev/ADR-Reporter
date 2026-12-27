import { describe, expect, it } from "vitest";
import { describesOnly, suspectsNamed } from "@/lib/domain/chat-answers";

describe("words that describe a medicine and do not name it", () => {
  it.each([
    "the white tablet",
    "blue strip",
    "the one for fever",
    "The small pink one",
    "cough syrup",
    "the tablet he took for his headache",
    "medicine from the chemist",
    "injection given at night",
    "2",
  ])("%s", (text) => expect(describesOnly(text)).toBe(true));
  it.each([
    "Zorvix",
    "the white Zorvix",
    "Cefaprime 500",
    "Sinarest Cold",
    "ORS",
    "Iron tablet",
    "Insulin",
    "Vitamin C",
    "COVID vaccine",
    "क्रोसिन",
    "5-FU",
    "D3",
  ])("not %s", (text) => expect(describesOnly(text)).toBe(false));
});

describe("the start of a name typed for one of those offered", () => {
  const offered = [
    "T. Zorvix 10",
    "T. Plimota 5",
    "Cefixime 200 mg",
    "Cefixime 400 mg",
    "T. Paracetamol (Calpol)",
    "Novara Extended Release",
    "Brevio suspension",
    "Amoxicillin + Clavulanic acid",
  ];
  it.each([
    ["Zorv", ["T. Zorvix 10"]],
    ["the plimo", ["T. Plimota 5"]],
    ["tab zorv", ["T. Zorvix 10"]],
    ["Cefix", null],
    ["Zor", null],
    ["Zorvax", ["T. Zorvix 10"]],
    ["Zorv 20", null],
    ["Zorv and Plimo", ["T. Zorvix 10", "T. Plimota 5"]],
    ["Zorvilex", null],
    ["Calp", ["T. Paracetamol (Calpol)"]],
    ["Exte", null],
    ["susp", null],
    ["Clavu", ["Amoxicillin + Clavulanic acid"]],
  ])("%s: %j", (text, names) => expect(suspectsNamed(text, offered)).toEqual(names));
});
