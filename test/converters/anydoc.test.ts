import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { convert } from "../../src/convert.ts";
import { anydocConverter } from "../../src/converters/anydoc.ts";
import type { CanonicalDocument } from "../../src/document.ts";
import { ConvertError } from "../../src/errors.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";
import { buildOds, buildXlsb } from "../support/office-fixtures.ts";

const types = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
  odp: "application/vnd.oasis.opendocument.presentation",
  epub: "application/epub+zip",
  rtf: "application/rtf",
};

const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "anydoc",
  leavesMachine: false,
};

const bytesOf = (file: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/office/${file}`, import.meta.url)));

async function run(
  file: string,
  mediaType: string,
  limits = defaultLimits,
): Promise<CanonicalDocument> {
  const result = await anydocConverter.convert({
    bytes: bytesOf(file),
    mediaType,
    hints: {},
    limits,
    depth: 0,
  });
  const doc = toCanonical(result, mediaType, producer);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
  return doc;
}

/** Each segment's markdown text with the anchors it maps to. */
const slices = (doc: CanonicalDocument) =>
  doc.segments.map((s) => ({
    text: doc.markdown.slice(s.start, s.end),
    anchors: s.anchors.map((id) => {
      const { id: _, ...rest } = doc.anchors.find(
        (a) => a.id === id,
      ) as (typeof doc.anchors)[number];
      return rest;
    }),
  }));

const docxMarkdown = `# Quarterly report

## Results

Revenue grew, see [the summary](https://example.com/summary).

- North
- South

| Region | Revenue |
| - | - |
| North | 12 |
| South | 9 |
`;

const people = {
  authors: ["Ada Lovelace"],
  created: "2024-03-01T10:00:00Z",
  modified: "2024-03-02T11:30:00Z",
  language: "en-GB",
};

test("accepts the office, legacy office, ODF, RTF and EPUB types", () => {
  assert.equal(anydocConverter.id, "anydoc");
  const legacy = [
    "application/msword",
    "application/vnd.ms-excel",
    "application/vnd.ms-powerpoint",
  ];
  assert.deepEqual(
    [...anydocConverter.accepts].sort(),
    [...Object.values(types), ...legacy].sort(),
  );
});

test("the wasm loads", async () => {
  assert.equal(await anydocConverter.available(), true);
});

for (const [file, mediaType, macros] of [
  ["report.docx", types.docx, false],
  ["report.docm", types.docm, true],
] as const) {
  test(`${file}: markdown, metadata, section anchors, warnings`, async () => {
    const doc = await run(file, mediaType);
    assert.equal(doc.markdown, docxMarkdown);
    assert.deepEqual(doc.metadata, {
      mediaType,
      title: "Quarterly report",
      pageCount: 2,
      ...people,
    });
    assert.deepEqual(doc.anchors, [
      { id: "a1", section: "Quarterly report" },
      { id: "a2", section: "Quarterly report > Results" },
    ]);
    assert.deepEqual(slices(doc), [
      { text: "# Quarterly report", anchors: [{ section: "Quarterly report" }] },
      {
        text: docxMarkdown.slice(docxMarkdown.indexOf("## Results"), -1),
        anchors: [{ section: "Quarterly report > Results" }],
      },
    ]);
    const codes = doc.warnings.map((w) => w.code);
    assert.deepEqual(codes, macros ? ["macros_ignored"] : []);
    assert.deepEqual(doc.assets, []);
  });
}

for (const [file, mediaType] of [
  ["update.pptx", types.pptx],
  ["update.pptm", types.pptm],
  ["update.odp", types.odp],
] as const) {
  test(`${file}: every block anchored by its slide, including the untitled one`, async () => {
    const doc = await run(file, mediaType);
    assert.equal(
      doc.markdown,
      "## Welcome\n\nOpening remarks\n\nUntitled slide body text\n\n## Wrap up\n\nThank you\n",
    );
    assert.deepEqual(doc.anchors, [
      { id: "a1", slide: 1 },
      { id: "a2", slide: 2 },
      { id: "a3", slide: 3 },
    ]);
    assert.deepEqual(slices(doc), [
      { text: "## Welcome\n\nOpening remarks", anchors: [{ slide: 1 }] },
      { text: "Untitled slide body text", anchors: [{ slide: 2 }] },
      { text: "## Wrap up\n\nThank you", anchors: [{ slide: 3 }] },
    ]);
    assert.deepEqual(doc.metadata, {
      mediaType,
      title: "Team update",
      pageCount: 3,
      ...people,
    });
    const macro = file.endsWith("pptm");
    assert.deepEqual(
      doc.warnings.map((w) => w.code),
      macro ? ["macros_ignored"] : [],
    );
  });
}

test("report.odt: sections from the heading path", async () => {
  const doc = await run("notes.odt", types.odt);
  assert.equal(
    doc.markdown,
    "# Field notes\n\nSoil samples were taken, see [the log](https://example.com/notes).\n\n## Sites\n\n- Ridge\n- Valley\n",
  );
  assert.deepEqual(doc.metadata, {
    mediaType: types.odt,
    title: "Field notes",
    pageCount: 4,
    ...people,
  });
  assert.deepEqual(slices(doc), [
    {
      text: "# Field notes\n\nSoil samples were taken, see [the log](https://example.com/notes).",
      anchors: [{ section: "Field notes" }],
    },
    { text: "## Sites\n\n- Ridge\n- Valley", anchors: [{ section: "Field notes > Sites" }] },
  ]);
  assert.deepEqual(doc.warnings, []);
});

test("sales.ods: tables anchored by sheet and range", async () => {
  const doc = await run("sales.ods", types.ods);
  assert.equal(
    doc.markdown,
    "## Sales\n\n| Region | Revenue |\n| - | - |\n| North | 12 |\n\n## Costs\n\n| Item | Cost |\n| - | - |\n| Rent | 5 |\n",
  );
  assert.deepEqual(doc.anchors, [
    { id: "a1", sheet: "Sales", range: "A1:B2" },
    { id: "a2", sheet: "Costs", range: "A1:B2" },
  ]);
  assert.deepEqual(
    slices(doc).map((s) => s.anchors),
    [[{ sheet: "Sales", range: "A1:B2" }], [{ sheet: "Costs", range: "A1:B2" }]],
  );
  assert.deepEqual(doc.metadata, { mediaType: types.ods, title: "Sales book", ...people });
});

test("budget.xlsb: tables anchored by sheet and range", async () => {
  const doc = await run("budget.xlsb", types.xlsb);
  assert.equal(
    doc.markdown,
    "## Budget\n\n| Item | Amount |\n| - | - |\n| Rent | 1200 |\n| Food | 450 |\n\n## Notes\n\n| Topic | Owner |\n| - | - |\n| Review | Ada |\n",
  );
  assert.deepEqual(doc.anchors, [
    { id: "a1", sheet: "Budget", range: "A1:B3" },
    { id: "a2", sheet: "Notes", range: "A1:B2" },
  ]);
  assert.deepEqual(
    slices(doc).map((s) => s.anchors),
    [[{ sheet: "Budget", range: "A1:B3" }], [{ sheet: "Notes", range: "A1:B2" }]],
  );
  assert.deepEqual(doc.metadata, { mediaType: types.xlsb });
});

test("single.xlsb: a lone sheet still anchors by its name", async () => {
  const doc = await run("single.xlsb", types.xlsb);
  assert.equal(doc.markdown, "| Item | Amount |\n| - | - |\n| Rent | 1200 |\n| Food | 450 |\n");
  assert.deepEqual(doc.anchors, [{ id: "a1", sheet: "Budget", range: "A1:B3" }]);
  assert.deepEqual(
    slices(doc).map((s) => s.anchors),
    [[{ sheet: "Budget", range: "A1:B3" }]],
  );
});

test("xlsb and ods sheets anchor their real used range, as xlsx does", async () => {
  const anchors = async (bytes: Uint8Array, mediaType: string) =>
    (
      await anydocConverter.convert({
        bytes,
        mediaType,
        hints: {},
        limits: defaultLimits,
        depth: 0,
      })
    ).anchors;
  assert.deepEqual((await anchors(buildXlsb(true, 1), types.xlsb))[0], {
    id: "a1",
    sheet: "Budget",
    range: "B2:C4",
  });
  assert.deepEqual((await anchors(buildOds(true), types.ods))[0], {
    id: "a1",
    sheet: "Sales",
    range: "B2:C3",
  });
});

test("book.epub: chapters are sections, metadata from the package file", async () => {
  const doc = await run("book.epub", types.epub);
  assert.equal(
    doc.markdown,
    "# A short book\n\n# Chapter one\n\nIt began quietly.\n\n# Chapter two\n\nIt ended loudly.\n",
  );
  assert.deepEqual(doc.metadata, {
    mediaType: types.epub,
    title: "A short book",
    authors: ["Ada Lovelace"],
    language: "en",
    created: "2024-03-01T00:00:00Z",
    modified: "2024-03-02T11:30:00Z",
  });
  assert.deepEqual(
    slices(doc).map((s) => [s.text, s.anchors]),
    [
      ["# A short book", [{ section: "A short book" }]],
      ["# Chapter one\n\nIt began quietly.", [{ section: "Chapter one" }]],
      ["# Chapter two\n\nIt ended loudly.", [{ section: "Chapter two" }]],
    ],
  );
});

test("plain.rtf: text without headings has no anchors", async () => {
  const doc = await run("plain.rtf", types.rtf);
  assert.equal(doc.markdown, "First paragraph of plain text.\n\nSecond paragraph.\n");
  assert.deepEqual(doc.anchors, []);
  assert.deepEqual(doc.segments, []);
  assert.deepEqual(doc.metadata, { mediaType: types.rtf });
});

test("estimate counts the format's own pages when it has them", async () => {
  const est = (file: string, mediaType: string) =>
    anydocConverter.estimate({
      bytes: bytesOf(file),
      mediaType,
      hints: {},
      limits: defaultLimits,
      depth: 0,
    });
  assert.deepEqual(await est("report.docx", types.docx), {
    mediaType: types.docx,
    bytes: bytesOf("report.docx").byteLength,
    pages: 2,
    pagesExact: true,
  });
  assert.equal((await est("update.pptx", types.pptx)).pages, 3);
  assert.equal((await est("notes.odt", types.odt)).pages, 4);
  assert.deepEqual(await est("plain.rtf", types.rtf), {
    mediaType: types.rtf,
    bytes: bytesOf("plain.rtf").byteLength,
    pages: 1,
    pagesExact: false,
  });
});

test("an inflated size over the limit is refused", async () => {
  await assert.rejects(
    run("report.docx", types.docx, { ...defaultLimits, maxInflatedBytes: 100 }),
    (e) =>
      e instanceof ConvertError &&
      e.code === "input_refused" &&
      e.details.limit === "maxInflatedBytes",
  );
});

test("bytes that are not the declared format fail as convert_failed", async () => {
  await assert.rejects(
    anydocConverter.convert({
      bytes: new TextEncoder().encode("not a document"),
      mediaType: types.rtf,
      hints: {},
      limits: defaultLimits,
      depth: 0,
    }),
    (e) => e instanceof ConvertError && e.code === "convert_failed",
  );
});

test("an xlsb with Excel 2007 beta sheet records converts like its published layout", async () => {
  const convert = async (bytes: Uint8Array) =>
    (
      await anydocConverter.convert({
        bytes,
        mediaType: types.xlsb,
        hints: {},
        limits: defaultLimits,
        depth: 0,
      })
    ).anchors;
  assert.deepEqual(await convert(buildXlsb(false, 0, true)), await convert(buildXlsb()));
});

test("a document that holds only an image says that its text was not read", async () => {
  const ns =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  const picture =
    '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="scan"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="scan"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId50"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
  const build = (extra: string) => {
    const parts = unzipSync(
      readFileSync(new URL("../fixtures/office/report.docx", import.meta.url)),
    );
    parts["word/document.xml"] = strToU8(
      `<w:document ${ns}><w:body>${picture}${extra}</w:body></w:document>`,
    );
    parts["word/_rels/document.xml.rels"] = strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId50" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/scan.png"/></Relationships>',
    );
    parts["word/media/scan.png"] = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    return zipSync(parts);
  };
  const scan = await convert(build(""));
  assert.equal(scan.assets.length, 1);
  assert.deepEqual(
    scan.warnings.map((w) => w.code),
    ["needs_ocr"],
  );
  const captioned = await convert(build("<w:p><w:r><w:t>Figure 1</w:t></w:r></w:p>"));
  assert.deepEqual(captioned.warnings, []);
});

test("hidden slides and hidden Word text are kept and named in a warning", async () => {
  const edit = (file: string, part: string, from: RegExp, to: string) => {
    const parts = unzipSync(bytesOf(file));
    const xml = new TextDecoder().decode(parts[part]);
    assert.match(xml, from);
    parts[part] = strToU8(xml.replace(from, to));
    return zipSync(parts);
  };
  const deck = await convert(
    edit("update.pptx", "ppt/slides/slide2.xml", /<p:sld /, '<p:sld show="0" '),
  );
  const kept = deck.warnings.filter((w) => w.code === "hidden_text_kept");
  assert.equal(kept.length, 1);
  assert.equal(deck.anchors.find((a) => a.id === kept[0]?.anchor)?.slide, 2);
  const report = await convert(
    edit("report.docx", "word/document.xml", /<w:r>/, "<w:r><w:rPr><w:vanish/></w:rPr>"),
  );
  assert.ok(report.warnings.some((w) => w.code === "hidden_text_kept"));
  const shown = await convert(
    edit("report.docx", "word/document.xml", /<w:r>/, '<w:r><w:rPr><w:vanish w:val="0"/></w:rPr>'),
  );
  assert.ok(!shown.warnings.some((w) => w.code === "hidden_text_kept"));
});

/** A fixture with one part changed. */
function edited(file: string, part: string, edit: (xml: string) => string, more = {}): Uint8Array {
  const files = unzipSync(bytesOf(file));
  const xml = strFromU8(files[part] as Uint8Array);
  const changed = edit(xml);
  assert.notEqual(changed, xml);
  return zipSync({ ...files, ...more, [part]: strToU8(changed) });
}

test("superscripts and subscripts of a DOCX, ODT and PPTX become <sup> and <sub>", async () => {
  const run = (text: string, align?: string) =>
    `<w:r>${align ? `<w:rPr><w:b/><w:vertAlign w:val="${align}"/></w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const docx = await convert(
    edited("report.docx", "word/document.xml", (xml) =>
      xml.replace(
        "</w:body>",
        // The first setting is on the paragraph mark, which is not text.
        `<w:p><w:pPr><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:pPr>${run("10")}${run("6", "superscript")}${run(" H")}${run("2", "subscript")}${run("O")}${run("x", "baseline")}</w:p></w:body>`,
      ),
    ),
    { name: "a.docx" },
  );
  assert.match(docx.markdown, /^10<sup>\*\*6\*\*<\/sup> H<sub>\*\*2\*\*<\/sub>O\*\*x\*\*$/m);

  const odt = await convert(
    edited("notes.odt", "content.xml", (xml) =>
      xml
        .replace(
          "<office:body>",
          '<office:automatic-styles xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><style:style style:name="Up9" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style><style:style style:name="Down9" style:family="text"><style:text-properties style:text-position="-33% 58%"/></style:style></office:automatic-styles><office:body>',
        )
        .replace(
          "</office:text>",
          '<text:p>10<text:span text:style-name="Up9">6</text:span> H<text:span text:style-name="Down9">2</text:span>O</text:p></office:text>',
        ),
    ),
    { name: "a.odt" },
  );
  assert.match(odt.markdown, /^10<sup>6<\/sup> H<sub>2<\/sub>O$/m);

  const pptx = await convert(
    edited("update.pptx", "ppt/slides/slide1.xml", (xml) =>
      xml.replace(
        "</a:p>",
        '<a:r><a:rPr lang="en"/><a:t> 10</a:t></a:r><a:r><a:rPr lang="en" baseline="30000"/><a:t>6</a:t></a:r></a:p>',
      ),
    ),
    { name: "a.pptx" },
  );
  assert.match(pptx.markdown, / 10<sup>6<\/sup>/);
  // The marks never reach a section name.
  for (const doc of [docx, odt, pptx]) assert.doesNotMatch(JSON.stringify(doc), /[\uE5B1-\uE5B3]/);
});

test("comments in a DOCX or ODT are left out with a warning", async () => {
  const odt = await convert(
    edited("notes.odt", "content.xml", (xml) =>
      xml.replace(
        "</office:text>",
        '<text:p>Before<office:annotation office:name="1"><dc:creator>Bob</dc:creator><text:p>check this</text:p></office:annotation> after.</text:p></office:text>',
      ),
    ),
    { name: "a.odt" },
  );
  assert.match(odt.markdown, /^Before after\.$/m);
  const docx = await convert(
    zipSync({
      ...unzipSync(bytesOf("report.docx")),
      "word/comments.xml": strToU8(
        '<w:comments><w:comment w:id="0" w:author="Bob"><w:p/></w:comment></w:comments>',
      ),
    }),
    { name: "a.docx" },
  );
  for (const doc of [odt, docx]) {
    assert.deepEqual(
      doc.warnings.map((w) => [w.code, w.message]),
      [["comments_ignored", "1 comment(s) were left out."]],
    );
  }
});

test("text that RTF marks as deleted is left out", async () => {
  const rtf = String.raw`{\rtf1\ansi Keep {\b\deleted gone {\i too} \'e9 \} }this {\deleted no\deleted0  yes} {\bin3 }}{ \{end\}\par}`;
  const doc = await convert(strToU8(rtf), { name: "a.rtf" });
  assert.equal(doc.markdown.replace(/ +/g, " "), "Keep this yes {end}\n");
});
