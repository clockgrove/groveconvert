import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { type CanonicalDocument, chunk, cite, convert, outline } from "../src/index.ts";

const fixture = (file: string) => fs.readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
const markdown = (text: string) => convert(new TextEncoder().encode(text), { name: "a.md" });
const count = (doc: CanonicalDocument): number =>
  1 + (doc.children ?? []).reduce((n, child) => n + count(child), 0);

test("an outline gives each heading its path and the range of its section", async () => {
  const doc = await markdown(
    "Intro\n\n# A *b*\n\none\n\n## C\n\ntwo\n\n```\n# no\n```\n\n# D\n\nend\n",
  );
  const entries = outline(doc);
  assert.deepEqual(
    entries.map((e) => [e.level, e.title, e.path]),
    [
      [1, "A b", ["A b"]],
      [2, "C", ["A b", "C"]],
      [1, "D", ["D"]],
    ],
  );
  const text = (i: number) => doc.markdown.slice(entries[i]?.start, entries[i]?.end);
  assert.match(text(0), /^# A[\s\S]*one[\s\S]*# no/);
  assert.doesNotMatch(text(0), /# D/);
  assert.equal(text(2), "# D\n\nend\n");
  assert.deepEqual(
    entries[1]?.anchors.map((a) => a.section),
    ["A b > C"],
  );
});

test("a chunk names its headings and kinds, and a full one ends at a heading", async () => {
  const para = "word ".repeat(12).trim();
  const doc = await markdown(`# One\n\n${para}\n\n## Two\n\n- a\n- b\n\n| h |\n| - |\n| x |\n`);
  const chunks = chunk(doc, { maxChars: 100 });
  assert.deepEqual(
    chunks.map((c) => [c.headings, c.kinds]),
    [
      [["One"], ["heading", "paragraph"]],
      [
        ["One", "Two"],
        ["heading", "list", "table"],
      ],
    ],
  );
  assert.throws(() => chunk(doc, { maxChars: 0 }), { code: "invalid_input" });
});

test("the chunker keeps every character, its offsets, its sources and the size limit", async () => {
  const inputs = [
    "email/note.eml",
    "html/report.html",
    "pdf/report.pdf",
    "xlsx/budget.xlsx",
    "office/update.pptx",
  ];
  for (const file of inputs) {
    const doc = await convert(fixture(file), { name: file });
    for (const max of [10, 40, 2000]) {
      const at = (d: CanonicalDocument, p: number[]): CanonicalDocument =>
        p.reduce((parent, i) => parent.children?.[i] as CanonicalDocument, d);
      const seen = new Map<string, { start: number; end: number }[]>();
      for (const c of chunk(doc, { maxChars: max })) {
        const from = at(doc, c.path);
        assert.equal(c.text, from.markdown.slice(c.start, c.end));
        assert.ok(c.text.length <= max, `${file}: ${c.text.length} > ${max}`);
        for (const a of c.anchors) assert.ok(from.anchors.some((b) => b.id === a.id));
        if (c.anchors.length > 0) assert.ok(cite(c.anchors));
        const places = c.anchors.map((a) => a.page ?? a.slide ?? a.sheet);
        assert.ok(new Set(places).size <= 1, `${file}: a chunk stays on one page or sheet`);
        const here = from.segments.filter((s) => s.start <= c.start && c.start < s.end);
        for (const id of here.flatMap((s) => s.anchors)) {
          assert.ok(c.anchors.some((b) => b.id === id));
        }
        const key = c.path.join();
        seen.set(key, [...(seen.get(key) ?? []), c]);
      }
      assert.equal(seen.size, count(doc), `${file}: every document is chunked`);
      for (const [key, ranges] of seen) {
        const { markdown } = at(doc, key === "" ? [] : key.split(",").map(Number));
        let end = 0;
        for (const r of [...ranges, { start: markdown.length, end: markdown.length }]) {
          assert.ok(r.start >= end, "chunks do not overlap");
          assert.equal(markdown.slice(end, r.start).trim(), "", "no text is lost");
          end = r.end;
        }
      }
    }
  }
  const cues = [
    { id: "a1", startS: 3725.5, endS: 3730 },
    { id: "a2", startS: 3731, endS: 3740 },
  ];
  assert.equal(cite(cues), "01:02:05–01:02:20");
  assert.equal(cite([]), "");
  assert.equal(
    cite([
      { id: "a1", section: "Owls" },
      { id: "a2", fragment: "owls" },
    ]),
    "Owls",
  );
  assert.equal(cite([{ id: "a2", fragment: "owls" }]), "#owls");
});

test("the chunker cites the rows a chunk of a sheet holds, and gives it the header", async () => {
  const lines = Array.from({ length: 150 }, (_, i) => `Region ${i + 2},${i * 13}`);
  const csv = new TextEncoder().encode(["Region,Revenue", ...lines].join("\n"));
  const chunks = chunk(await convert(csv, { name: "sales.csv" }), { maxChars: 800 });
  assert.ok(chunks.length > 3);
  let next = 1;
  for (const c of chunks) {
    const [, from, to] = /^A(\d+):B(\d+)$/.exec(c.anchors[0]?.range ?? "") ?? [];
    assert.equal(Number(from), next, "the ranges follow on from each other");
    next = Number(to) + 1;
    const rows = [...c.text.matchAll(/Region (\d+)/g)].map((m) => Number(m[1]));
    assert.equal(rows[0], Math.max(2, Number(from)));
    assert.equal(rows.at(-1), Number(to));
    if (Number(from) === 1) assert.equal(c.header, undefined);
    else assert.match(c.header ?? "", /^\| Region +\| Revenue \|$/);
  }
  assert.equal(next, 152);

  const xlsx = fixture("xlsx/budget.xlsx");
  const doc = await convert(xlsx, { name: "budget.xlsx" });
  const food = chunk(doc, { maxChars: 60 }).find((c) => c.text.includes("Food"));
  assert.equal(food?.anchors[0]?.range, "B4:E4");

  // Rows that do not match the range one to one keep the whole range.
  const anchors = doc.anchors.map((a) => (a.sheet === undefined ? a : { ...a, range: "A1:Z99" }));
  for (const c of chunk({ ...doc, anchors }, { maxChars: 60 }))
    assert.equal(c.anchors[0]?.range, "A1:Z99");
});
