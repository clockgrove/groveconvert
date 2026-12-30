import assert from "node:assert/strict";
import { test } from "node:test";
import { chunk, htmlToText, markdownToText } from "../../src/index.ts";

/** Shapes that make a parser, or this package, look at the same text again and again. */
const hard: Record<string, (n: number) => string> = {
  indented: (n) => `${"- a\n".repeat(101)}\n${"\t".repeat(n)}a`,
  heading: (n) => `${"######"}${" #".repeat(n / 2)}!`,
  "no spaces": (n) => "x".repeat(n),
  "short lines": (n) => "a b\n".repeat(n / 4),
  "heading lines": (n) => "## Head 1 word1\n".repeat(n / 16),
  backticks: (n) => "`".repeat(n),
  dollars: (n) => "$".repeat(n),
  fences: (n) => `${"`".repeat(1000)}\na\n`.repeat(n / 1000),
  stars: (n) => "**a*".repeat(n / 4),
  tildes: (n) => "~a".repeat(n / 2),
  brackets: (n) => "[a]".repeat(n / 3),
  footnotes: (n) => "[^a]".repeat(n / 4),
  "open links": (n) => "[a](".repeat(n / 4),
  quotes: (n) => `${"> ".repeat(n / 2)}a`,
  "lists in lists": (n) => `${"- ".repeat(n / 2)}a`,
  cell: (n) => `| a | b |\n| - | - |\n| ${"word ".repeat(n / 5)} | x |`,
  rows: (n) => `| a | b |\n| - | - |\n${"| 1 | 2 |\n".repeat(n / 10)}`,
  references: (n) => "&amp;".repeat(n / 5),
  "references in code": (n) => `\`${"&amp;".repeat(n / 5)}\``,
  addresses: (n) => "a@b.".repeat(n / 4),
};
const hardHtml: Record<string, (n: number) => string> = {
  links: (n) => "<a>".repeat(n / 3),
  formats: (n) => "<a><b><i>".repeat(n / 9),
  spans: (n) => "<span> </span>".repeat(n / 14),
  unknown: (n) => "<x-y></x-y>".repeat(n / 11),
  comments: (n) => "<!---->".repeat(n / 7),
  paragraphs: (n) => "<p>a".repeat(n / 4),
  cells: (n) => `<table><tr>${"<td>a".repeat(n / 5)}`,
  cell: (n) => `<table><tr><th>a<tr><td>${"word ".repeat(n / 5)}`,
  deep: (n) => `${"<div>".repeat(n / 5)}a`,
};

test("the time to read text grows with its length, whatever is in it", () => {
  const document = (markdown: string) => ({
    ...{ markdown, segments: [], anchors: [], assets: [], warnings: [] },
    metadata: { mediaType: "text/markdown" },
    producer: { name: "x", version: "1", converter: "x@1", leavesMachine: false },
  });
  const reads: [string, typeof hard, (text: string) => unknown][] = [
    ["chunk", hard, (text) => chunk(document(text))],
    ["markdownToText", hard, markdownToText],
    ["htmlToText", hardHtml, htmlToText],
  ];
  // Eight times the text would take 64 times as long if the time grew with the square. A busy machine and
  // garbage collection cost a few times over, so the line is between the two.
  const [short, long] = [8000, 64_000];
  const time = (read: () => unknown) => {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const start = performance.now();
      read();
      best = Math.min(best, performance.now() - start);
    }
    return best;
  };
  for (const [name, shapes, read] of reads) {
    for (const [shape, make] of Object.entries(shapes)) {
      const [little, much] = [make(short), make(long)];
      read(little);
      // A machine can stall through one measurement; reading that really is slow stays slow in all.
      const measured: string[] = [];
      let steady = false;
      for (let round = 0; round < 3 && !steady; round++) {
        const base = Math.max(
          time(() => read(little)),
          8,
        );
        const taken = time(() => read(much));
        measured.push(`${base.toFixed()} ms, then ${taken.toFixed()} ms`);
        steady = taken < base * 30;
      }
      assert.ok(steady, `${name}, ${shape}: ${measured.join("; ")}`);
    }
  }
});
