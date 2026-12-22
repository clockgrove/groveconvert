import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import {
  type CanonicalDocument,
  type ChunkPiece,
  chunk,
  cite,
  convert,
  outline,
} from "../src/index.ts";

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

test("a chunk names its headings and kinds, and ends with its section", async () => {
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

test("a chunk stays in one section, and a heading without text goes with the next", async () => {
  const doc = await markdown(
    "Before.\n\n# Report\n\n## Background\n\nOld.\n\n## Empty\n\n## Findings\n\nNew.\n\n# End\n",
  );
  assert.deepEqual(
    chunk(doc).map((c) => [c.headings.join(" > "), c.plain]),
    [
      ["", "Before."],
      ["Report > Background", "Report\n\nBackground\n\nOld."],
      ["Report > Findings", "Empty\n\nFindings\n\nNew."],
      ["End", "End"],
    ],
  );
  // The start of a long text stays with its headings.
  const long = await markdown(`# Report\n\n## Findings\n\n${"word ".repeat(60)}\n`);
  const [first, ...rest] = chunk(long, { maxChars: 40 });
  assert.match(first?.plain ?? "", /^Report\n\nFindings\n\nword word/);
  assert.ok(rest.every((c) => c.headings.join() === "Report,Findings"));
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

/** Counts words the way a caller would: with what stands in front of the text, and two marks of its own. */
const words = (p: ChunkPiece): number =>
  2 + [...p.headings, p.header ?? "", p.plain].join(" ").split(/\s+/).filter(Boolean).length;
const sentence = "The council met on Monday and kept the *old* ferry running. ";

test("a chunk fits a limit in the caller's own unit, headings and table header included", async () => {
  const table = Array.from({ length: 60 }, (_, i) => `| ${i} | R\\&D |`).join("\n");
  const doc = await markdown(
    `# Ferries\n\n${sentence.repeat(30)}\n\n## Costs by year\n\n| Year | Team |\n|-|-|\n${table}\n\nEnd.\n`,
  );
  const asked: number[] = [];
  const chunks = chunk(doc, {
    size: (p) => {
      asked.push(p.text.length);
      return words(p);
    },
    max: 40,
  });
  for (const c of chunks) {
    assert.ok(words(c) <= 40, `${words(c)} words`);
    assert.equal(c.text, doc.markdown.slice(c.start, c.end));
  }
  assert.ok(chunks.some((c) => c.header === "| Year | Team |" && c.plain.includes("R&D")));
  assert.equal(chunks.map((c) => c.text).join(""), doc.markdown);
  assert.ok(asked.length < chunks.length * 12, `${asked.length} calls for ${chunks.length} chunks`);
  assert.ok(Math.max(...asked) < 1000, "a long text is not measured whole");
});

test("a long paragraph is cut at a sentence, then at a space, then inside a word", async () => {
  const ends = async (text: string, maxChars: number) =>
    chunk(await markdown(text), { maxChars }).map((c) => c.plain);
  const cut = await ends(sentence.repeat(20), 200);
  assert.ok(cut.length > 5);
  for (const text of cut) assert.match(text, /^The .*\.$/s);
  assert.deepEqual(await ends("one two three four", 11), ["one two", "three four"]);
  assert.deepEqual(await ends("猫は眠る。犬は走る。", 7), ["猫は眠る。", "犬は走る。"]);
  assert.deepEqual(await ends("abcdefghij", 4), ["abcd", "efgh", "ij"]);
  assert.deepEqual(await ends("😀😀😀", 3), ["😀", "😀", "😀"]);
});

test("neighbouring pieces of one long paragraph overlap by as much as is allowed", async () => {
  const doc = await markdown(`${sentence.repeat(20)}\n\nAnother paragraph.\n\n${sentence}`);
  const chunks = chunk(doc, { size: words, max: 40, overlap: 6 });
  let overlaps = 0;
  chunks.forEach((c, i) => {
    assert.ok(words(c) <= 40);
    const before = chunks[i - 1];
    if (!before) return;
    assert.ok(c.start <= before.end && c.end > before.end);
    const repeated = doc.markdown.slice(c.start, before.end).trim();
    if (repeated === "") return;
    overlaps++;
    assert.ok(repeated.split(/\s+/).length <= 6, repeated);
    assert.match(doc.markdown[c.start - 1] as string, /\s/);
  });
  assert.ok(overlaps >= 4);
  assert.ok(chunk(doc, { maxChars: 200 }).every((c, i, all) => c.start === (all[i - 1]?.end ?? 0)));
});

test("a limit that cannot be met, or is given twice, is refused", async () => {
  const doc = await markdown(`# A heading of several words\n\n${sentence}`);
  const refused = (options: Parameters<typeof chunk>[1], message: RegExp) =>
    assert.throws(() => chunk(doc, options), { code: "invalid_input", message });
  refused({ size: words, max: 3 }, /Not even one character fits/);
  refused({ size: words, max: 30, maxChars: 100 }, /not both/);
  refused({ size: words }, /go together/);
  refused({ max: 30 }, /go together/);
  refused({ size: () => Number.NaN, max: 30 }, /must return a number/);
  refused({ overlap: -1 }, /overlap/);
});

test("a row of a long sheet can be cited, also after a cell of several lines", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) =>
    i === 1 ? '1,"two\nlines",x' : `${i},item ${i},v${i}`,
  );
  const doc = await convert(Buffer.from(["id,name,value", ...rows].join("\n")), { name: "a.csv" });
  assert.equal(doc.segments.length, 1);
  const found = chunk(doc, { maxChars: 40 }).find((c) => c.plain.includes("item 700"));
  assert.match(cite(found?.anchors ?? []), /^a!A702:C70[23]$/);
  assert.equal(found?.header, "| id | name | value |");
});

test("a chunk of a caption file has the times of its own cues", async () => {
  const time = (s: number) =>
    `00:${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.000`;
  const cues = Array.from(
    { length: 50 },
    (_, i) => `${time(i * 2)} --> ${time(i * 2 + 2)}\nline ${i}\n`,
  );
  const doc = await convert(Buffer.from(`WEBVTT\n\n${cues.join("\n")}`), { name: "a.vtt" });
  const chunks = chunk(doc, { maxChars: 60 });
  assert.ok(chunks.length > 5);
  for (const c of chunks) {
    const lines = [...c.plain.matchAll(/line (\d+)/g)].map((m) => Number(m[1]));
    assert.equal(Math.min(...c.anchors.map((a) => a.startS as number)), (lines[0] as number) * 2);
    assert.equal(
      Math.max(...c.anchors.map((a) => a.endS as number)),
      (lines.at(-1) as number) * 2 + 2,
    );
  }
});

test("a run of headings with no text between is cut only at line ends", () => {
  const shapes = [
    (i: number) => `## *Head* ${i} **bold** \`c${i}\``,
    (i: number) => `## Head ${i} word${i}`,
  ];
  for (const line of shapes) {
    const text = Array.from({ length: 3000 }, (_, i) => line(i)).join("\n");
    const doc: CanonicalDocument = {
      markdown: text,
      segments: [],
      anchors: [],
      assets: [],
      warnings: [],
      metadata: { mediaType: "text/markdown" },
      producer: { name: "x", version: "1", converter: "x@1", leavesMachine: false },
    };
    for (const maxChars of [undefined, 100, 256, 1000, 5000]) {
      const chunks = chunk(doc, maxChars === undefined ? undefined : { maxChars });
      const label = `${line(1)} maxChars ${maxChars}`;
      let at = 0;
      chunks.forEach((c, i) => {
        assert.equal(c.text, text.slice(c.start, c.end), `${label}: text of chunk ${i}`);
        assert.equal(text.slice(at, c.start).trim(), "", `${label}: text lost before chunk ${i}`);
        assert.ok(
          c.text.length <= (maxChars ?? 2000),
          `${label}: chunk ${i} has ${c.text.length} characters`,
        );
        if (i < chunks.length - 1)
          assert.equal(text[c.end - 1], "\n", `${label}: chunk ${i} ends inside a line`);
        at = c.end;
      });
      assert.equal(text.slice(at).trim(), "", `${label}: text lost at the end`);
    }
  }
});
