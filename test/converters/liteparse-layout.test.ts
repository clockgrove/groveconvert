import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mapLiteParse } from "../../src/converters/liteparse-map.ts";
import { convert } from "../../src/index.ts";
import type { LayoutBlock, LiteParsePage } from "../../src/liteparse-types.ts";
import { serialize } from "../../src/serialize.ts";

const markdownOf = (blocks: LayoutBlock[], textItems: LiteParsePage["textItems"]): string => {
  const page = { pageNum: 1, width: 600, height: 800, text: "x", markdown: "", blocks, textItems };
  const result = { totalPages: 1, pages: [page], images: [], screenshots: [], pageErrors: [] };
  return serialize(mapLiteParse(result).tree).markdown;
};

/** An item of a PDF's text layer; each word is `[text, x, width]`, `size` and `y` are the first word's. */
const printed = (
  words: [string, number, number][],
  first: { y?: number; height?: number } = {},
) => {
  const boxes = words.map(([text, x, width], i) => ({
    ...{ text, x, width, y: 100, height: 13 },
    ...(i === 0 ? first : {}),
  }));
  return { text: words.map(([text]) => text).join(" "), words: boxes };
};

test("a raised number that LiteParse cut from its base is a superscript", () => {
  const base = printed([
    ["of", 0, 10],
    ["10", 13, 11],
  ]);
  const read = (text: string, ...items: ReturnType<typeof printed>[]) =>
    markdownOf([{ kind: "paragraph", text, textItemIndices: items.map((_, i) => i) }], items);
  const rest: [string, number, number] = ["cubic", 31, 20];
  const small = { y: 97, height: 11 };

  assert.equal(
    read("of 10 6 **cubic**", base, printed([["6", 24, 4], rest], small)),
    "of 10<sup>6</sup> **cubic**\n",
  );
  assert.equal(
    read("of 10 -6 cubic", base, printed([["-6", 24, 7], rest], small)),
    "of 10<sup>-6</sup> cubic\n",
  );
  // Two numbers: a space apart, or on one baseline.
  assert.equal(
    read("of 10 6 cubic", base, printed([["6", 27, 4], rest], small)),
    "of 10 6 cubic\n",
  );
  assert.equal(
    read("of 10 6 cubic", base, printed([["6", 24, 4], rest], { y: 101.5, height: 11 })),
    "of 10 6 cubic\n",
  );
  // The same digits stand earlier in the text as two numbers.
  const plain = printed([
    ["10", 0, 11],
    ["6", 14, 5],
  ]);
  assert.equal(
    read("10 6 of 10 6 cubic", plain, base, printed([["6", 24, 4], rest], small)),
    "10 6 of 10<sup>6</sup> cubic\n",
  );
  // When the text does not show which pair is which, it stays.
  assert.equal(
    read("**10** 6 of 10 6 cubic", plain, base, printed([["6", 24, 4], rest], small)),
    "**10** 6 of 10 6 cubic\n",
  );
});

test("the words of one scanned line are read from left to right", () => {
  const word = (text: string, x: number, y: number, height: number) => ({
    ...{ text, x, y, width: 20, height, confidence: 0.95 },
  });
  const textItems = [word("a", 0, 5, 5), word("volume", 24, 3, 8), word("of", 48, 0, 11)];
  const read = (text: string) =>
    markdownOf(
      [
        {
          ...{ kind: "paragraph", text, bbox: { x: 0, y: 0, width: 68, height: 11 } },
          textItemIndices: [0, 1, 2],
        },
      ],
      textItems,
    );
  assert.equal(read("volume of a"), "a volume of\n");
  // Only the order of the words may change.
  assert.equal(read("volume of an"), "volume of an\n");
});

/** Paragraphs that OCR read, each `[name, x, y, lines]`, with lines 15 apart and 10 high, 200 wide. */
const columns = (
  parts: [string, number, number, number][],
  confidence: number | undefined = 0.95,
) => {
  const textItems = parts.flatMap(([name, x, y, lines]) =>
    Array.from({ length: lines }, (_, n) => ({
      ...{ text: `${name}${n + 1}`, x, y: y + n * 15, width: 200, height: 10 },
      ...(confidence === undefined ? {} : { confidence }),
    })),
  );
  let at = 0;
  const blocks = parts.map(([name, x, y, lines]) => {
    const textItemIndices = Array.from({ length: lines }, () => at++);
    return {
      kind: "paragraph",
      text: textItemIndices.map((_, n) => `${name}${n + 1}`).join(" "),
      bbox: { x, y, width: 200, height: (lines - 1) * 15 + 10 },
      textItemIndices,
    };
  });
  return markdownOf(blocks, textItems)
    .trim()
    .split("\n\n")
    .map((p) => p[0])
    .join("");
};

test("scanned columns cut at a shared paragraph gap are read down, one after the other", () => {
  // Two cuts, 14 high.
  assert.equal(
    columns([
      ["a", 0, 0, 3],
      ["x", 230, 0, 3],
      ["b", 0, 54, 3],
      ["y", 230, 54, 3],
      ["c", 0, 108, 3],
      ["z", 230, 108, 3],
    ]),
    "abcxyz",
  );
});

test("the order stays where the parts need not be the same columns", () => {
  // A cut higher than a paragraph gap parts two sections.
  assert.equal(
    columns([
      ["a", 0, 0, 3],
      ["x", 230, 0, 3],
      ["b", 0, 80, 3],
      ["y", 230, 80, 3],
    ]),
    "axby",
  );
  // Rows of a form: one line on each side.
  assert.equal(
    columns([
      ["a", 0, 0, 1],
      ["x", 230, 0, 1],
      ["b", 0, 20, 1],
      ["y", 230, 20, 1],
    ]),
    "axby",
  );
  // Columns that start elsewhere below the cut.
  assert.equal(
    columns([
      ["a", 0, 0, 3],
      ["x", 260, 0, 3],
      ["b", 30, 54, 3],
      ["y", 260, 54, 3],
    ]),
    "axby",
  );
});

test("native peer: the two-column paper keeps its exponent in a PDF and its order in a scan", async () => {
  const read = async (name: string) =>
    (
      await convert(
        new Uint8Array(readFileSync(new URL(`../../benchmark/files/${name}`, import.meta.url))),
        { name },
      )
    ).markdown;
  const [pdf, scan] = await Promise.all([read("paper.pdf"), read("paper-scan.jpg")]);
  assert.match(pdf, /a volume of 10<sup>6<\/sup> cubic metres each cycle\./);
  // OCR misreads the exponent itself, so the scan is held only to the order around it.
  assert.match(scan, /a volume of \S+ cubic metres each cycle\./);
  const at = ["Methods", "Calibration followed", "Results", "Discussion", "Our estimate"].map((s) =>
    scan.indexOf(s),
  );
  assert.ok(!at.includes(-1));
  assert.deepEqual(
    at,
    at.toSorted((a, b) => a - b),
  );
});
