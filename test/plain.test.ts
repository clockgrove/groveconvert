import assert from "node:assert/strict";
import { test } from "node:test";
import { chunk, convert, htmlToText, markdownToText } from "../src/index.ts";
import { parseMarkdown, plainTextOf } from "../src/plain.ts";
import { randomFrom } from "./support/random.ts";

test("Markdown becomes the text a reader sees", () => {
  const cases: [string, string][] = [
    ["R\\&D uses \\_\\_main\\_\\_", "R&D uses __main__"],
    ["1\\. Definitions", "1. Definitions"],
    ["## A *b* **c** `d` ~~e~~", "A b c d e"],
    ["[site](https://a.example/x) and ![a cat](cat.png)", "site and a cat"],
    ["one\ntwo\\\nthree", "one two\nthree"],
    ["one\n\ntwo", "one\n\ntwo"],
    ["- a\n- b\n  - c\n\n<!---->\n\n- d", "a\nb\nc\n\nd"],
    ["- [x] done", "done"],
    ["> quoted\n>\n> twice", "quoted\n\ntwice"],
    ["```js\nconst a = 1;\n  b();\n```", "const a = 1;\n  b();"],
    ["$x^2$ is a square", "x^2 is a square"],
    ["| a | b |\n|-|-|\n| c \\| d | |\n| | *e* |", "a: c | d\nb: e"],
    ["Said[^1].\n\n[^1]: By her.", "Said.\n\nBy her."],
    ["Press <kbd>K</kbd>, not `<b>`.<!-- why -->", "Press K, not <b>."],
    ["", ""],
  ];
  for (const [markdown, text] of cases) assert.equal(markdownToText(markdown), text, markdown);
});

test("a block of raw HTML keeps its text once converted", async () => {
  const markdown = '# Tool\n\n<div align="center">\n  <b>Fast</b> owls\n</div>\n';
  assert.equal(markdownToText(markdown), "Tool");
  const document = await convert(Buffer.from(markdown), { name: "README.md" });
  assert.equal(markdownToText(document.markdown), "Tool\n\nFast owls");
});

test("each row of a table names its columns, and no word of the header is lost", async () => {
  const table = (...rows: string[][]) =>
    markdownToText(
      [rows[0] ?? [], (rows[0] ?? []).map(() => "-"), ...rows.slice(1)]
        .map((r) => `| ${r.join(" | ")} |`)
        .join("\n"),
    );
  assert.equal(
    table(["seed", "loss:"], ["45", "0.18"], ["46", ""]),
    "seed: 45; loss: 0.18\nseed: 46",
  );
  assert.equal(table(["", ""], ["Name", "Ann"], ["Age", "5"]), "Name\tAnn\nAge\t5");
  assert.equal(table(["Item", "2023"], ["Rent", "12"]), "Item: Rent; 2023: 12");
  // A first row that is data, or a title, names nothing.
  assert.equal(table(["Oslo", "12"], ["Bergen", "9"]), "Oslo\t12\nBergen\t9");
  assert.equal(table(["Tesla", "2020"], ["Ford", "2021"]), "Tesla\t2020\nFord\t2021");
  assert.equal(
    table(["Report", ""], ["Month", "Sales"], ["Jan", "1000"]),
    "Report\nMonth\tSales\nJan\t1000",
  );
  assert.equal(table(["Note"], ["Reviewed"], ["Sent"]), "Note: Reviewed\nNote: Sent");
  assert.equal(table(["name", "signature"], ["Ann", ""]), "name; signature\nname: Ann");
  assert.equal(table(["only", "a header"]), "only; a header");
  const title =
    "A title across the whole table that says a good deal more than the name of a column would";
  assert.equal(table([title, ""], ["a", "1"], ["b", "2"]), `${title}\na\t1\nb\t2`);
  const side = "<table><tr><th>Name<td>Ann<tr><th>Age<td>5</table>";
  assert.equal(htmlToText(side), "Name\tAnn\nAge\t5");
  const page = await convert(Buffer.from(side), { name: "a.html" });
  assert.equal(page.markdown, "| | |\n| - | - |\n| Name | Ann |\n| Age | 5 |\n");
});

test("rows cut from a table are read as rows", () => {
  assert.equal(markdownToText("| 1 | R\\&D |\n| 2 | x \\| y | z |"), "1\tR&D\n2\tx | y\tz");
  assert.equal(markdownToText("| only |"), "only");
  assert.equal(markdownToText("|a| is a set"), "|a| is a set");
});

test("a line of a caption and the text of a log lose the marks that Markdown gives them", async () => {
  const vtt = "WEBVTT\n\n00:01.000 --> 00:02.000\nFirst line of the cue\nand the second & last\n";
  const cue = await convert(Buffer.from(vtt), { name: "a.vtt" });
  assert.match(cue.markdown, /cue\\\n/);
  assert.equal(markdownToText(cue.markdown), "First line of the cue\nand the second & last");
  const log = "# started\n  *3* files\n\n    done | ok";
  const doc = await convert(Buffer.from(log), { name: "a.log" });
  assert.match(doc.markdown, /^```/);
  assert.equal(markdownToText(doc.markdown), log);
});

test("any range of a document has its text, also from inside a block", () => {
  const markdown = [
    "Before **bold words that go on** R\\&D &amp; [a link](https://a.example/x).",
    "> quoted\\\n> twice &#x1F600; end",
    "```sh\n# not a heading\n  * nor a list\n```",
    "| a | b |\n| - | - |\n| c | *d* |",
  ].join("\n\n");
  const plain = plainTextOf(parseMarkdown(markdown), markdown);
  const between = (from: string, to: string) =>
    plain(markdown.indexOf(from), markdown.indexOf(to) + to.length);
  assert.equal(between("words", "\\&D"), "words that go on R&D");
  assert.equal(between("a link", "/x)"), "a link");
  assert.equal(between("twice", "end"), "twice \u{1F600} end");
  assert.equal(between("# not", "a list"), "# not a heading\n  * nor a list");
  assert.equal(between("  * nor", "| b |"), "  * nor a list");
  assert.equal(between("| c", "d* |"), "a: c; b: d");
  // Every way to cut it in two keeps every word.
  const words = plain().replace(/\s+/g, "");
  for (let at = 0; at <= markdown.length; at++) {
    assert.equal((plain(0, at) + plain(at)).replace(/\s+/g, ""), words, String(at));
  }
});

test("every chunk and segment of a document has its text", async () => {
  const rows = Array.from({ length: 200 }, (_, i) => `${i},item_${i}*`);
  const doc = await convert(Buffer.from(["id,name", ...rows].join("\n")), { name: "a.csv" });
  const chunks = chunk(doc, { maxChars: 300 });
  const text = chunks.map((c) => markdownToText(c.text));
  const named = (text[0] as string).split("\n").length;
  assert.ok(text.length > 5);
  assert.deepEqual(text.join("\n").split("\n"), [
    // Only the first chunk's Markdown has the header; `plain` names the columns in every chunk.
    ...rows.slice(0, named).map((r) => r.replace(/(.*),/, "id: $1; name: ")),
    ...rows.slice(named).map((r) => r.replace(",", "\t")),
  ]);
  assert.deepEqual(
    chunks.flatMap((c) => c.plain.split("\n")),
    rows.map((r) => r.replace(/(.*),/, "id: $1; name: ")),
  );
});

test("a paragraph of many lines keeps its place at every line end", async () => {
  const comment =
    "/* one two three four five six\n * seven eight nine ten eleven\n * twelve thirteen fourteen fifteen\n * sixteen seventeen eighteen\n */\n";
  const block = `${"x".repeat(60)}\n`.repeat(6);
  const cells = "| a | b |\n|-|-|\n| one<br>two three four | R&amp;D *five* six |\n";
  const quote =
    "> first line of it\n> second line of it\n> third [line](https://a.example/of) of it\n";
  const words = (text: string) => text.match(/[\p{L}\p{N}]/gu)?.join("") ?? "";
  for (const [name, text] of [
    ["a.txt", comment],
    ["b.txt", block],
    ["c.md", block],
    ["d.md", quote],
    ["e.md", cells],
  ] as const) {
    const doc = await convert(Buffer.from(text), { name });
    for (const maxChars of [7, 20, 60, 130]) {
      const chunks = chunk(doc, { maxChars });
      assert.equal(
        words(chunks.map((c) => c.plain).join("")),
        words(markdownToText(doc.markdown)),
        `${name} ${maxChars}`,
      );
      // A cut may fall inside the address of a link, or in a table's later rows.
      if (name === "e.md" || maxChars < 60) continue;
      for (const c of chunks) assert.equal(c.plain, markdownToText(c.text));
    }
  }
});

test("HTML becomes the text a browser shows", () => {
  const cases: [string, string][] = [
    [
      "<p>One <b>two</b></p><script>evil()</script><style>p{}</style>three<br>four",
      "One two\n\nthree\nfour",
    ],
    ["x &lt; y &amp;&amp; z &gt; w &#39;q&#x27; &eacute;", "x < y && z > w 'q' é"],
    ["if a < b then c > d", "if a < b then c > d"],
    ["<ul><li>a<li>b</ul><p>c", "a\nb\n\nc"],
    ["<table><tr><th>k<th>v<tr><td>1<td>2</table>", "k: 1; v: 2"],
    ['<a href="javascript:x()">go</a> <span hidden>no</span><p style="display:none">no</p>', "go"],
    ["<div><p>open <i>and <b>never</i> closed", "open and never closed"],
    ["*not* _marks_ 1. R&amp;D", "*not* _marks_ 1. R&D"],
    ["<", "<"],
    ["", ""],
  ];
  for (const [html, text] of cases) assert.equal(htmlToText(html), text, html);
});

test("HTML nested too deep for a tree still gives its text", () => {
  const deep = `${"<div>".repeat(200_000)}a &amp; b<script>no()</script>`;
  assert.equal(htmlToText(deep), "a & b");
  const hides = `${deep}<b title="1>0">c</b> <p hidden>no<br>no<p>d<i style="opacity:0">no<i>no</i>no</i><!-- no -->`;
  assert.equal(htmlToText(hides), "a & b c d");
});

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

test("lines of marks in code stay, and each heading's marks are counted alone", () => {
  for (const line of ["-".repeat(120), ">".repeat(120), "* ".repeat(120).trim(), "+-".repeat(80)]) {
    assert.equal(markdownToText(`\`\`\`\nstart\n${line}\nend\n\`\`\`\n`), `start\n${line}\nend`);
    const listed = `- a\n\n  \`\`\`\n  ${line}\n  \`\`\`\n`;
    assert.equal(markdownToText(listed), `a\n${line}`);
  }
  // A fence of any length, around more marks than one paragraph may have.
  for (const length of [3, 99, 100, 50_000]) {
    for (const mark of ["`", "~"]) {
      const inside = `${mark.repeat(length - 1)}\n${"<b> *x* &amp; `y`\n".repeat(3000)}end`;
      const block = `${mark.repeat(length)}js\n${inside}\n${mark.repeat(length)}`;
      const note = `${length} of ${mark}`;
      assert.equal(markdownToText(`${block}\n\n*z*`), `${inside}\n\nz`, note);
      const quoted = `${block.replace(/^/gm, "> ")}\n\n\`\`\`\n<i>\n\`\`\``;
      assert.equal(markdownToText(quoted), `${inside}\n\n<i>`, note);
      const listed = `- ${block.replace(/\n/g, "\n  ")}\n\n*z*`;
      assert.equal(markdownToText(listed), `${inside}\n\nz`, note);
      // A block that is not closed ends with its quote.
      const cut = `> ${mark.repeat(length)}\n> <b>\n\n\`\`\`\n<i>\n\`\`\``;
      assert.equal(markdownToText(cut), "<b>\n\n<i>", note);
    }
  }
  assert.equal(markdownToText(`a\n\n${"-".repeat(120)}\n\nb`), "a\n\nb");
  assert.match(markdownToText("# *a*\n".repeat(3000)), /^(?:a\n+)+a$/);
});

test("a paragraph with too many marks keeps them all, and its place", () => {
  const crowded = "**bo_ld** [x](y) ~~a~~ `c` $m$ ".repeat(700);
  const markdown = `A *b* c.\n\n${crowded}\n\n- **d** e\n`;
  const text = markdownToText(markdown);
  assert.equal(text, `A b c.\n\n${crowded.trim()}\n\nd e`);
  const plain = plainTextOf(parseMarkdown(markdown), markdown);
  const at = markdown.indexOf("- **d");
  assert.equal(plain(at), "d e");
  assert.equal(plain(10, 26), "**bo_ld** [x](y)");
});

/** Pieces of Markdown with the text a reader sees in each, so that nothing under test says what to expect. */
function randomPieces(seed: number) {
  const { upTo, pick, several } = randomFrom(seed);
  const words = ["alpha", "beta.", "délta", "日本語。", "😀", "one-two", "x".repeat(40), "7"];
  const text = () => several(12, () => pick(words), " ");
  /** A row of marks as in logs and banners, up to a few hundred long. */
  const row = () =>
    pick([..."-*>+=#~_`$|[]!", "- ", "* ", "> ", "+-", "->", "[a]"]).repeat(upTo(250));
  const raw = () =>
    pick([text, row, () => `${row()} ${text()}`, () => "# not a title", () => "<b>"])();
  const escaped = (plain: string) => plain.replace(/[!-/:-@[-`{-~]/g, "\\$&");
  const code = (): [string, string] => {
    const inside = several(pick([6, 60]), raw, "\n");
    const longest = Math.max(2, ...(inside.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + pick([1, 1, 300]));
    return [`${fence}\n${inside}\n${fence}`, inside];
  };
  const kinds: (() => [string, string])[] = [
    code,
    code,
    () => {
      const plain = raw();
      return [escaped(plain), plain];
    },
    () => {
      const plain = text();
      return [`${"#".repeat(upTo(6))} *${plain}*`, plain];
    },
    () => {
      const [markdown, plain] = code();
      return [`- item\n\n${markdown.replace(/^/gm, "  ")}`, `item ${plain}`];
    },
    () => {
      const plain = several(6, text, "\n");
      return [plain.replace(/^/gm, "> "), plain];
    },
  ];
  return Array.from({ length: upTo(6) }, () => pick(kinds)());
}

test("no character is lost from random documents, whole or in chunks", () => {
  const solid = (text: string) => text.replace(/\s+/g, "");
  for (let seed = 1; seed <= 400; seed++) {
    const pieces = randomPieces(seed);
    const markdown = pieces.map(([source]) => source).join("\n\n");
    const seen = solid(pieces.map(([, plain]) => plain).join(""));
    assert.equal(solid(markdownToText(markdown)), seen, `seed ${seed}`);
    const document = {
      ...{ markdown, segments: [], anchors: [], assets: [], warnings: [] },
      metadata: { mediaType: "text/markdown" },
      producer: { name: "x", version: "1", converter: "x@1", leavesMachine: false },
    };
    const chunks = chunk(document, { maxChars: [20, 130, 700, 2000][seed % 4] as number });
    assert.equal(solid(chunks.map((c) => c.plain).join("")), seen, `chunks, seed ${seed}`);
  }
});

test("every value of a random table is under its own column's name", async () => {
  const words = [
    ...["alpha", "beta.", "日本語。", "😀", "a|b", "*x*", "_y_", "<b>", "R&D", "&amp;", "[1]"],
    ...["`c`", "\\", "$5", "~z~", "# h", "- i", "1.", "https://a.example/?a=1&b=2"],
  ];
  for (let seed = 1; seed <= 150; seed++) {
    const { random, upTo, pick, several } = randomFrom(seed);
    const names = ["City", "Boats", "Notes", "Owner"].slice(0, 1 + upTo(3));
    const cell = () => (random() < 0.15 ? "" : several(4, () => pick(words), " "));
    const rows = Array.from({ length: upTo(12) }, () => names.map(cell));
    const seen = rows
      .map((row) => row.flatMap((v, i) => (v === "" ? [] : [`${names[i]}: ${v}`])).join("; "))
      .filter((line) => line !== "");
    // A column with no values is named in a line of its own.
    if (names.some((_, i) => rows.every((row) => row[i] === ""))) seen.unshift(names.join("; "));

    const html = (tag: string) => (row: string[]) =>
      `<tr>${row.map((v) => `<${tag}>${v.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</${tag}>`).join("")}</tr>`;
    const files = {
      "a.html": `<table>${html("th")(names)}${rows.map(html("td")).join("")}</table>`,
      "a.csv": [names, ...rows].map((row) => row.map((v) => `"${v}"`).join(",")).join("\n"),
    };
    for (const [name, text] of Object.entries(files)) {
      const document = await convert(Buffer.from(text), { name });
      const lines = markdownToText(document.markdown).split("\n");
      assert.deepEqual(lines, seen, `${name}, seed ${seed}`);
      const whole = chunk(document, { maxChars: 100_000 }).map((c) => c.plain);
      assert.deepEqual(whole, [seen.join("\n")], `chunk of ${name}, seed ${seed}`);
    }
  }
});
