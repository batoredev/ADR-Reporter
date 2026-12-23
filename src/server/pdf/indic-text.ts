import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  beginText,
  endText,
  PDFHexString,
  setFontAndSize,
  setTextMatrix,
  showText,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";
import type { Font } from "harfbuzzjs";
import { WorkflowError } from "@/server/workflow/errors";

const scripts = [
  ["Kannada", /^[\u0c80-\u0cff]/, "cca4f3b3a8cb12fb261f1b43baf5d2f7f59d90fe123d41f0065ed3a183997ec9"],
  ["Devanagari", /^[\u0900-\u097f]/, "14ec4af41f27482216d1c2229f417ff9b1425e1babb014e57d1d40d03229853e"],
  ["Tamil", /^[\u0b80-\u0bff]/, "aa3a9b321f4b0bb2c40203ffbde9af89713227866e0e13f76e5b9eeea727cf88"],
  ["Telugu", /^[\u0c00-\u0c7f]/, "e618af7bf999df192ed4f388eba2e563f2b5015034e9cbb317b5bd793bd7334d"],
  ["Malayalam", /^[\u0d00-\u0d7f]/, "312e0e7c3cc15fa09eb42a8f749eeb246b593ed420e3c81aafe8d910c3a6fb56"],
] as const;
type Script = (typeof scripts)[number];
const scriptOf = (ch: string) => scripts.find(([, pattern]) => pattern.test(ch));
export const needsShaping = (text: string) => /[\u0900-\u097f\u0b80-\u0d7f\u200c\u200d]/.test(text);
let loadFont = (name: string): Promise<Uint8Array> => readFile("public/indic/" + name + ".ttf");
const fonts = new Map<string, Promise<Font>>();
export function setIndicFontLoader(loader: typeof loadFont) {
  fonts.clear();
  loadFont = loader;
}
const unsupported = () =>
  new WorkflowError(
    "This PDF cannot display some characters in the report. The original text is preserved. Check the script and the reporting fonts before forwarding.",
  );
async function fontFor([name, , digest]: Script) {
  let font = fonts.get(name);
  if (!font) {
    font = Promise.all([import("harfbuzzjs"), loadFont(name)])
      .then(([hb, bytes]) => {
        if (createHash("sha256").update(bytes).digest("hex") !== digest) throw unsupported();
        const face = new hb.Face(new hb.Blob(new Uint8Array(bytes).buffer));
        const font = new hb.Font(face);
        font.setScale(1000, 1000);
        return font;
      })
      .catch(() => {
        fonts.delete(name);
        throw unsupported();
      });
    fonts.set(name, font);
  }
  return font;
}

// Convert quadratic TrueType paths to cubic PDF curves. Coordinates are in
// thousandths of an em, with HarfBuzz offsets already applied to each glyph.
function outline(font: Font, id: number, dx: number, dy: number) {
  let x = 0,
    y = 0;
  const n = (v: number) => String(Math.round(v * 100) / 100);
  const point = (a: number, b: number) => n(a + dx) + " " + n(b + dy);
  const ops: string[] = [];
  for (const {
    type,
    values: [a, b, c, d, e, f],
  } of font.glyphToJson(id)) {
    if (type === "M" || type === "L") {
      ops.push(point(a, b) + (type === "M" ? " m" : " l"));
      x = a;
      y = b;
    } else if (type === "Q") {
      ops.push(
        point((x + 2 * a) / 3, (y + 2 * b) / 3) +
          " " +
          point((c + 2 * a) / 3, (d + 2 * b) / 3) +
          " " +
          point(c, d) +
          " c",
      );
      x = c;
      y = d;
    } else if (type === "C") {
      ops.push(point(a, b) + " " + point(c, d) + " " + point(e, f) + " c");
      x = e;
      y = f;
    } else if (type === "Z") ops.push("h");
    else throw unsupported();
  }
  return ops.length ? ops.join("\n") + "\nf\n" : "";
}

type Glyph = { code: string; source: string; width: number; drawing: PDFRef; bank: number };
type Unit = { text: string; width: number; glyph?: Glyph };
const hex = (code: number) => code.toString(16).padStart(2, "0");

// Each shaped cluster gets one character code and its original Unicode string.
// A line break must never separate a base from a vowel sign or conjunct.
export async function prepareIndic(pdf: PDFDocument, latin: PDFFont, entries: { text: string }[]) {
  const required = new Set<Script>();
  for (const entry of entries)
    for (const ch of entry.text) {
      const script = scriptOf(ch);
      if (script) required.add(script);
    }
  if (!required.size) throw unsupported();
  const loaded = new Map(
    await Promise.all([...required].map(async (script) => [script, await fontFor(script)] as const)),
  );
  const hb = await import("harfbuzzjs");
  const buffer = new hb.Buffer();
  const dictionary = new Map<string, Glyph>();
  const banks: Glyph[][] = [];
  const size = 10;
  const shape = (text: string, script: Script): Unit[] => {
    const font = loaded.get(script)!;
    buffer.reset();
    buffer.addText(text);
    buffer.guessSegmentProperties();
    hb.shape(font, buffer);
    const glyphs = buffer.getGlyphInfosAndPositions();
    if (!glyphs.length || glyphs[0].cluster !== 0) throw unsupported();
    const units: Unit[] = [];
    for (let i = 0; i < glyphs.length;) {
      const start = i;
      const cluster = glyphs[i].cluster;
      while (i < glyphs.length && glyphs[i].cluster === cluster) i++;
      const source = text.slice(cluster, glyphs[i]?.cluster ?? text.length);
      if (!source || source.length > 64) throw unsupported();
      const group = glyphs.slice(start, i);
      const key = source + ":" + group.map((g) => [g.codepoint, g.xOffset, g.yOffset, g.xAdvance].join(",")).join("/");
      let glyph = dictionary.get(key);
      if (!glyph) {
        let width = 0,
          commands = "";
        for (const g of group) {
          if (!g.codepoint) throw unsupported();
          commands += outline(font, g.codepoint, width + (g.xOffset ?? 0), g.yOffset ?? 0);
          width += g.xAdvance ?? 0;
        }
        if (!commands || width < 0 || width > 8192 || dictionary.size >= 4096) throw unsupported();
        if (!banks.length || banks[banks.length - 1].length === 255) banks.push([]);
        const bank = banks.length - 1;
        const drawing = pdf.context.register(pdf.context.flateStream(width + " 0 d0\n" + commands));
        glyph = { code: hex(banks[bank].length + 1), bank, width, source, drawing };
        banks[bank].push(glyph);
        dictionary.set(key, glyph);
      }
      units.push({ text: source, width: (glyph.width * size) / 1000, glyph });
    }
    return units;
  };
  const linesFor = (text: string) => {
    const lines: Unit[][] = [];
    for (const paragraph of text.split("\n")) {
      let line: Unit[] = [],
        width = 0;
      let run = "",
        script: Script | undefined;
      function flush() {
        if (!run) return;
        const units = script
          ? shape(run, script)
          : Array.from(run, (ch) => ({ text: ch, width: latin.widthOfTextAtSize(ch, size) }));
        for (const unit of units) {
          if (width + unit.width > 502) {
            const space = line.map((u) => u.text).lastIndexOf(" ");
            if (space > 0) {
              lines.push(line.slice(0, space));
              line = line.slice(space + 1);
            } else {
              lines.push(line);
              line = [];
            }
            width = line.reduce((sum, u) => sum + u.width, 0);
            if (width + unit.width > 502) {
              lines.push(line);
              line = [];
              width = 0;
            }
          }
          line.push(unit);
          width += unit.width;
        }
        run = "";
      }
      for (const ch of paragraph.replace(/\s+/g, " ").trim()) {
        const joiner = ch === "\u200c" || ch === "\u200d";
        if (joiner && !script) throw unsupported();
        const next = joiner ? script : scriptOf(ch);
        if (next !== script) {
          flush();
          script = next;
        }
        run += ch;
      }
      flush();
      lines.push(line);
    }
    return lines;
  };
  const prepared = new Map(entries.filter((e) => needsShaping(e.text)).map((e) => [e, linesFor(e.text)]));
  const refs = banks.map((bank) => {
    const charProcs = Object.fromEntries(bank.map((g) => ["g" + g.code, g.drawing]));
    const map = [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /IndicUnicode def",
      "/CMapType 2 def",
      "1 begincodespacerange",
      "<01> <FF>",
      "endcodespacerange",
    ];
    for (let i = 0; i < bank.length; i += 100) {
      const part = bank.slice(i, i + 100);
      map.push(
        part.length + " beginbfchar",
        ...part.map((g) => "<" + g.code + "> <" + PDFHexString.fromText(g.source).asString().slice(4) + ">"),
        "endbfchar",
      );
    }
    map.push("endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end");
    return pdf.context.register(
      pdf.context.obj({
        Type: "Font",
        Subtype: "Type3",
        FontBBox: [-2000, -1500, 8192, 2400],
        FontMatrix: [0.001, 0, 0, 0.001, 0, 0],
        FirstChar: 1,
        LastChar: bank.length,
        Widths: bank.map((g) => g.width),
        CharProcs: charProcs,
        Resources: {},
        Encoding: { Type: "Encoding", Differences: [1, ...Object.keys(charProcs)] },
        ToUnicode: pdf.context.register(pdf.context.flateStream(map.join("\n"))),
      }),
    );
  });
  const draw = (page: PDFPage, line: Unit[], x: number, y: number) => {
    for (let i = 0; i < line.length;) {
      const bank = line[i].glyph?.bank;
      let run = "",
        width = 0;
      while (i < line.length && line[i].glyph?.bank === bank) {
        const u = line[i++];
        run += u.glyph?.code ?? u.text;
        width += u.width;
      }
      if (bank === undefined) page.drawText(run, { x, y, font: latin, size });
      else {
        const font = page.node.newFontDictionary("Indic", refs[bank]);
        page.pushOperators(
          beginText(),
          setFontAndSize(font, size),
          setTextMatrix(1, 0, 0, 1, x, y),
          showText(PDFHexString.of(run)),
          endText(),
        );
      }
      x += width;
    }
  };
  return { prepared, draw };
}
