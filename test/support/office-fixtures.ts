import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";

type Parts = Record<string, string | Uint8Array>;

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function zip(parts: Parts, storedFirst?: string): Uint8Array {
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  if (storedFirst !== undefined)
    files[storedFirst] = [strToU8(String(parts[storedFirst])), { level: 0 }];
  for (const [name, data] of Object.entries(parts)) {
    if (name === storedFirst) continue;
    files[name] = typeof data === "string" ? strToU8(data) : data;
  }
  return zipSync(files, { mtime: new Date(Date.UTC(2024, 0, 1)) });
}

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const rels = (items: string[]) =>
  `${XML}<Relationships xmlns="${PKG_REL}">${items.join("")}</Relationships>`;

const coreXml = (title: string) =>
  `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${title}</dc:title><dc:creator>Ada Lovelace</dc:creator><dc:language>en-GB</dc:language><dcterms:created xsi:type="dcterms:W3CDTF">2024-03-01T10:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2024-03-02T11:30:00Z</dcterms:modified></cp:coreProperties>`;

const docxStyles = `${XML}<w:styles xmlns:w="${NS_W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>`;

const docxNumbering = `${XML}<w:numbering xmlns:w="${NS_W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

const wp = (style: string | undefined, text: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const li = (text: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${wp(undefined, text)}</w:tc>`;
const row = (header: boolean, ...cells: string[]) =>
  `<w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.map(cell).join("")}</w:tr>`;

const docxBody = `<w:body>${wp("Heading1", "Quarterly report")}${wp("Heading2", "Results")}<w:p><w:r><w:t xml:space="preserve">Revenue grew, see </w:t></w:r><w:hyperlink r:id="rIdLink"><w:r><w:t>the summary</w:t></w:r></w:hyperlink><w:r><w:t>.</w:t></w:r></w:p>${li("North")}${li("South")}<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${row(true, "Region", "Revenue")}${row(false, "North", "12")}${row(false, "South", "9")}</w:tbl><w:sectPr/></w:body>`;

const docxParts = (macro: boolean): Parts => {
  const parts: Parts = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${macro ? '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>' : ""}<Override PartName="/word/document.xml" ContentType="application/vnd.${macro ? "ms-word.document.macroEnabled.main" : "openxmlformats-officedocument.wordprocessingml.document.main"}+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    "_rels/.rels": rels([
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`,
      `<Relationship Id="rId2" Type="${PKG_REL.replace("/relationships", "")}/relationships/metadata/core-properties" Target="docProps/core.xml"/>`,
      `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`,
    ]),
    "word/document.xml": `${XML}<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}">${docxBody}</w:document>`,
    "word/_rels/document.xml.rels": rels([
      `<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/>`,
      `<Relationship Id="rIdNum" Type="${REL}/numbering" Target="numbering.xml"/>`,
      `<Relationship Id="rIdLink" Type="${REL}/hyperlink" Target="https://example.com/summary" TargetMode="External"/>`,
      ...(macro
        ? [
            `<Relationship Id="rIdVba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>`,
          ]
        : []),
    ]),
    "word/styles.xml": docxStyles,
    "word/numbering.xml": docxNumbering,
    "docProps/core.xml": coreXml("Quarterly report"),
    "docProps/app.xml": `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>`,
  };
  if (macro) parts["word/vbaProject.bin"] = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]);
  return parts;
};

export const buildDocx = (): Uint8Array => zip(docxParts(false), "[Content_Types].xml");
export const buildDocm = (): Uint8Array => zip(docxParts(true), "[Content_Types].xml");

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";

const shape = (id: number, name: string, text: string, ph?: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
const slideXml = (...shapes: string[]) =>
  `${XML}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join("")}</p:spTree></p:cSld></p:sld>`;

const pptxParts = (macro: boolean): Parts => {
  const slides = [
    slideXml(
      shape(2, "Title 1", "Welcome", "title"),
      shape(3, "Content 2", "Opening remarks", "body"),
    ),
    slideXml(shape(2, "Content 1", "Untitled slide body text")),
    slideXml(shape(2, "Title 1", "Wrap up", "title"), shape(3, "Content 2", "Thank you", "body")),
  ];
  const parts: Parts = {
    "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${macro ? '<Default Extension="bin" ContentType="application/vnd.ms-office.vbaProject"/>' : ""}<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.${macro ? "ms-powerpoint.presentation.macroEnabled.main" : "openxmlformats-officedocument.presentationml.presentation.main"}+xml"/>${[1, 2, 3].map((n) => `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`,
    "_rels/.rels": rels([
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/>`,
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>`,
      `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`,
    ]),
    "ppt/presentation.xml": `${XML}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:sldIdLst><p:sldId id="256" r:id="rId11"/><p:sldId id="257" r:id="rId12"/><p:sldId id="258" r:id="rId13"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([
      ...[1, 2, 3].map(
        (n) =>
          `<Relationship Id="rId${10 + n}" Type="${REL}/slide" Target="slides/slide${n}.xml"/>`,
      ),
      ...(macro
        ? [
            `<Relationship Id="rId20" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/>`,
          ]
        : []),
    ]),
    "docProps/core.xml": coreXml("Team update"),
    "docProps/app.xml": `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Slides>3</Slides></Properties>`,
  };
  slides.forEach((s, i) => {
    parts[`ppt/slides/slide${i + 1}.xml`] = s;
  });
  if (macro) parts["ppt/vbaProject.bin"] = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]);
  return parts;
};

export const buildPptx = (): Uint8Array => zip(pptxParts(false), "[Content_Types].xml");
export const buildPptm = (): Uint8Array => zip(pptxParts(true), "[Content_Types].xml");

const NS_OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const NS_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const NS_TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0";
const NS_DRAW = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const NS_XLINK = "http://www.w3.org/1999/xlink";
const NS_META = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
const NS_DC = "http://purl.org/dc/elements/1.1/";

const odfNs = `xmlns:office="${NS_OFFICE}" xmlns:text="${NS_TEXT}" xmlns:table="${NS_TABLE}" xmlns:draw="${NS_DRAW}" xmlns:xlink="${NS_XLINK}" xmlns:meta="${NS_META}" xmlns:dc="${NS_DC}"`;

const odfMeta = (title: string, extra = "") =>
  `${XML}<office:document-meta ${odfNs} office:version="1.3"><office:meta><dc:title>${title}</dc:title><meta:initial-creator>Ada Lovelace</meta:initial-creator><dc:language>en-GB</dc:language><meta:creation-date>2024-03-01T10:00:00Z</meta:creation-date><dc:date>2024-03-02T11:30:00Z</dc:date>${extra}</office:meta></office:document-meta>`;

const odf = (mime: string, content: string, meta: string): Uint8Array =>
  zip(
    {
      mimetype: mime,
      "META-INF/manifest.xml": `${XML}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`,
      "meta.xml": meta,
      "content.xml": content,
    },
    "mimetype",
  );

export const buildOdt = (): Uint8Array =>
  odf(
    "application/vnd.oasis.opendocument.text",
    `${XML}<office:document-content ${odfNs} office:version="1.3"><office:body><office:text><text:h text:outline-level="1">Field notes</text:h><text:p>Soil samples were taken, see <text:a xlink:href="https://example.com/notes" xlink:type="simple">the log</text:a>.</text:p><text:h text:outline-level="2">Sites</text:h><text:list><text:list-item><text:p>Ridge</text:p></text:list-item><text:list-item><text:p>Valley</text:p></text:list-item></text:list></office:text></office:body></office:document-content>`,
    odfMeta("Field notes", '<meta:document-statistic meta:page-count="4"/>'),
  );

/** `offset` puts the Sales sheet's data at B2: an empty row above it and an empty cell before each row. */
export const buildOds = (offset = false): Uint8Array =>
  odf(
    "application/vnd.oasis.opendocument.spreadsheet",
    `${XML}<office:document-content ${odfNs} office:version="1.3"><office:body><office:spreadsheet><table:table table:name="Sales">${offset ? "<table:table-row><table:table-cell/></table:table-row>" : ""}<table:table-row>${offset ? "<table:table-cell/>" : ""}<table:table-cell office:value-type="string"><text:p>Region</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Revenue</text:p></table:table-cell></table:table-row><table:table-row>${offset ? "<table:table-cell/>" : ""}<table:table-cell office:value-type="string"><text:p>North</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="12"><text:p>12</text:p></table:table-cell></table:table-row></table:table><table:table table:name="Costs"><table:table-row><table:table-cell office:value-type="string"><text:p>Item</text:p></table:table-cell><table:table-cell office:value-type="string"><text:p>Cost</text:p></table:table-cell></table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>Rent</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="5"><text:p>5</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`,
    odfMeta("Sales book"),
  );

const odpPage = (name: string, ...frames: string[]) =>
  `<draw:page draw:name="${name}">${frames.join("")}</draw:page>`;
const odpFrame = (cls: string, text: string) =>
  `<draw:frame><draw:text-box><text:p>${text}</text:p></draw:text-box></draw:frame>`.replace(
    "<draw:frame>",
    `<draw:frame presentation:class="${cls}">`,
  );

export const buildOdp = (): Uint8Array =>
  odf(
    "application/vnd.oasis.opendocument.presentation",
    `${XML}<office:document-content ${odfNs} xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" office:version="1.3"><office:body><office:presentation>${odpPage("page1", odpFrame("title", "Welcome"), odpFrame("outline", "Opening remarks"))}${odpPage("page2", odpFrame("outline", "Untitled slide body text"))}${odpPage("page3", odpFrame("title", "Wrap up"), odpFrame("outline", "Thank you"))}</office:presentation></office:body></office:document-content>`,
    odfMeta("Team update", '<meta:document-statistic meta:page-count="3"/>'),
  );

export const buildEpub = (): Uint8Array =>
  zip(
    {
      mimetype: "application/epub+zip",
      "META-INF/container.xml": `${XML}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
      "OEBPS/content.opf": `${XML}<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:identifier id="id">urn:uuid:0000</dc:identifier><dc:title>A short book</dc:title><dc:creator>Ada Lovelace</dc:creator><dc:language>en</dc:language><dc:date>2024-03-01</dc:date><meta property="dcterms:modified">2024-03-02T11:30:00Z</meta></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`,
      "OEBPS/ch1.xhtml": `${XML}<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter one</h1><p>It began quietly.</p></body></html>`,
      "OEBPS/ch2.xhtml": `${XML}<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Chapter two</h1><p>It ended loudly.</p></body></html>`,
    },
    "mimetype",
  );

export const buildRtf = (): Uint8Array =>
  strToU8(
    "{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}}\\f0\\fs24 First paragraph of plain text.\\par Second paragraph.\\par}",
  );

/** One BIFF12 record: variable-length type, variable-length size, payload. */
function record(type: number, payload: number[] = []): number[] {
  const varint = (n: number): number[] => {
    const out: number[] = [];
    let rest = n;
    do {
      const low = rest & 0x7f;
      rest >>= 7;
      out.push(rest > 0 ? low | 0x80 : low);
    } while (rest > 0);
    return out;
  };
  return [...varint(type), ...varint(payload.length), ...payload];
}

const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const wide = (s: string): number[] => [
  ...u32(s.length),
  ...[...s].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]),
];
const f64 = (n: number): number[] => [...new Uint8Array(new Float64Array([n]).buffer)];

/**
 * A minimal binary workbook: two sheets, Budget and Notes; `offset` moves every cell down and
 * right by that many; `prerelease` writes each BrtBundleSh as Excel 2007 betas did, with 4
 * extra bytes before iTabID.
 */
export const buildXlsb = (single = false, offset = 0, prerelease = false): Uint8Array => {
  const bundle = (tab: number, relId: string, name: string) =>
    record(156, [
      ...(prerelease ? u32(0) : []),
      ...u32(0),
      ...u32(tab),
      ...wide(relId),
      ...wide(name),
    ]);
  const cellSt = (col: number, s: string) =>
    record(6, [...u32(col + offset), ...u32(0), ...wide(s)]);
  const cellReal = (col: number, n: number) =>
    record(5, [...u32(col + offset), ...u32(0), ...f64(n)]);
  const row = (r: number, ...cells: number[][]) => [
    ...record(0, [...u32(r + offset), ...u32(0), 0, 0, 0, 0, 0, 0, ...u32(0)]),
    ...cells.flat(),
  ];
  const workbook = [
    ...record(131),
    ...record(143),
    ...bundle(1, "rId1", "Budget"),
    ...(single ? [] : bundle(2, "rId2", "Notes")),
    ...record(144),
    ...record(132),
  ];
  const notes = [
    ...record(129),
    ...record(145),
    ...row(0, cellSt(0, "Topic"), cellSt(1, "Owner")),
    ...row(1, cellSt(0, "Review"), cellSt(1, "Ada")),
    ...record(146),
    ...record(130),
  ];
  const sheet = [
    ...record(129),
    ...record(145),
    ...row(0, cellSt(0, "Item"), cellSt(1, "Amount")),
    ...row(1, cellSt(0, "Rent"), cellReal(1, 1200)),
    ...row(2, cellSt(0, "Food"), cellReal(1, 450)),
    ...record(146),
    ...record(130),
  ];
  return zip(
    {
      "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/vnd.ms-excel.sheet.binary.macroEnabled.main"/><Override PartName="/xl/workbook.bin" ContentType="application/vnd.ms-excel.sheet.binary.macroEnabled.main"/><Override PartName="/xl/worksheets/sheet1.bin" ContentType="application/vnd.ms-excel.worksheet"/>${single ? "" : '<Override PartName="/xl/worksheets/sheet2.bin" ContentType="application/vnd.ms-excel.worksheet"/>'}</Types>`,
      "_rels/.rels": rels([
        `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.bin"/>`,
      ]),
      "xl/_rels/workbook.bin.rels": rels([
        `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.bin"/>${single ? "" : `<Relationship Id="rId2" Type="${REL}/worksheet" Target="worksheets/sheet2.bin"/>`}`,
      ]),
      "xl/workbook.bin": new Uint8Array(workbook),
      "xl/worksheets/sheet1.bin": new Uint8Array(sheet),
      ...(single ? {} : { "xl/worksheets/sheet2.bin": new Uint8Array(notes) }),
    },
    "[Content_Types].xml",
  );
};

export const fixtures: Record<string, () => Uint8Array> = {
  "budget.xlsb": () => buildXlsb(),
  "single.xlsb": () => buildXlsb(true),
  "report.docx": buildDocx,
  "report.docm": buildDocm,
  "update.pptx": buildPptx,
  "update.pptm": buildPptm,
  "notes.odt": buildOdt,
  "sales.ods": () => buildOds(),
  "update.odp": buildOdp,
  "book.epub": buildEpub,
  "plain.rtf": buildRtf,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = new URL("../fixtures/office/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  for (const [name, build] of Object.entries(fixtures)) writeFileSync(new URL(name, dir), build());
}
