import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type Anchor, canonicalDocumentSchema, convert, estimate } from "../src/index.ts";
import { validate } from "./support/json-schema.ts";

const T = {
  md: "text/markdown",
  html: "text/html",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  vtt: "text/vtt",
  srt: "application/x-subrip",
  eml: "message/rfc822",
  msg: "application/vnd.ms-outlook",
  pdf: "application/pdf",
  rtf: "application/rtf",
  epub: "application/epub+zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};

interface Row {
  file: string;
  type: string;
  converter: string;
  /** Anchor fields that must match exactly one anchor, and the markdown its segment covers. */
  slices: Array<[Partial<Record<string, unknown>>, string]>;
  /** The whole markdown, where a per-format converter test pins the same string. */
  markdown?: string;
}

const reportBody =
  "## Results\n\nRevenue grew, see [the summary](https://example.com/summary).\n\n- North\n- South\n\n| Region | Revenue |\n| ------ | ------- |\n| North  | 12      |\n| South  | 9       |\n";
const docxMarkdown = `# Quarterly report\n\n${reportBody}`;
const slides =
  "## Welcome\n\nOpening remarks\n\nUntitled slide body text\n\n## Wrap up\n\nThank you\n";
const cues =
  "Welcome to the talk.\n\nAlice: Thanks for coming, everyone.\n\nFirst line of the cue\\\nsecond line of the cue\n";
const budget =
  "## Budget\n\n| Item | Amount | Due        | Paid  |\n| ---- | ------ | ---------- | ----- |\n| Rent | 1200.5 | 2024-01-01 | TRUE  |\n| Food | 300    | 2024-02-01 | FALSE |\n\n## Notes\n\n| Note     |\n| -------- |\n| Reviewed |\n";
const slideSlices: Row["slices"] = [
  [{ slide: 1 }, "## Welcome\n\nOpening remarks"],
  [{ slide: 2 }, "Untitled slide body text"],
  [{ slide: 3 }, "## Wrap up\n\nThank you"],
];
const sheetSlices: Row["slices"] = [
  [
    { sheet: "Budget" },
    "## Budget\n\n| Item | Amount | Due        | Paid  |\n| ---- | ------ | ---------- | ----- |\n| Rent | 1200.5 | 2024-01-01 | TRUE  |\n| Food | 300    | 2024-02-01 | FALSE |",
  ],
  [{ sheet: "Notes" }, "## Notes\n\n| Note     |\n| -------- |\n| Reviewed |"],
];
const docxSlices: Row["slices"] = [
  [{ section: "Quarterly report" }, "# Quarterly report"],
  [{ section: "Quarterly report > Results" }, reportBody.trimEnd()],
];
const cueSlices: Row["slices"] = [
  [{ startS: 1, endS: 3.5 }, "Welcome to the talk."],
  [{ startS: 4, endS: 6.25 }, "Alice: Thanks for coming, everyone."],
  [{ startS: 65, endS: 68.125 }, "First line of the cue\\\nsecond line of the cue"],
];

const rows: Row[] = [
  {
    file: "markdown/report.mdown",
    type: T.md,
    converter: "markdown@1",
    slices: [
      [{ section: "Quarterly report" }, "# Quarterly report"],
      [
        { section: "Quarterly report > Results" },
        `${reportBody}\nInline math $x^2$ and a block:\n\n$$\na + b = c\n$$\n\n\`\`\`js\nconsole.log(1);\n\`\`\``,
      ],
    ],
    markdown: `Preface text before any heading.\n\n# Quarterly report\n\n${reportBody}\nInline math $x^2$ and a block:\n\n$$\na + b = c\n$$\n\n\`\`\`js\nconsole.log(1);\n\`\`\`\n`,
  },
  {
    file: "html/report.html",
    type: T.html,
    converter: "html@1",
    slices: [
      [{ fragment: "quarterly-report" }, "# Quarterly report"],
      [{ fragment: "results" }, "## Results"],
      [{ fragment: "summary" }, "Revenue grew, see [the summary](https://example.com/summary)."],
    ],
    markdown: `# Quarterly report\n\n${reportBody}\n![Chart](https://example.com/x.png)\n`,
  },
  {
    file: "csv/regions.csv",
    type: T.csv,
    converter: "csv@1",
    slices: [
      [
        { sheet: "regions", range: "A1:B4" },
        "| Region     | Revenue |\n| ---------- | ------- |\n| North      | 12      |\n| South      | 9       |\n| East, West | 7       |",
      ],
    ],
  },
  {
    file: "csv/regions.tsv",
    type: T.tsv,
    converter: "csv@1",
    slices: [
      [
        { sheet: "regions", range: "A1:B3" },
        "| Region | Revenue |\n| ------ | ------- |\n| North  | 12      |\n| South  | 9       |",
      ],
    ],
  },
  {
    file: "xlsx/budget.xlsx",
    type: T.xlsx,
    converter: "xlsx@1",
    slices: sheetSlices,
    markdown: budget,
  },
  {
    file: "xlsx/budget.xlsm",
    type: T.xlsm,
    converter: "xlsx@1",
    slices: sheetSlices,
    markdown: budget,
  },
  {
    file: "captions/talk.vtt",
    type: T.vtt,
    converter: "captions@1",
    slices: cueSlices,
    markdown: cues,
  },
  {
    file: "captions/talk.srt",
    type: T.srt,
    converter: "captions@1",
    slices: cueSlices,
    markdown: cues,
  },
  {
    file: "pdf/report.pdf",
    type: T.pdf,
    converter: "pdf@1",
    slices: [
      [{ page: 1 }, "## Quarterly report\n\n## Revenue grew steadily across all regions."],
      [{ page: 2 }, "Costs stayed flat while headcount held steady."],
    ],
  },
  {
    file: "office/report.docx",
    type: T.docx,
    converter: "anydoc@1",
    slices: docxSlices,
    markdown: docxMarkdown,
  },
  {
    file: "office/report.docm",
    type: T.docm,
    converter: "anydoc@1",
    slices: docxSlices,
    markdown: docxMarkdown,
  },
  {
    file: "office/update.pptx",
    type: T.pptx,
    converter: "anydoc@1",
    slices: slideSlices,
    markdown: slides,
  },
  {
    file: "office/update.pptm",
    type: T.pptm,
    converter: "anydoc@1",
    slices: slideSlices,
    markdown: slides,
  },
  {
    file: "office/notes.odt",
    type: T.odt,
    converter: "anydoc@1",
    slices: [
      [
        { section: "Field notes" },
        "# Field notes\n\nSoil samples were taken, see [the log](https://example.com/notes).",
      ],
      [{ section: "Field notes > Sites" }, "## Sites\n\n- Ridge\n- Valley"],
    ],
  },
  {
    file: "office/sales.ods",
    type: T.ods,
    converter: "anydoc@1",
    slices: [
      [
        { sheet: "Sales" },
        "## Sales\n\n| Region | Revenue |\n| ------ | ------- |\n| North  | 12      |",
      ],
      [{ sheet: "Costs" }, "## Costs\n\n| Item | Cost |\n| ---- | ---- |\n| Rent | 5    |"],
    ],
  },
  {
    file: "office/update.odp",
    type: T.odp,
    converter: "anydoc@1",
    slices: slideSlices,
    markdown: slides,
  },
  {
    file: "office/budget.xlsb",
    type: T.xlsb,
    converter: "anydoc@1",
    slices: [
      [
        { sheet: "Budget" },
        "## Budget\n\n| Item | Amount |\n| ---- | ------ |\n| Rent | 1200   |\n| Food | 450    |",
      ],
      [
        { sheet: "Notes" },
        "## Notes\n\n| Topic  | Owner |\n| ------ | ----- |\n| Review | Ada   |",
      ],
    ],
  },
  {
    file: "office/plain.rtf",
    type: T.rtf,
    converter: "anydoc@1",
    slices: [],
    markdown: "First paragraph of plain text.\n\nSecond paragraph.\n",
  },
  {
    file: "office/book.epub",
    type: T.epub,
    converter: "anydoc@1",
    slices: [
      [{ section: "A short book" }, "# A short book"],
      [{ section: "Chapter two" }, "# Chapter two\n\nIt ended loudly."],
    ],
  },
  {
    file: "email/note.eml",
    type: T.eml,
    converter: "email@1",
    slices: [[{ section: "attachments" }, "## Attachments\n\n- regions.csv\n- forward.eml"]],
    markdown:
      "# Quarterly note\n\nTotals are **up**.\n\n## Attachments\n\n- regions.csv\n- forward.eml\n",
  },
  {
    file: "email/note.msg",
    type: T.msg,
    converter: "email@1",
    slices: [
      [{ section: "Quarterly note" }, "# Quarterly note\n\nTotals are **up**.\n\n- North\n- South"],
    ],
    markdown: "# Quarterly note\n\nTotals are **up**.\n\n- North\n- South\n",
  },
];

const fixtureUrl = (file: string) => new URL(`./fixtures/${file}`, import.meta.url);
const matches = (anchor: Anchor, want: Record<string, unknown>) =>
  Object.entries(want).every(([k, v]) => (anchor as unknown as Record<string, unknown>)[k] === v);

for (const row of rows) {
  test(`${row.file} converts to ${row.type}`, async () => {
    const bytes = readFileSync(fixtureUrl(row.file));
    const name = row.file.split("/").pop();
    // Only PDFs name their converter: an installed LiteParse peer is picked ahead of the text-layer engine.
    const converter = row.type === T.pdf ? row.converter.split("@")[0] : undefined;
    const doc = await convert(bytes, converter === undefined ? { name } : { name, converter });

    assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
    assert.equal(doc.metadata.mediaType, row.type);
    assert.equal(doc.producer.converter, row.converter);
    if (row.markdown !== undefined) assert.equal(doc.markdown, row.markdown);

    const ids = doc.anchors.map((a) => a.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const w of doc.warnings) if (w.anchor !== undefined) assert.ok(ids.includes(w.anchor));
    let previousEnd = 0;
    for (const seg of doc.segments) {
      for (const id of seg.anchors) assert.ok(ids.includes(id), `anchor ${id} exists`);
      assert.ok(seg.start >= previousEnd, "segments are ordered and do not overlap");
      assert.ok(seg.end > seg.start && seg.end <= doc.markdown.length);
      assert.ok(seg.start === 0 || doc.markdown[seg.start - 1] === "\n", "starts at a block start");
      assert.ok(
        seg.end === doc.markdown.length || doc.markdown[seg.end] === "\n",
        "ends at a line end",
      );
      previousEnd = seg.end;
    }

    for (const [want, expected] of row.slices) {
      const anchor = doc.anchors.find((a) => matches(a, want));
      assert.ok(anchor, `anchor ${JSON.stringify(want)} exists`);
      const seg = doc.segments.find((s) => s.anchors.includes(anchor.id));
      assert.ok(seg, `segment for ${JSON.stringify(want)}`);
      const slice = doc.markdown.slice(seg.start, seg.end);
      assert.equal(slice, expected, `slice for ${JSON.stringify(want)}: ${JSON.stringify(slice)}`);
    }
  });

  test(`${row.file} estimates its size and pages`, async () => {
    const bytes = readFileSync(fixtureUrl(row.file));
    const est = await estimate(bytes, { name: row.file.split("/").pop() });
    assert.equal(est.mediaType, row.type);
    assert.equal(est.bytes, bytes.byteLength);
    assert.ok(est.pages >= 1);
  });
}
