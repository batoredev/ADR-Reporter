import { describe, expect, it } from "vitest";
import { alikeOffered, eitherNamed, offeredInWords, suspectsDenied, suspectsNamed } from "@/lib/domain/chat-answers";

/** A pack's contents stand in brackets behind its name on a button. A typed answer means the same with them. */
const CONTENTS: Record<string, string> = {
  "Zorvix 10": "Amlodipine Besylate Tablets IP 10 mg",
  "Okamet 500": "Metformin Hydrochloride Tablets IP 500 mg",
  "Quelmar 20": "Quelmarin Sodium eq. to Quelmarin 20 mg",
  "Telvora 40": "Telmisartan IP 40 mg",
  "Telvora H": "Telmisartan IP 40 mg and Hydrochlorothiazide IP 12.5 mg",
};
const label = (name: string) => (CONTENTS[name] ? `${name} (${CONTENTS[name]})` : name);
const lists = [
  ["Zorvix 10", "Okamet 500", "Pan 40"],
  ["Okamet 500", "Quelmar 20", "Zorvix 10"],
  ["Telvora 40", "Telvora H", "Zorvix 10"],
];
/** The same medicines, each with and without its contents. */
const shown = (names: string[]) =>
  Array.from({ length: 2 ** names.length }, (_, n) => names.map((name, i) => (n & (1 << i) ? label(name) : name)));
const answers = [
  "Zorvix 10",
  "zorvix",
  "Zorvix 10 mg",
  "Tab. Zorvix 10",
  "I think it was the Zorvix 10",
  "Okamet 500 and Zorvix 10",
  "Zorvix 10 and Okamet 500",
  "zorvix, okamet",
  "Zorvix 10, not Okamet 500",
  "not zorvix 10",
  "not Zorvix 10 or Okamet 500",
  "Zorvix 10 or Okamet 500",
  "Quelmar 20",
  "Quelmar 20 and Zorvix 10",
  "Telvora 40",
  "telvora h",
  "telvora",
  "telvora 80",
  "Zorvix 5",
  "Zorvix 10 was stopped",
  "both",
  "not sure",
];

describe("a typed answer to a button that shows the contents of the pack", () => {
  const rules: [string, (text: string, offered: string[]) => string[] | null][] = [
    ["names the suspected ones", suspectsNamed],
    ["names those that are not", suspectsDenied],
    ["names one of two", eitherNamed],
    ["could mean several", alikeOffered],
  ];
  it.each(rules)("%s, as without them", (_, rule) => {
    for (const names of lists)
      for (const text of answers) {
        const plain = rule(text, names);
        for (const offered of shown(names)) {
          const meant = rule(text, offered)?.map((o) => names[offered.indexOf(o)]) ?? null;
          expect(meant, `${text} | ${offered.join(" | ")}`).toEqual(plain);
        }
      }
  });
  it("names both suspected medicines, in any order", () => {
    const offered = [label("Zorvix 10"), "Okamet 500", "Pan 40"];
    for (const text of ["Okamet 500 and Zorvix 10", "Zorvix 10 and Okamet 500"])
      expect(suspectsNamed(text, offered)).toEqual([offered[0], offered[1]]);
  });
  it("can also be the contents", () => {
    const offered = [label("Zorvix 10"), label("Quelmar 20"), "Pan 40"];
    expect(suspectsNamed("amlodipine", offered)).toEqual([offered[0]]);
    expect(suspectsNamed("quelmarin", offered)).toEqual([offered[1]]);
    expect(suspectsNamed("amlodipine and quelmarin", offered)).toEqual([offered[0], offered[1]]);
  });
  it("is not settled by contents that two of them have", () => {
    const offered = [label("Telvora 40"), "Mizotel 40 (Telmisartan IP 40 mg)", "Pan 40"];
    expect(suspectsNamed("telmisartan", offered)).toBeNull();
    expect(suspectsNamed("Telvora 40", offered)).toEqual([offered[0]]);
  });
  it.each(["Telmisartan IP 40 mg", "telmisartan ip 40 mg"])("asks which, when both have them in full: %s", (text) => {
    const offered = [label("Telvora 40"), "Mizotel 40 (Telmisartan IP 40 mg)", "Pan 40"];
    expect(alikeOffered(text, offered)).toEqual([offered[0], offered[1]]);
    expect(offeredInWords(text, "Telmisartan IP 40 mg", offered)).toEqual([offered[0], offered[1]]);
    expect(suspectsNamed(text, offered)).toBeNull();
  });
  it("is the name on the button before the contents of another one", () => {
    const offered = [
      "Telmisartan 40 mg",
      "Mizotel 40 (Telmisartan 40 mg)",
      "Mizotel 40 (Telmisartan 40 mg, 10 tablets)",
    ];
    expect(alikeOffered("telmisartan 40 mg", offered)).toBeNull();
    expect(alikeOffered("mizotel 40", offered)).toEqual([offered[1], offered[2]]);
    for (const button of offered) expect(suspectsNamed(button, offered)).toEqual([button]);
    for (const button of offered) expect(alikeOffered(button, offered)).toBeNull();
  });
  it("is the one of that very name beside a longer one", () => {
    const offered = ["Telvora 40", "Telvora 40 SR (Telmisartan IP 40 mg)", "Pan 40"];
    expect(suspectsNamed("telvora 40", offered)).toEqual([offered[0]]);
    expect(suspectsNamed("telvora 40 and pan 40", offered)).toEqual([offered[0], offered[2]]);
  });
});

describe("the medicine the AI gave for a typed name, beside buttons with contents", () => {
  const offered = [label("Telvora 40"), label("Telvora H"), "Pan 40"];
  it("is right when the reporter wrote its whole name", () => {
    expect(offeredInWords("it was telvora h", offered[1], offered)).toEqual([]);
    expect(offeredInWords("it was telvora 40", offered[0], offered)).toEqual([]);
  });
  it("is put right to the one the reporter wrote", () => {
    expect(offeredInWords("it was telvora h", offered[0], offered)).toEqual([offered[1]]);
    expect(offeredInWords("it was telvora h", "Telvora H", offered)).toEqual([offered[1]]);
  });
  it("is the one named, not another with the same contents", () => {
    const packs = [label("Telvora 40"), "Mizotel 40 (Telmisartan IP 40 mg)", "Pan 40"];
    const text = "she took mizotel 40, telmisartan ip 40 mg";
    expect(offeredInWords(text, packs[0], packs)).toEqual([packs[1]]);
    expect(offeredInWords(text, packs[1], packs)).toEqual([]);
  });
  it("is asked about when the words fit both", () => {
    expect(offeredInWords("it was telvora", offered[0], offered)).toEqual([offered[0], offered[1]]);
  });
});
