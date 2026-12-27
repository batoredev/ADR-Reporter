import { describe, expect, it } from "vitest";
import { entryNamed } from "@/lib/domain/report-chat";

const LIPOSOMAL = ["Ambisome (Liposomal Amphotericin B 50 mg)", "Inj. Amphotericin B 50 mg"];
describe("the entry a name stands for, among several of one medicine", () => {
  it.each([
    ["Ambisome", LIPOSOMAL, LIPOSOMAL[0]],
    ["ambisome", LIPOSOMAL, LIPOSOMAL[0]],
    ["Amphotericin B", LIPOSOMAL, LIPOSOMAL[1]],
    ["Metformin", ["Metformin SR 500 mg", "Glycomet 500"], null],
    [
      "Glycomet",
      ["Metformin SR 500 mg", "Glycomet 500 (Metformin Tablets IP 500 mg)"],
      "Glycomet 500 (Metformin Tablets IP 500 mg)",
    ],
    ["Dolo 650", ["Dolo 500", "Paracetamol 650 mg"], null],
    ["Dolo", ["Dolo 500 (Paracetamol 500 mg)", "Dolo 650 (Paracetamol 650 mg)"], null],
    ["Cefixime 200 mg", ["Cefixime 400 mg", "Cefixime 200 mg"], "Cefixime 200 mg"],
  ])("%s in %j: %s", (name, names, expected) => {
    expect(
      entryNamed(
        names.map((n) => ({ name: n })),
        name,
      )?.name ?? null,
    ).toBe(expected);
  });
});
