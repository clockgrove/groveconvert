import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { Manifest } from "../corpus/check.ts";
import {
  contains,
  formats,
  type Reference,
  readReferences,
  validateReference,
} from "../fidelity/reference.ts";
import { type Results, readBaseline, regressions, report, resultsFile } from "../fidelity/run.ts";
import { longestRun, nearest, type Scores, score } from "../fidelity/score.ts";
import { type CanonicalDocument, convert } from "../src/index.ts";

type Doc = Pick<CanonicalDocument, "markdown" | "anchors" | "segments">;

/** A document of blocks, each on a page or slide. */
function docOf(kind: "page" | "slide", blocks: [number, string][]): Doc {
  let markdown = "";
  const anchors: Doc["anchors"] = [];
  const segments: Doc["segments"] = [];
  blocks.forEach(([n, text], i) => {
    const id = `a${i + 1}`;
    anchors.push((kind === "page" ? { id, page: n } : { id, slide: n }) as Doc["anchors"][number]);
    segments.push({ start: markdown.length, end: markdown.length + text.length, anchors: [id] });
    markdown += `${text}\n\n`;
  });
  return { markdown, anchors, segments };
}

const table =
  "| | Cost | | Staff |\n| - | - | - | - |\n| | 2024 | 2025 | 2025 |\n| North | 1,204 | 1,310 | 12 |\n| South | 980 | 1,025 | 9 |";
const pages: [number, string][] = [
  [1, "The left column starts the story and runs to the foot of the page."],
  [1, "The right column carries it on, and **costs rose by 7% in the north** that year."],
  [2, table],
  [3, "The last page says what was learned and thanks the reader for staying."],
];
const paper: Reference = {
  id: "paper",
  format: "multi-column-pdf",
  checked: "By hand.",
  passages: [
    { at: { page: 1 }, text: "The left column starts the story" },
    { at: { page: 1 }, text: "The right column carries it on" },
    { at: { page: 3 }, text: "The last page says what was learned" },
  ],
  values: [
    { at: { page: 1 }, value: "7%", text: "costs rose by {} in the north" },
    { at: { page: 2 }, value: "1,310", row: ["North"], column: ["Cost", "2025"] },
    { at: { page: 2 }, value: "980", row: ["South"], column: ["Cost", "2024"] },
  ],
};

const shares = (s: Scores) =>
  Object.fromEntries(Object.entries(s).map(([k, t]) => [k, `${t.got}/${t.of}`]));
const scored = (blocks: [number, string][]) => shares(score(docOf("page", blocks), paper).scores);
const right = { text: "19/19", order: "3/3", values: "3/3", cites: "6/6" };
const edit = (from: string, to: string): [number, string][] =>
  pages.map(([n, text]) => [n, text.replace(from, () => to)]);

test("a right conversion scores full marks and has no misses", () => {
  assert.deepEqual(scored(pages), right);
  assert.deepEqual(score(docOf("page", pages), paper).misses, []);
});

test("swapping two values lowers only the values score", () => {
  const rows = edit("1,204 | 1,310", "1,310 | 1,204");
  assert.deepEqual(scored(rows), { ...right, values: "2/3", cites: "5/5" });
  const columns = edit(
    table,
    table.replace("1,310", "x").replace("980", "1,310").replace("x", "980"),
  );
  assert.deepEqual(scored(columns), { ...right, values: "1/3", cites: "4/4" });
  const sentence = edit("7%", "9%");
  assert.deepEqual(scored(sentence), { ...right, values: "2/3", cites: "5/5" });
});

test("citing the wrong page lowers only the cites score", () => {
  const moved = pages.map(([n, text]): [number, string] => [n === 2 ? 3 : n, text]);
  assert.deepEqual(scored(moved), { ...right, cites: "4/6" });
  const doc = docOf("page", pages);
  const everywhere = {
    ...doc,
    segments: doc.segments.map((s) => ({ ...s, anchors: ["a1", "a3", "a4"] })),
  };
  assert.equal(score(everywhere, paper).scores.cites.got, 0, "every page is not a citation");
  const uncited = { ...doc, segments: [] };
  assert.equal(score(uncited, paper).scores.cites.got, 0);
});

test("reading columns in the wrong order lowers only the order score", () => {
  const [left, rightColumn, ...rest] = pages as [[number, string], [number, string]];
  assert.deepEqual(scored([rightColumn, left, ...rest]), { ...right, order: "2/3" });
});

test("a passage broken up by another column is not found", () => {
  const mixed = edit(
    "The left column starts the story",
    "The left stray words here column starts other text the story",
  );
  const { scores, misses } = score(docOf("page", mixed), paper);
  assert.ok(scores.text.got < scores.text.of);
  assert.equal(scores.order.got, 2);
  assert.match(misses.join("\n"), /order: 2 of 3/);
});

test("text inside a tag that never closes is not found, as no reader sees it", () => {
  const hidden = edit("The last page says", '<div title="The last page says');
  const { text, order } = score(docOf("page", hidden), paper).scores;
  assert.deepEqual([text.got, order.got], [13, 2], "one word is found elsewhere");
});

test("an exponent is not the digits it is made of", () => {
  const flow: Reference = {
    ...paper,
    passages: [{ at: { page: 1 }, text: "It carried 10\u2076 tonnes" }],
    values: [{ at: { page: 1 }, value: "10\u2076", text: "carried {} tonnes" }],
  };
  const found = (written: string) =>
    shares(score(docOf("page", [[1, `It carried ${written} tonnes`]]), flow).scores);
  const full = { text: "4/4", order: "1/1", values: "1/1", cites: "2/2" };
  for (const same of ["10<sup>6</sup>", "10\u2076", "$10^{6}$"])
    assert.deepEqual(found(same), full, same);
  for (const wrong of ["106", "10<sup>5</sup>"])
    assert.deepEqual(found(wrong), { ...full, text: "3/4", values: "0/1", cites: "1/1" }, wrong);
});

test("a value found twice does not count, as one copy could hide an error in the other", () => {
  assert.equal(scored([...pages, [2, table]]).values, "1/3");
});

test("a wrong slide lowers the cites score", () => {
  const deck: Reference = {
    id: "deck",
    format: "presentation",
    checked: "By hand.",
    passages: [{ at: { slide: 2 }, text: "Sales by region" }],
    values: [{ at: { slide: 2 }, value: "42", text: "{} new stores" }],
  };
  const slides = (n: number) =>
    score(
      docOf("slide", [
        [1, "Welcome"],
        [n, "Sales by region: 42 new stores"],
      ]),
      deck,
    );
  assert.deepEqual(shares(slides(2).scores), {
    text: "3/3",
    order: "1/1",
    values: "1/1",
    cites: "2/2",
  });
  assert.deepEqual(shares(slides(1).scores), {
    text: "3/3",
    order: "1/1",
    values: "1/1",
    cites: "0/2",
  });
});

test("a converted sheet scores by its values and its cited range", async () => {
  const csv = "Region,2024,2025\nNorth,1204,1310\nSouth,980,1025\n";
  const at = (cell: string) => ({ sheet: "costs", cell, within: "A1:C3" });
  const sheet: Reference = {
    id: "costs",
    format: "spreadsheet",
    checked: "By hand.",
    passages: [{ at: at("A1"), text: "Region 2024 2025" }],
    values: [
      { at: at("B2"), value: "1204", row: ["North"], column: ["2024"] },
      { at: at("C3"), value: "1025", row: ["South"], column: ["2025"] },
    ],
  };
  const converted = (text: string) =>
    convert(new TextEncoder().encode(text), { name: "costs.csv" });
  const doc = await converted(csv);
  const full = { text: "3/3", order: "1/1", values: "2/2", cites: "3/3" };
  assert.deepEqual(shares(score(doc, sheet).scores), full);
  const swapped = await converted(csv.replace("1204,1310", "1310,1204"));
  assert.deepEqual(shares(score(swapped, sheet).scores), { ...full, values: "1/2", cites: "2/2" });
  for (const wrong of [{ range: "A1:C2" }, { range: "A1:D9" }, { sheet: "other" }]) {
    const anchors = doc.anchors.map((a) => ({ ...a, ...wrong })) as Doc["anchors"];
    const { cites } = score({ ...doc, anchors }, sheet).scores;
    assert.ok(cites.got < cites.of, JSON.stringify(wrong));
  }
});

test("nearest runs, longest run in order and ranges", () => {
  const output = "a b x d e a b c d".split(" ");
  assert.deepEqual(nearest(["a", "b", "c", "d"], output), {
    right: 4,
    matches: [{ from: 5, to: 8 }],
  });
  assert.equal(nearest(["a", "b", "z", "d"], output).right, 3);
  assert.deepEqual(nearest(["q"], output), { right: 0, matches: [] });
  assert.equal(longestRun([[5], [1, 9], [], [7], [10]]), 3);
  assert.equal(longestRun([[1, 2, 3]]), 1);
  assert.ok(contains("A1:AB10", "$Z$10") && !contains("A1:Z10", "AA1") && !contains("x", "A1"));
});

test("validateReference names each kind of fault", () => {
  const bad: [object, RegExp][] = [
    [{ id: "other" }, /file name/],
    [{ format: "email" }, /format/],
    [{ checked: "" }, /checked/],
    [{ extra: 1 }, /unknown key extra/],
    [{ passages: [] }, /passages/],
    [{ passages: [{ at: { slide: 1 }, text: "x" }] }, /page number/],
    [{ values: [{ at: { page: 1 }, value: "one", text: "{} x" }] }, /digit/],
    [{ values: [{ at: { page: 1 }, value: "1", text: "x" }] }, /row and column/],
    [{ values: [{ at: { page: 1 }, value: "1", row: [], column: ["x"] }] }, /row and column/],
  ];
  assert.deepEqual(validateReference(paper, "paper"), []);
  for (const [patch, pattern] of bad)
    assert.match(validateReference({ ...paper, ...patch }, "paper").join("\n"), pattern);
});

test("a fall, a lost document and an unlisted one are regressions", () => {
  const { scores, misses } = score(docOf("page", pages), paper);
  const good: Results = { paper: { format: "scan", converter: "x", scores, misses } };
  const worse: Results = {
    paper: {
      format: "scan",
      converter: "x",
      misses,
      scores: { ...scores, values: { got: 2, of: 3 } },
    },
  };
  assert.deepEqual(regressions(good, good), []);
  assert.match(
    regressions(worse, good).join(),
    /values fell from 100.0% \(3\/3\) to 66.7% \(2\/3\)/,
  );
  assert.match(regressions({}, good).join(), /no scores/);
  assert.match(regressions(good, {}).join(), /--update/);
});

test("the references, the corpus, the baseline and RESULTS.md agree", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../corpus/manifest.json", import.meta.url), "utf8"),
  ) as Manifest;
  const references = await readReferences();
  const baseline = await readBaseline();
  const pinned = new Set(manifest.files.filter((f) => f.expect.converts).map((f) => f.id));
  assert.deepEqual(
    references.map((r) => r.id).filter((id) => !pinned.has(id)),
    [],
  );
  assert.deepEqual(
    Object.keys(baseline),
    references.map((r) => r.id),
    "run `pnpm fidelity --update`",
  );
  for (const r of references) {
    const { scores } = baseline[r.id] as Results[string];
    assert.deepEqual(
      [scores.order.of, scores.values.of],
      [r.passages.length, r.values.length],
      r.id,
    );
  }
  for (const format of formats)
    assert.ok(
      references.some((r) => r.format === format),
      format,
    );
  assert.equal(await readFile(resultsFile, "utf8"), report(baseline));
});
