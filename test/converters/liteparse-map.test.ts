import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown, gfmToMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { toMarkdown } from "mdast-util-to-markdown";
import { gfm } from "micromark-extension-gfm";
import { math } from "../../src/math-syntax.ts";
import type { ConverterInput } from "../../src/converter.ts";
import { parseInline } from "../../src/converters/liteparse-inline.ts";
import { mapLiteParse } from "../../src/converters/liteparse-map.ts";
import { pdfConverter } from "../../src/converters/pdf.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { defaultLimits } from "../../src/limits.ts";
import type { LayoutBlock, LiteParseResult } from "../../src/liteparse-types.ts";
import { serialize, toCanonical, toMarkdownOptions } from "../../src/serialize.ts";
import { load } from "../fixtures/liteparse/record.ts";
import { validate } from "../support/json-schema.ts";

const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "liteparse",
  leavesMachine: false,
};
const canonical = (r: LiteParseResult, needsOcr?: ReadonlySet<number>) =>
  toCanonical(mapLiteParse(r, needsOcr ? { needsOcr } : {}), "application/pdf", producer);
const slices = (doc: ReturnType<typeof canonical>) =>
  doc.segments.map((s) => [s.anchors, doc.markdown.slice(s.start, s.end)]);

const roundTrip = (md: string) =>
  toMarkdown(
    fromMarkdown(md, {
      extensions: [gfm(), math()],
      mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
    }),
    toMarkdownOptions,
  );

test("the recorded report maps to anchored markdown and screenshot assets", () => {
  const recorded = load("report");
  const doc = canonical(recorded);
  assert.equal(
    doc.markdown,
    "Quarterly report Revenue grew steadily across all regions.\n\nCosts stayed flat while headcount held steady.\n",
  );
  assert.deepEqual(doc.anchors.slice(0, 2), [
    { id: "a1", page: 1, bbox: [72, 60.66, 293, 98.66] },
    { id: "a2", page: 2, bbox: [72, 60.66, 319, 74.66] },
  ]);
  assert.deepEqual(
    slices(doc).map(([a]) => a),
    [["a1"], ["a2"]],
  );
  assert.deepEqual(
    doc.assets.map((a) => [a.id, a.name, a.mediaType, a.anchor]),
    [
      ["page1", "page-1.png", "image/png", "a3"],
      ["page2", "page-2.png", "image/png", "a4"],
    ],
  );
  assert.deepEqual(doc.anchors.slice(2), [
    { id: "a3", page: 1 },
    { id: "a4", page: 2 },
  ]);
  recorded.screenshots.forEach((shot, i) => {
    const bytes = shot.imageBuffer as Uint8Array;
    assert.equal(doc.assets[i]?.byteLength, bytes.byteLength);
    assert.equal(doc.assets[i]?.sha256, createHash("sha256").update(bytes).digest("hex"));
  });
  assert.equal(doc.metadata.pageCount, 2);
  assert.deepEqual(doc.metadata.properties, { creator: "make.ts" });
  assert.deepEqual(doc.warnings, []);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("a recorded OCR of a page image maps to a heading and a paragraph", () => {
  const doc = canonical(load("page-image"));
  assert.equal(doc.markdown, "# Quarterly report\n\nRevenue grew steadily across all regions.\n");
  assert.equal(doc.anchors.length, 2);
  for (const a of doc.anchors) assert.ok("bbox" in a && a.bbox?.length === 4);
  assert.deepEqual(
    slices(doc).map(([, text]) => text),
    ["# Quarterly report", "Revenue grew steadily across all regions."],
  );
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("LiteParse and the text-layer PDF converter share the serializer's shape", async () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url)),
  );
  const input: ConverterInput = {
    bytes,
    mediaType: "application/pdf",
    hints: {},
    limits: defaultLimits,
    depth: 0,
  };
  const viaPdf = toCanonical(await pdfConverter.convert(input), "application/pdf", producer);
  for (const doc of [viaPdf, canonical(load("report")), canonical(load("page-image"))]) {
    assert.equal(roundTrip(doc.markdown), doc.markdown);
    assert.ok(doc.markdown.endsWith("\n") && !doc.markdown.endsWith("\n\n"));
    assert.ok(!doc.markdown.includes("\n\n\n"));
  }
  const mapped = mapLiteParse(load("report"));
  assert.equal(serialize(mapped.tree).markdown, canonical(load("report")).markdown);
});

const rect = (x: number, y: number, width = 10, height = 5) => ({ x, y, width, height });
const b = (block: LayoutBlock): LayoutBlock => block;
const cellOf = (text: string, extra: object = {}) => ({ text, ...extra });

const everything: LiteParseResult = {
  totalPages: 4,
  creator: "c",
  producer: "p",
  pages: [
    {
      pageNum: 1,
      width: 612,
      height: 792,
      text: "x",
      markdown: "",
      blocks: [
        b({ kind: "heading", text: "One", level: 1, bbox: rect(1, 2) }),
        b({ kind: "heading", text: "Deep", level: 9, bbox: rect(1, 3) }),
        b({ kind: "heading", text: "Flat", level: 0, bbox: rect(1, 4) }),
        b({ kind: "paragraph", text: "plain *star*", bbox: rect(1, 5) }),
        b({ kind: "paragraph", text: "bold", bold: true, bbox: rect(1, 6) }),
        b({ kind: "paragraph", text: "both", bold: true, italic: true }),
        b({ kind: "list_item", text: "first", ordered: false, bbox: rect(1, 7) }),
        b({
          kind: "list_item",
          text: "nested",
          ordered: true,
          level: 2,
          marker: "3.",
          bbox: rect(1, 8),
        }),
        b({ kind: "list_item", text: "nested two", ordered: true, level: 2, bbox: rect(1, 9) }),
        b({ kind: "list_item", text: "second", ordered: false, bbox: rect(1, 10) }),
        b({ kind: "list_item", text: "num", ordered: true, marker: "4)", bbox: rect(1, 11) }),
        b({ kind: "list_item", text: "num next", ordered: true, bbox: rect(1, 12) }),
        b({ kind: "code", lines: ["a", "b"], lang: "ts", bbox: rect(1, 13) }),
        b({ kind: "grid_fallback", lines: ["x  y"], bbox: rect(1, 14) }),
        b({ kind: "rule", bbox: rect(1, 15) }),
        b({ kind: "figure", id: "f", bbox: rect(1, 16) }),
        b({ kind: "callout", text: "unknown", bbox: rect(1, 17) }),
        b({ kind: "mystery", bbox: rect(1, 18) }),
      ],
    },
    {
      pageNum: 2,
      width: 612,
      height: 792,
      text: "y",
      markdown: "",
      blocks: [
        b({
          kind: "table",
          header: [cellOf("H1"), cellOf("H2")],
          rows: [[cellOf("a"), cellOf("b")], [cellOf("c")]],
          bbox: rect(2, 2),
        }),
        b({
          kind: "table",
          rows: [
            [cellOf("T1"), cellOf("T2"), cellOf("T3")],
            [cellOf("d"), cellOf("e")],
          ],
          bbox: rect(2, 3),
        }),
        b({
          kind: "merged_table",
          headerRows: 2,
          rows: [
            [cellOf("Wide", { colspan: 2 }), cellOf("Tall", { rowspan: 2 })],
            [cellOf("l"), cellOf("r")],
            [cellOf("x"), cellOf("y"), cellOf("z")],
          ],
          bbox: rect(2, 4),
        }),
      ],
    },
    {
      pageNum: 3,
      width: 612,
      height: 792,
      text: "",
      markdown: "## From markdown\n\n- one\n- two\n",
    },
    { pageNum: 4, width: 612, height: 792, text: "  ", markdown: "" },
  ],
  images: [
    {
      id: "im 1",
      name: "n",
      page: 1,
      bbox: rect(5, 5),
      width: 1,
      height: 1,
      format: "png",
      bytes: [1, 2, 3],
    },
    {
      id: "im1",
      name: "n",
      page: 1,
      bbox: rect(5, 5),
      width: 1,
      height: 1,
      format: "png",
      duplicateOf: "im 1",
      bytes: [1],
    },
    {
      id: "j",
      name: "n",
      page: 2,
      bbox: rect(6.126, 6),
      width: 1,
      height: 1,
      format: "jpg",
      bytes: [4, 5],
    },
    {
      id: "w",
      name: "n",
      page: 2,
      bbox: rect(7, 7),
      width: 1,
      height: 1,
      format: "webp",
      bytes: [6],
    },
  ],
  screenshots: [{ pageNum: 1, width: 1, height: 1, imageBuffer: new Uint8Array([9, 9]) }],
  pageErrors: [{ pageNum: 2, message: "boom" }],
};

test("every block kind maps to its markdown and anchors", () => {
  const doc = canonical(everything, new Set([4, 1]));
  assert.equal(
    doc.markdown,
    [
      "# One",
      "###### Deep",
      "# Flat",
      "plain *star*",
      "**bold**",
      "**_both_**",
      "- first\n\n  3. nested\n  4. nested two\n- second",
      "4. num\n5. num next",
      "```ts\na\nb\n```",
      "```\nx  y\n```",
      "---",
      "unknown",
      "| H1 | H2 |\n| - | - |\n| a | b |\n| c | |",
      "| T1 | T2 | T3 |\n| - | - | - |\n| d | e | |",
      "| Wide | | Tall |\n| - | - | - |\n| l | r | |\n| x | y | z |",
      "## From markdown\n\n- one\n- two",
    ].join("\n\n") + "\n",
  );
  assert.deepEqual(
    doc.anchors.map((a) => ("bbox" in a ? [a.page, a.bbox] : [a.page])),
    [
      [1, [1, 2, 11, 7]],
      [1, [1, 3, 11, 8]],
      [1, [1, 4, 11, 9]],
      [1, [1, 5, 11, 10]],
      [1, [1, 6, 11, 11]],
      [1],
      [1, [1, 7, 11, 12]],
      [1, [1, 8, 11, 13]],
      [1, [1, 9, 11, 14]],
      [1, [1, 10, 11, 15]],
      [1, [1, 11, 11, 16]],
      [1, [1, 12, 11, 17]],
      [1, [1, 13, 11, 18]],
      [1, [1, 14, 11, 19]],
      [1, [1, 15, 11, 20]],
      [1, [1, 17, 11, 22]],
      [2, [2, 2, 12, 7]],
      [2, [2, 3, 12, 8]],
      [2, [2, 4, 12, 9]],
      [3],
      [4],
      [2],
      [1, [5, 5, 15, 10]],
      [2, [6.13, 6, 16.13, 11]],
      [2, [7, 7, 17, 12]],
    ],
  );
  assert.deepEqual(
    slices(doc).map(([anchors]) => anchors),
    [
      ["a1"],
      ["a2"],
      ["a3"],
      ["a4"],
      ["a5"],
      ["a6"],
      ["a7", "a8", "a9", "a10"],
      ["a11", "a12"],
      ["a13"],
      ["a14"],
      ["a15"],
      ["a16"],
      ["a17"],
      ["a18"],
      ["a19"],
      ["a20"],
    ],
  );
  assert.equal(slices(doc)[6]?.[1], "- first\n\n  3. nested\n  4. nested two\n- second");
  assert.deepEqual(doc.warnings, [
    { code: "needs_ocr", message: "page 4 has no text layer; its text needs OCR", anchor: "a21" },
    { code: "page_failed", message: "page 2 could not be read: boom", anchor: "a22" },
  ]);
  const sha = (...bytes: number[]) =>
    createHash("sha256").update(Uint8Array.from(bytes)).digest("hex");
  assert.deepEqual(doc.assets, [
    {
      id: "page1",
      name: "page-1.png",
      mediaType: "image/png",
      byteLength: 2,
      sha256: sha(9, 9),
      anchor: "a6",
    },
    {
      id: "image1",
      name: "page-1-im_1.png",
      mediaType: "image/png",
      byteLength: 3,
      sha256: sha(1, 2, 3),
      anchor: "a23",
    },
    {
      id: "image2",
      name: "page-2-j.jpg",
      mediaType: "image/jpeg",
      byteLength: 2,
      sha256: sha(4, 5),
      anchor: "a24",
    },
    {
      id: "image3",
      name: "page-2-w.webp",
      mediaType: "image/webp",
      byteLength: 1,
      sha256: sha(6),
      anchor: "a25",
    },
  ]);
  assert.deepEqual(doc.metadata, {
    mediaType: "application/pdf",
    pageCount: 4,
    properties: { creator: "c", producer: "p" },
  });
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("keepAssets returns the bytes of every listed screenshot and image, by sha256", () => {
  const kept = mapLiteParse(everything, { keepAssets: true });
  assert.ok(kept.assetBytes);
  assert.equal(kept.assetBytes.size, kept.assets?.length);
  for (const asset of kept.assets ?? []) {
    const bytes = kept.assetBytes.get(asset.sha256 ?? "");
    assert.ok(bytes instanceof Uint8Array);
    assert.equal(bytes.byteLength, asset.byteLength);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256);
  }
  assert.deepEqual([...(kept.assetBytes.values() ?? [])][0], new Uint8Array([9, 9]));
});

test("assetBytes is absent unless keepAssets is asked", () => {
  assert.equal("assetBytes" in mapLiteParse(everything), false);
  assert.equal("assetBytes" in mapLiteParse(everything, { keepAssets: false }), false);
});

test("inline markup in block text becomes Markdown, and escapes and lone marks stay text", () => {
  const plain = (text: string) =>
    toMarkdown(
      { type: "root", children: [{ type: "paragraph", children: parseInline(text) }] },
      toMarkdownOptions,
    ).trim();
  assert.equal(plain("***Key*** and **b** and *i*"), "**_Key_** and **b** and *i*");
  assert.equal(plain("10<sup>6</sup> H<sub>2</sub>O <u>x</u>"), "10<sup>6</sup> H<sub>2</sub>O x");
  assert.equal(plain("a\\*b \\_\\_ $5 and $6"), "a\\*b \\_\\_ \\$5 and \\$6");
  assert.equal(plain("sum $\\{i_{2}\\}$ here"), "sum $\\{i_{2}\\}$ here");
  assert.deepEqual(parseInline("2 * 3 <u>x &amp; `y`"), [
    { type: "text", value: "2 * 3 <u>x &amp; `y`" },
  ]);
  assert.deepEqual(parseInline("a **b *c** d"), [
    { type: "text", value: "a " },
    { type: "strong", children: [{ type: "text", value: "b *c" }] },
    { type: "text", value: " d" },
  ]);
  assert.deepEqual(parseInline("<u>a*b*</u>", { cell: true }), [{ type: "text", value: "a*b*" }]);
});

test("OCR paragraphs a word gap apart are one paragraph, and real columns stay apart", () => {
  const word = (text: string, x: number, y: number, width: number) => ({
    ...{ text, x, y, width, height: 10, confidence: 0.95 },
  });
  const paragraph = (text: string, x: number, width: number, textItemIndices: number[]) => ({
    ...{ kind: "paragraph", text, bbox: { x, y: 0, width, height: 24 }, textItemIndices },
  });
  const read = (gap: number) => {
    const second = 100 + gap;
    const page = {
      ...{ pageNum: 1, width: 600, height: 800, text: "x", markdown: "" },
      blocks: [paragraph("one three", 0, 100, [0, 3]), paragraph("two *four", second, 100, [1, 2])],
      textItems: [
        word("one", 0, 0, 98),
        word("two", second, 1, 90),
        word("*four", second + 2, 14, 98),
        word("three", 0, 14, 100),
      ],
    };
    const result = { totalPages: 1, pages: [page], images: [], screenshots: [], pageErrors: [] };
    return toMarkdown(mapLiteParse(result).tree, toMarkdownOptions);
  };
  assert.equal(read(4), "one two three \\*four\n");
  assert.equal(read(30), "one three\n\ntwo \\*four\n");
});

/** A page of paragraphs, each one line; `printed` is its text without markup, `confidence` marks a line that OCR read. */
const pageOf = (
  lines: {
    text: string;
    printed?: string;
    x: number;
    y: number;
    confidence?: number;
    block?: false;
  }[],
) => {
  const box = ({ x, y }: { x: number; y: number }) => ({ x, y, width: 100, height: 10 });
  const page = {
    ...{ pageNum: 1, width: 600, height: 800, text: "x", markdown: "" },
    blocks: lines.flatMap((line, i) =>
      line.block === false
        ? []
        : [{ kind: "paragraph", text: line.text, bbox: box(line), textItemIndices: [i] }],
    ),
    textItems: lines.map((line) => ({
      ...{ text: line.printed ?? line.text, ...box(line) },
      ...(line.confidence === undefined ? {} : { confidence: line.confidence }),
    })),
  };
  return { totalPages: 1, pages: [page], images: [], screenshots: [], pageErrors: [] };
};

test("a picture with text in it does not cost the page its own text", () => {
  const { tree, warnings } = mapLiteParse(
    pageOf([
      { text: "geom_hex", x: 0, y: 0 },
      { text: "geom_path", x: 102, y: 0 },
      { text: "logo", x: 204, y: 0, confidence: 0.9 },
      { text: "Basics", x: 306, y: 0 },
    ]),
  );
  assert.equal(toMarkdown(tree, toMarkdownOptions), "geom_hex\n\ngeom_path\n\nlogo\n\nBasics\n");
  assert.deepEqual(warnings, []);
});

test("a low word stays in its scanned line when the page has taller words", () => {
  const items = [
    { text: "made", x: 0, y: 0, width: 40, height: 11, confidence: 0.9 },
    { text: "on", x: 44, y: 3, width: 12, height: 5, confidence: 0.9 },
    { text: "Monday", x: 60, y: 0, width: 50, height: 11, confidence: 0.9 },
  ];
  const page = {
    ...{ pageNum: 1, width: 600, height: 800, text: "x", markdown: "", textItems: items },
    blocks: items.map((bbox, i) => ({
      ...{ kind: "paragraph", text: bbox.text, bbox, textItemIndices: [i] },
    })),
  };
  const { tree } = mapLiteParse({
    ...{ totalPages: 1, pages: [page], images: [], screenshots: [], pageErrors: [] },
  });
  assert.equal(toMarkdown(tree, toMarkdownOptions), "made on Monday\n");
});

test("a numbered list keeps the numbers on the page", () => {
  const list = (...markers: string[]) => {
    const text = (i: number) => `clause ${"abcdef"[i]}`;
    const page = {
      ...{ pageNum: 1, width: 600, height: 800, text: "x", markdown: "" },
      blocks: markers.map((marker, i) => ({
        ...{ kind: "list_item", ordered: true, level: 1, marker, text: text(i) },
      })),
      textItems: markers.map((marker, i) => ({ text: `${marker} ${text(i)}` })),
    };
    const doc = canonical({
      ...{ totalPages: 1, pages: [page], images: [], screenshots: [], pageErrors: [] },
    });
    assert.deepEqual(doc.warnings, []);
    const numbers: number[] = [];
    for (const node of fromMarkdown(doc.markdown).children) {
      if (node.type === "list")
        node.children.forEach((_, i) => numbers.push((node.start ?? 0) + i));
    }
    return numbers;
  };
  assert.deepEqual(list("1.", "2.", "4.", "7."), [1, 2, 4, 7]);
  assert.deepEqual(list("12)", "13)", "15)"), [12, 13, 15]);
  assert.deepEqual(list("ii.", "iii.", "iv."), [1, 2, 3]);
});

test("words of a page that are in none of its blocks give a warning", () => {
  const found = (lines: Parameters<typeof pageOf>[0]) =>
    canonical(pageOf(lines)).warnings.map((w) => [w.code, w.message]);
  const line = {
    text: "See note<sup>1</sup> and 19<sup>th</sup>",
    printed: "See note1 and 19th",
    x: 0,
    y: 0,
  };
  assert.deepEqual(found([line]), []);
  assert.deepEqual(found([line, { text: "Real economy", x: 0, y: 50, block: false }]), [
    ["text_missing", "page 1 holds 2 or more words missing from the text"],
  ]);
  assert.deepEqual(found([line, { text: "Real", x: 0, y: 50, block: false }]), [
    ["text_missing", "page 1 holds 1 or more words missing from the text"],
  ]);
});

test("links are matched to the words under them, and symbol bullets become a list", () => {
  const word = (text: string, x: number, y: number) => ({ text, x, y, width: 20, height: 10 });
  const at = (x: number, y: number, width: number) => ({ x, y, width, height: 10 });
  const page = {
    ...{ pageNum: 1, width: 600, height: 800, text: "x", markdown: "" },
    blocks: [
      {
        kind: "paragraph",
        text: "here or **<u>over here</u>** \\*",
        bbox: { x: 0, y: 0, width: 200, height: 10 },
      },
      {
        kind: "paragraph",
        text: "\uf095 One \uf095 Two here",
        bbox: { x: 0, y: 30, width: 90, height: 24 },
      },
      {
        kind: "table",
        header: [{ text: "here", textItemIndices: [] }],
        rows: [],
        bbox: at(0, 90, 90),
      },
    ],
    textItems: [
      {
        ...{ text: "here or over here", ...at(0, 0, 160) },
        words: [word("here", 0, 0), word("or", 30, 0), word("over", 60, 0), word("here", 90, 0)],
      },
      { text: "Two here", ...at(0, 44, 60), words: [word("Two", 0, 44), word("here", 30, 44)] },
      { text: "here", ...at(0, 90, 20), words: [word("here", 0, 90)] },
    ],
    annotations: [
      { subtype: "link", uri: "https://example.com/1", rect: at(58, 0, 54) },
      { subtype: "link", uri: "https://example.com/2", rect: at(28, 44, 24) },
      { subtype: "link", uri: "https://example.com/3", rect: at(0, 90, 22) },
      { subtype: "link", uri: "javascript:alert(1)", rect: at(0, 0, 22) },
      { subtype: "link", uri: "https://example.com/none", rect: at(400, 400, 22) },
      { subtype: "highlight", rect: at(0, 0, 22) },
    ],
  };
  const result = { totalPages: 1, pages: [page], images: [], screenshots: [], pageErrors: [] };
  assert.equal(
    toMarkdown(mapLiteParse(result as LiteParseResult).tree, toMarkdownOptions),
    [
      "here or **[over here](https://example.com/1)** \\*",
      "- One\n- Two [here](https://example.com/2)",
      "| [here](https://example.com/3) |\n| - |\n",
    ].join("\n\n"),
  );
});

test("scanned lines whose words stand in the same columns become a table", () => {
  const read = (lines: [string, number, number][][]) => {
    const textItems = lines.flatMap((line, row) =>
      line.map(([text, x, width]) => ({
        ...{ text, x, y: row * 24, width, height: 10, confidence: 0.95 },
      })),
    );
    let at = 0;
    const blocks = lines.map((line, row) => ({
      kind: row === 0 ? "heading" : "paragraph",
      text: line.map(([text]) => text).join(" "),
      bbox: { x: 0, y: row * 24, width: 300, height: 10 },
      textItemIndices: line.map(() => at++),
    }));
    const page = { ...{ pageNum: 1, width: 600, height: 800, text: "x", markdown: "" } };
    const result = {
      ...{ totalPages: 1, images: [], screenshots: [], pageErrors: [] },
      pages: [{ ...page, blocks, textItems }],
    };
    return canonical(result);
  };
  const head: [string, number, number][] = [
    ["Item", 0, 30],
    ["Qty", 150, 20],
    ["Net", 250, 20],
  ];
  const saw: [string, number, number][] = [
    ["Hand", 0, 30],
    ["saw", 34, 20],
    ["2", 150, 5],
    ["19.90", 245, 30],
  ];
  const total: [string, number, number][] = [
    ["Total", 0, 32],
    ["19.90", 245, 30],
  ];
  const doc = read([head, saw, total]);
  assert.equal(
    doc.markdown,
    "| Item | Qty | Net |\n| - | - | - |\n| Hand saw | 2 | 19.90 |\n| Total | | 19.90 |\n",
  );
  assert.deepEqual(doc.anchors[0]?.bbox, [0, 0, 300, 58]);
  assert.equal(read([head, saw]).markdown, "# Item Qty Net\n\nHand saw 2 19.90\n");
  const shifted: [string, number, number][] = [
    ["A line of text", 0, 100],
    ["that wanders on", 130, 130],
  ];
  assert.ok(!read([head, saw, shifted]).markdown.includes("|"));
});
