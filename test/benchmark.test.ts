import assert from "node:assert/strict";
import { test } from "node:test";
import { type Case, cases } from "../benchmark/cases.ts";
import { hosted } from "../benchmark/converters.ts";
import { keyOf, readBaseline, regressions, runBenchmark } from "../benchmark/run.ts";
import { cellPairs, commonLength, score, words } from "../benchmark/score.ts";
import { convert } from "../src/index.ts";

test("no local converter scores below the benchmark's baseline", async () => {
  const results = await runBenchmark();
  assert.equal(results.length, cases.flatMap((c) => c.files).length);
  const baseline = await readBaseline();
  assert.deepEqual(
    results.map(keyOf).filter((key) => !(key in baseline)),
    [],
    "files the baseline lacks; run `pnpm benchmark --update`",
  );
  assert.deepEqual(regressions(results, baseline), []);
});

const small: Case = {
  id: "small",
  tests: "",
  files: [],
  parts: [
    {
      blocks: [
        { h: 1, text: "Fruit" },
        { p: "We sold <b>12</b> crates of apples today." },
        {
          table: [
            ["Kind", "Crates"],
            ["Apple", "12"],
            ["Pear", "7"],
          ],
        },
      ],
    },
  ],
};
const right =
  "# Fruit\n\nWe sold **12** crates of apples today.\n\n| Kind | Crates |\n| - | - |\n| Apple | 12 |\n| Pear | 7 |\n";
const scored = async (markdown: string) =>
  score(await convert(new TextEncoder().encode(markdown), { name: "a.md" }), small, undefined);

test("a right conversion scores 1 throughout", async () => {
  assert.deepEqual(await scored(right), {
    text: 1,
    clean: 1,
    order: 1,
    numbers: 1,
    tables: 1,
    cites: 1,
  });
});

test("each kind of damage lowers its own score", async () => {
  const lost = await scored(right.replace("We sold **12** crates of apples today.\n\n", ""));
  assert.ok(lost.text < 0.7 && lost.clean === 1 && lost.cites < 1);
  const invented = await scored(`${right}\nBuy more plums now\n`);
  assert.ok(invented.text === 1 && invented.clean < 0.9);
  const digit = await scored(right.replace("| 7 |", "| 1 |"));
  assert.ok(digit.numbers < 1 && (digit.tables ?? 1) < 1);
  const shuffled = await scored(right.replace("crates of apples today", "today apples of crates"));
  assert.ok(shuffled.text === 1 && shuffled.order < 1);
  const shifted = await scored(
    right.replace("| Kind | Crates |\n| - | - |", "| Kind | | Crates |\n| - | - | - |"),
  );
  assert.ok(shifted.text === 1 && (shifted.tables ?? 1) < 1);
  const unplaced = await scored(right.replace("# Fruit", "Fruit"));
  assert.ok(unplaced.text === 1 && unplaced.cites === 0);
});

test("an exponent is not the digits it is made of", async () => {
  const power: Case = {
    id: "power",
    tests: "",
    files: [],
    parts: [{ blocks: [{ h: 1, text: "Flow" }, { p: "It carried 10<sup>6</sup> tonnes" }] }],
  };
  const numbers = async (written: string, c = power) =>
    score(
      await convert(new TextEncoder().encode(`# Flow\n\nIt carried ${written} tonnes\n`), {
        name: "a.md",
      }),
      c,
      undefined,
    ).numbers;
  for (const right of ["10<sup>6</sup>", "10\u2076", "10^6", "$10^6$", "$10^{6}$"]) {
    assert.equal(await numbers(right), 1, right);
  }
  for (const wrong of ["106", "10 6", "10\u00b0", "10<sup>5</sup>", "10<sub>6</sub>"]) {
    assert.equal(await numbers(wrong), 0, wrong);
  }
  const literal: Case = {
    ...power,
    parts: [{ blocks: [{ h: 1, text: "Flow" }, { p: "It carried 106 tonnes" }] }],
  };
  assert.equal(await numbers("106", literal), 1);
  assert.equal(await numbers("10<sup>6</sup>", literal), 0);
});

test("a tag the output never closes is not text", async () => {
  const doc = await convert(new TextEncoder().encode(right), { name: "a.md" });
  const whole = score(doc, small, undefined);
  for (const tag of ["<script", '<div class="plums', "<div><b>\n<script"]) {
    const markdown = `${doc.markdown}\n\n${tag}\n`;
    assert.deepEqual(score({ ...doc, markdown }, small, undefined), whole, tag);
  }
});

test("words, common order and cell pairs", () => {
  assert.deepEqual(words("“Yes,” it’s $1,200.50. (3,815) — \u2022 -4% 00917"), [
    "Yes",
    "it's",
    "$1,200.50",
    "(3,815)",
    "-4%",
    "00917",
  ]);
  assert.equal(commonLength(["a", "b", "c", "d"], ["a", "c", "b", "d"]), 3);
  assert.deepEqual(
    cellPairs([
      ["", "2025"],
      ["Cash", "4"],
    ]),
    ['["across","Cash","4"]', '["down","2025","4"]'],
  );
});

test("a fall beyond the tolerance and a file that stops converting are regressions", async () => {
  const good = { text: 1, clean: 1, order: 1, numbers: 1, cites: 1 };
  const result = { file: "a.pdf", converter: "x", ms: 1 };
  const baseline = { "x/a.pdf": good };
  assert.deepEqual(regressions([{ ...result, scores: { ...good, text: 0.99 } }], baseline), []);
  assert.equal(regressions([{ ...result, scores: { ...good, text: 0.9 } }], baseline).length, 1);
  assert.equal(regressions([{ ...result, error: "convert_failed: x" }], baseline).length, 1);
});

test("every hosted converter can be built for the benchmark from its environment", () => {
  const env = {
    DOCUMENT_AI_PROCESSOR: "projects/p/locations/us/processors/x",
    AWS_REGION: "us-west-2",
    VISION_MODEL: "openai/gpt-5-mini",
  };
  for (const [id, build] of Object.entries(hosted)) {
    const converter = build(env);
    assert.ok(converter.leavesMachine, id);
    assert.ok(converter.id === id || id === "vision", id);
  }
});
