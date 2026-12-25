# Formats

What each converter reads, and the anchors, metadata and warnings the built-in ones write. [api.md](api.md#detection) covers how the type is detected.

Where each kind of input runs:

| Input                                               | Runs                                                                                                                  | Anchors                     |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Documents, slides, spreadsheets, email, web pages   | Local                                                                                                                 | Page, slide, cells, section |
| Images, for the text in them and photo metadata     | Local, by OCR                                                                                                         | Page and position           |
| Images and pages, for what a picture or chart shows | Hosted only: [`vision`](hosted.md#vision-models)                                                                      | Page                        |
| Captions                                            | Local                                                                                                                 | Time range                  |
| Audio and video                                     | Local, with a [speech model](media.md) you add; or hosted, [`azure-content-understanding`](hosted.md#audio-and-video) | Time range                  |

Local converters are built in: they need no key, open no connection, and are the ones the command and the MCP server use. The rows marked hosted in the table below upload the file, and run only when your code passes the converter and names it. [Audio and video](#audio-and-video) convert here too, from code, with a speech model you add.

Every converter writes `metadata.mediaType` and `producer`. Anchor ids are `a1`, `a2`, … in order of first use, and identical anchors share one id. A block before the first anchor point, such as text before the first heading, has no segment.

| Format                                           | Media types                                                                                                                                                                                  | Converter                             | Library                                                                                             |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| PDF                                              | `application/pdf`                                                                                                                                                                            | `pdf`                                 | `@firecrawl/pdf-inspector-wasm`                                                                     |
| PDF, scanned or with a text layer                | `application/pdf`                                                                                                                                                                            | `liteparse`                           | `@llamaindex/liteparse`, `@tesseract.js-data/eng`                                                   |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG, HEIC, HEIF | `image/png`, `image/jpeg`, `image/tiff`, `image/webp`, `image/bmp`, `image/gif`, `image/svg+xml`, `image/heic`, `image/heif`                                                                 | `liteparse`                           | `@llamaindex/liteparse`, `@tesseract.js-data/eng`, `libheif-js` (optional peer, HEIC and HEIF only) |
| DOC, DOCX, DOCM, ODT, RTF, EPUB                  | `application/msword`, `…wordprocessingml.document`, `application/vnd.ms-word.document.macroEnabled.12`, `application/vnd.oasis.opendocument.text`, `application/rtf`, `application/epub+zip` | `anydoc`                              | `@firecrawl/anydoc-wasm`                                                                            |
| PPT, PPTX, PPTM, ODP                             | `application/vnd.ms-powerpoint`, `…presentationml.presentation`, `application/vnd.ms-powerpoint.presentation.macroEnabled.12`, `application/vnd.oasis.opendocument.presentation`             | `anydoc`                              | `@firecrawl/anydoc-wasm`                                                                            |
| XLS, XLSB, ODS                                   | `application/vnd.ms-excel`, `application/vnd.ms-excel.sheet.binary.macroEnabled.12`, `application/vnd.oasis.opendocument.spreadsheet`                                                        | `anydoc`                              | `@firecrawl/anydoc-wasm`                                                                            |
| XLSX, XLSM                                       | `…spreadsheetml.sheet`, `application/vnd.ms-excel.sheet.macroEnabled.12`                                                                                                                     | `xlsx`                                | `read-excel-file`, `saxen`                                                                          |
| CSV, TSV                                         | `text/csv`, `text/tab-separated-values`                                                                                                                                                      | `csv`                                 | `papaparse`                                                                                         |
| HTML                                             | `text/html`                                                                                                                                                                                  | `html`                                | `hast-util-from-html`, `hast-util-to-mdast`                                                         |
| Markdown                                         | `text/markdown`                                                                                                                                                                              | `markdown`                            | `mdast-util-from-markdown` with GFM, math, YAML frontmatter                                         |
| EML, MSG                                         | `message/rfc822`, `application/vnd.ms-outlook`                                                                                                                                               | `email`                               | `postal-mime`; `@kenjiuno/msgreader` and `rtf-stream-parser` for MSG                                |
| WebVTT, SRT                                      | `text/vtt`, `application/x-subrip`                                                                                                                                                           | `captions`                            | `media-captions`                                                                                    |
| Plain text, logs, source code, JSON, XML, YAML   | `text/plain`, `application/json`, `application/xml`, `application/yaml`                                                                                                                      | `text`                                | Built in                                                                                            |
| iCalendar                                        | `text/calendar`                                                                                                                                                                              | `calendar`                            | Built in                                                                                            |
| ZIP, TAR, GZIP, mbox                             | `application/zip`, `application/x-tar`, `application/gzip`, `application/mbox`                                                                                                               | `archive`                             | `fflate`                                                                                            |
| PDF, PNG, JPEG, BMP, TIFF, hosted                | `application/pdf`, `image/png`, `image/jpeg`, `image/bmp`, `image/tiff`                                                                                                                      | `azure-document-intelligence` (named) | `@azure-rest/ai-document-intelligence` (optional peer)                                              |
| PDF, PNG, JPEG, TIFF, WAV, MP3, MP4, hosted      | `application/pdf`, `image/png`, `image/jpeg`, `image/tiff`, `audio/wav`, `audio/mpeg`, `video/mp4`                                                                                           | `azure-content-understanding` (named) | Built-in `fetch`                                                                                    |
| PDF, PNG, JPEG, hosted                           | `application/pdf`, `image/png`, `image/jpeg`                                                                                                                                                 | `google-document-ai` (named)          | `@google-cloud/documentai` (optional peer)                                                          |
| Single-page PDF, PNG, JPEG, hosted               | `application/pdf`, `image/png`, `image/jpeg`                                                                                                                                                 | `textract` (named)                    | `@aws-sdk/client-textract` (optional peer)                                                          |
| PDF, DOCX, PPTX, XLSX, hosted                    | `application/pdf`, `…wordprocessingml.document`, `…presentationml.presentation`, `…spreadsheetml.sheet`                                                                                      | `context-dev` (named)                 | `context.dev` (optional peer)                                                                       |
| PDF, DOCX, PPTX, XLSX, hosted                    | `application/pdf`, `…wordprocessingml.document`, `…presentationml.presentation`, `…spreadsheetml.sheet`                                                                                      | `jina-reader` (named)                 | Runtime `fetch`                                                                                     |
| PDF, PNG, JPEG, WebP, AVIF, hosted               | `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/avif`                                                                                                                     | `mistral-ocr` (named)                 | `@mistralai/mistralai` (optional peer)                                                              |
| PDF, hosted                                      | `application/pdf`                                                                                                                                                                            | `reducto` (named)                     | `reductoai` (optional peer)                                                                         |
| PDF, PNG, JPEG, WebP, GIF, hosted                | `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/gif`                                                                                                                      | `vision` (named)                      | `ai`, `@ai-sdk/openai-compatible` (optional peers)                                                  |

`…` stands for `application/vnd.openxmlformats-officedocument.`.

## Licences and install sizes

Every default converter is in the default install. For hosted converters, the SDK versions in Built on are the tested minimums. You can install updates within each SDK’s caret range.

| Converter                     | Kind          | Formats                                                               | Built on                                                                | Licence                     | Install size                                                                                   |
| ----------------------------- | ------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------- |
| `pdf`                         | default       | PDF                                                                   | `@firecrawl/pdf-inspector-wasm`                                         | MIT                         | 6.0 MB                                                                                         |
| `anydoc`                      | default       | DOC, DOCX, DOCM, ODT, RTF, EPUB, PPT, PPTX, PPTM, ODP, XLS, XLSB, ODS | `@firecrawl/anydoc-wasm`                                                | MIT                         | 6.7 MB                                                                                         |
| `xlsx`                        | default       | XLSX, XLSM                                                            | `read-excel-file`, `saxen`                                              | MIT                         | 2.9 MB                                                                                         |
| `csv`                         | default       | CSV, TSV                                                              | `papaparse`, `chardet`                                                  | MIT                         | 0.7 MB                                                                                         |
| `html`                        | default       | HTML                                                                  | `hast-util-from-html`, `hast-util-to-mdast`                             | MIT                         | 0.2 MB                                                                                         |
| `article`                     | default       | HTML, when named: its [main text](#the-article-of-a-web-page)         | `@mozilla/readability`                                                  | Apache-2.0                  | 0.2 MB                                                                                         |
| `markdown`                    | default       | Markdown                                                              | `mdast-util-*`, `micromark-extension-*`, `yaml`                         | MIT; ISC for `yaml`         | 1.2 MB                                                                                         |
| `email`                       | default       | EML, MSG                                                              | `postal-mime`, `@kenjiuno/msgreader`, `rtf-stream-parser`               | MIT-0; Apache-2.0; MIT      | 1.8 MB                                                                                         |
| `captions`                    | default       | WebVTT, SRT                                                           | `media-captions`                                                        | MIT                         | 0.2 MB                                                                                         |
| `text`                        | default       | Plain text, logs, source code, JSON, XML, YAML                        | Built-in code                                                           | —                           | No additional package                                                                          |
| `calendar`                    | default       | iCalendar                                                             | Built-in code                                                           | —                           | No additional package                                                                          |
| `archive`                     | default       | ZIP, TAR, GZIP, mbox                                                  | `fflate`                                                                | MIT                         | No additional package                                                                          |
| `liteparse`                   | default       | PDF, images                                                           | `@llamaindex/liteparse@2.26.0`, `@tesseract.js-data/eng@1.0.0`, `exifr` | Apache-2.0; MIT for `exifr` | 86.4 MB: 71.2 MB LiteParse with the linux-x64 binary, 13.9 MB English OCR data, 1.3 MB `exifr` |
| `liteparse` HEIC decoder      | optional peer | HEIC, HEIF                                                            | `libheif-js@1.23.7`                                                     | LGPL-3.0                    | 9.1 MB                                                                                         |
| `azure-document-intelligence` | hosted        | PDF, PNG, JPEG, BMP, TIFF                                             | `@azure-rest/ai-document-intelligence@1.1.0`                            | MIT                         | Unmeasured                                                                                     |
| `azure-content-understanding` | hosted        | PDF, PNG, JPEG, TIFF, WAV, MP3, MP4                                   | Built-in `fetch`                                                        | —                           | No additional package                                                                          |
| `google-document-ai`          | hosted        | PDF, PNG, JPEG                                                        | `@google-cloud/documentai@10.4.1`                                       | Apache-2.0                  | unmeasured                                                                                     |
| `textract`                    | hosted        | Single-page PDF, PNG, JPEG                                            | `@aws-sdk/client-textract@3.1194.0`                                     | Apache-2.0                  | unmeasured                                                                                     |
| `context-dev`                 | hosted        | PDF, DOCX, PPTX, XLSX                                                 | `context.dev@3.44.1`                                                    | MIT                         | Unmeasured                                                                                     |
| `jina-reader`                 | hosted        | PDF, DOCX, PPTX, XLSX                                                 | Runtime `fetch`                                                         | —                           | No extra package                                                                               |
| `mistral-ocr`                 | hosted        | PDF, PNG, JPEG, WebP, AVIF                                            | `@mistralai/mistralai@4.2.0`                                            | Apache-2.0                  | 44.0 MB                                                                                        |
| `reducto`                     | hosted        | PDF                                                                   | `reductoai@0.22.0`                                                      | Apache-2.0                  | Unmeasured                                                                                     |
| `vision`                      | hosted        | PDF, PNG, JPEG, WebP, GIF                                             | `ai@7.1.15`, `@ai-sdk/openai-compatible@3.0.109`                        | Apache-2.0                  | 21.0 MB                                                                                        |

Licence is the `license` field of each package. GroveConvert itself is MIT.

Install sizes are the bytes of the package files on disk. For a default converter that is its own packages, a part of the default install above: shared dependencies are counted once there. For a hosted SDK it is the whole `node_modules` of a fresh `npm install --ignore-scripts` of the pinned versions, measured on linux-x64, 2026-12-20. `liteparse` carries a prebuilt binary per platform, so its size depends on the platform. `libheif-js` is measured the same way (`npm install --ignore-scripts libheif-js@1.23.7`: 1 package, WebAssembly, no native binary) and is not in the default install, because its licence is not permissive and it is large. Install it with `npm install libheif-js@1.23.7`.

## PDF

This is the `pdf` converter, the text-layer engine. PDFs go to LiteParse unless you name `pdf` or LiteParse cannot load here; see [PDF and images with LiteParse](#pdf-and-images-with-liteparse).

- **Anchors:** `{ page }`, 1-based, one per page with text. No `bbox`.
- **Metadata:** `title`, `authors`, `created`, `modified`, `pageCount`; `properties.subject`, `keywords`, `creator`, `producer` when present.
- **Warnings:** `needs_ocr`, one per page with no text layer, anchored to that page. `repeated_text_dropped`, for a file [too long to read again](#pdf). `active_content_ignored` when the file carries JavaScript, actions, launch commands or embedded files. None of them runs.
- **Errors:** an encrypted PDF fails with `input_refused`, `reason: "encrypted"`, even one that opens without a password.

The page count is exact, so `maxPages` applies.

Lines that repeat across pages, such as running headers and payment terms, stay on every page. The engine drops them when it reads three pages or more at once, so a file that lost words is read again two pages at a time. That took 0.7 s for 200 pages of short invoices and 6 s for 600, and grows with the square of the page count. A file so long that it would take minutes is read once, with the warning `repeated_text_dropped`, which says how many words may be missing; use LiteParse, or `pages`, for such a file.

## PDF and images with LiteParse

`@llamaindex/liteparse`, a regular dependency pinned to `2.26.0` exactly, is the converter `liteparse`; it carries a prebuilt binary for the platform. For PDF the order is `liteparse`, `pdf`. Images convert only through it; if it cannot load here (no binary for the platform, say) they fail with `unavailable`, with its load error. A scanned PDF and a photo of printed text convert after a plain install, with no option and no network. The Markdown goes through the same serializer as every converter, so a PDF has the same Markdown shape from either engine.

- **Anchors:** `{ page, bbox }` on every block, `bbox` being `[x0, y0, x1, y1]` in PDF points with a top-left origin, rounded to two decimals. An image is page 1. A page with no blocks gets `{ page }` for its warnings.
- **Blocks:** headings, paragraphs, lists, code, tables and rules, as LiteParse lays them out. Bold, italics and formulas are kept; superscripts and subscripts become `<sup>` and `<sub>`. An exponent set at more than about three quarters of the size of its text, as browsers print `<sup>`, is kept where LiteParse returns it as a part of its own; where LiteParse returns it joined to the digits before it, 10⁶ reads as `106`. A numbered list keeps the numbers on the page: where they skip, a new list starts. Markers such as `iv.` become plain numbers. Web and mail links become links when their text stands in a block; other annotations, such as comments, are left out. Running headers, footers and page numbers stay in the text of their page.
- **TIFF:** each page of the file is a page of the document. Thumbnails are skipped.
- **HEIC and HEIF:** a still picture (`image/heic`, brands `heic` and `heix`; `image/heif`, brand `mif1`), decoded by the optional peer `libheif-js@1.23.7`, a WebAssembly build of libheif, licensed LGPL-3.0, with no install script and no native binary. The picture's rotation and mirroring (`irot`, `imir`) are applied when it is decoded, before OCR. A file that holds several pictures converts its main one, with the warning `pictures_skipped`, whose message names each other picture by its number in the file and its size. HEIF sequences (brands `msf1`, `hevc`) fail with `unsupported_media`. Without the package, `estimate()` still works (one page needing OCR) and converting fails with `unavailable`, whose message and `details.reasons` give the install command `npm install libheif-js@1.23.7`.
- **Assets:** embedded images anchored to `{ page, bbox }` and, with `assets: true`, page screenshots `page-<n>.png` at 150 dpi, anchored to `{ page }`. Pages are not drawn without it, because that takes longer than reading their text. Like all assets, they are listed by name, media type, byte length and sha256; the bytes are not in the document, and figures do not appear in the Markdown.
- **OCR:** on by default, in English; Tesseract reads pages that need it, with the English data from the install. `ocr: { tessdataPath, language }` adds other languages. Nothing is downloaded. See [api.md](api.md#ocr). Pages that need OCR are drawn at 250 dpi to be read; pages too large for `maxMemoryMb` are drawn smaller. Uneven word gaps in a scan do not split a line into columns. Two columns are read one after the other, also where a gap between paragraphs runs across both. OCR does not mark superscripts and can misread one, such as 10⁶ as `10°`, and a line inside a paragraph can come out as a heading. Three lines or more whose words stand in the same columns become a table, ruled or not. A page that reads poorly or sideways is read again turned by 90, 180 and 270 degrees, for up to 8 pages of a file, and the best reading is kept, so a sideways scan or phone photo comes out upright; its `bbox` values are those of the upright page.
- **Metadata of a PDF:** as for the `pdf` converter, from the file's document information.
- **Metadata of a photo:** from the Exif, IPTC and XMP blocks of a JPEG, PNG or TIFF, the Exif block of a WebP, and the Exif and XMP of a HEIC or HEIF file (its IPTC Core is inside the XMP). `title`, `authors`, `created` (when it was taken) and `modified`; `properties.description`, `keywords`, `camera` and `copyright`. A date with no time zone takes the one the Exif block gives for it; with none there either, as from many cameras, it is given as UTC. `properties.hasLocation` is `true` when the file records where it was taken; the place itself is left out, because it can show where a person lives.
- **Warnings:** `no_text_found`, anchored to the page, when OCR ran and found no text on it, as on a photo without words or a scan it cannot read. `needs_ocr`, anchored to the page, for a page without text on which OCR did not run. `ocr_low_confidence`, anchored to the page, when OCR read the page with a mean confidence below 0.75: most of its text is likely wrong, as with a script `ocr.language` does not cover. `page_failed` for a page LiteParse could not read; the others are still converted. `text_missing`, anchored to the page, when LiteParse read words on it that are not in the Markdown, such as a label inside a chart; the message counts them, and `converter: "pdf"` may keep them. `pictures_skipped` for a HEIC or HEIF file with more than one picture. `active_content_ignored` as for `pdf`.
- **Errors:** a PDF that needs a password to open fails with `input_refused`, `reason: "encrypted"`; one that only restricts printing or copying is read. An SVG with a reference that leaves the file (an `href` or CSS `url()` naming a path or URL, `@import`, an entity declaration) fails with `input_refused`, `reason: "external_reference"`, before LiteParse sees it; fragment references (`#id`) and embedded PNG, JPEG, GIF or WebP data are kept. A language missing from `tessdataPath`, or any language other than `eng` without `tessdataPath`, fails with `unavailable`.

`estimate()` counts pages exactly and adds `pagesNeedingOcr`, the pages with no usable text layer.

## Word processing: DOC, DOCX, DOCM, ODT, RTF, EPUB

- **Anchors:** `{ section }`. A heading starts a section named by its path of headings, joined with `>`, such as `Results > North`.
- **Metadata:** `title`, `authors`, `language`, `created`, `modified` from the package's document properties, and `pageCount` when the package declares one. RTF and DOC have no package, so they get none.
- **Assets:** embedded images, with `name`, `mediaType`, `byteLength` and `sha256`.
- **Warnings:** `macros_ignored` for a file with macros. `external_reference_ignored` with a count of linked resources, such as images, that were not fetched; hyperlinks do not count. `needs_ocr` when the file holds only images, whose text is not read, or the parser finds no text to read and the content needs OCR. `hidden_text_kept` when a DOCX has text marked hidden, which is kept. `comments_ignored` with the number of comments in a DOCX or ODT, which are left out.
- **Superscripts and subscripts** in DOCX, ODT and PPTX become `<sup>` and `<sub>`, so 10⁶ does not read as 106. In RTF, DOC and EPUB they read as plain text.
- **Tracked changes:** inserted text is kept, and deleted text in a DOCX or RTF is left out.

## Presentations: PPT, PPTX, PPTM, ODP

- **Anchors:** `{ slide }`, 1-based, on every block of that slide. In a PPT, blocks from a slide's title to the slide's end also get `{ section }`, named by the title. A title that the file does not mark as one, as in a PPT that LibreOffice wrote, is a plain paragraph and names no section.
- **PPT slides and tables** are read from the file's own slide list and table shapes. When the list cannot be read, or the slides one by one do not give the same text as the whole file, there is no `{ slide }`: only `{ section }`, for blocks after a title. When a table's cells do not form a full grid, or do not match the text, they come out as one paragraph per cell.
- **Metadata:** as for word processing; `pageCount` is the slide count. A PPT has only `pageCount`.
- **Warnings:** `slide_failed`, anchored to the slide, when one slide cannot be converted; the others still are. If every slide fails, the call fails with `convert_failed`. `needs_ocr`, anchored to the slide, for a slide that holds only images. `hidden_text_kept`, anchored to the slide, for a PPTX slide the presentation skips; its text is kept. Also `macros_ignored` and `external_reference_ignored`.

## Spreadsheets

All spreadsheets anchor each sheet's table with `{ sheet, range }`. `range` is in A1 notation.

**XLSX, XLSM** (`xlsx` converter):

- Each sheet becomes a heading with its name and a GFM table. `range` is the sheet's used range, such as `B2:E4`.
- Cells read as their number format shows them: `$1,200.50`, `12.3%`, `02134`, `09:15:00`, `#DIV/0!`. Dates are always `2026-03-14`, with `15:30:00` after them when the format shows a time. A cell with a web or mail link becomes a link.
- Hidden sheets, rows and columns are converted like any other.
- **Metadata:** `title`, `authors`, `language`, `created` and `modified` from the workbook's document properties; `properties.sheets` lists the sheet names, and `properties.hiddenSheets` those that are hidden, when there are any.
- **Warnings:** `hidden_text_kept`, anchored to the sheet, when rows or columns in it are hidden. `formula_not_cached`, anchored to the sheet, with the number of formulas the file holds no result for; their cells are blank. `cell_formats_ignored` when the workbook is damaged or too large (about two million XML nodes in one sheet) to read with its formats: cells then hold stored values, such as `0.123` for `12.3%`, and error values are blank. `sheet_failed` for a sheet that cannot be read; the others still are. `macros_ignored`.

**XLS, XLSB, ODS** (`anydoc` converter): each sheet becomes a heading and a table. `range` is the sheet's used range, such as `B2:E4`, as for XLSX. The hidden sheets of an XLS are left out, with the warning `hidden_text_removed` naming them; `properties.sheets` and `properties.hiddenSheets` list its sheets as for XLSX.

**CSV, TSV** (`csv` converter):

- One table, one anchor. `sheet` is the file name without its extension, or `Sheet1` when there is no `name` option.
- The delimiter is a tab for TSV. For CSV it is the comma, semicolon, tab or bar that splits the first 200 rows most evenly, so `1,5;2` under `a;b` is two cells. Empty lines are left out of the table, but they count in `range` as they do in a spreadsheet.
- **Warnings:** `csv_parse_error` with the row number, such as an unclosed quote.

## HTML

- **Anchors:** `{ section }` as for word processing, plus `{ fragment }` for each element with an `id` that overlaps the block. A heading `<h2 id="results">` gets both.
- **Metadata:** `title` from `<title>` or the first `<h1>`; `authors` from `<meta name="author">`; `language` from `<html lang>`; `created` and `modified` from date meta tags.
- **Removed before conversion:** scripts, styles, templates, embedded content (`iframe`, `object`, `embed`, frames), hidden elements (`hidden`, `display: none`, `visibility: hidden`, zero font size or opacity), hidden inputs and comments. Only the element's own attributes and inline style count: text that a rule in a `<style>` element hides is kept, with the warning `hidden_text_kept`, because the same rules hide tabs and folded sections.
- **Tables:** a data table becomes a GFM table; blocks and lists in a cell go on one line. A layout table (`role="presentation"`, one that holds another table, or a single column of blocks) becomes the blocks in its cells. A caption goes above its table.
- **Warnings:** `script_removed`, `hidden_text_removed`, `hidden_text_kept`, `unsafe_url_removed`.

- **Assets:** each file the page holds as a `data:` URL, most often a picture. The Markdown names the asset as the image's address, such as `image1.png`, and holds none of its data. A file used twice is listed once.

Other links and image URLs stay in the Markdown, as the page wrote them, or in full with `hints: { url }`, the page's address. Nothing is fetched.

### The article of a web page

A page converts whole by default. Name the `article` converter for its main text alone, without menus, adverts and footers:

```js
const doc = await convert(html, {
  name: "page.html",
  converter: "article",
  hints: { url: "https://example.com/2026/story.html" },
});
```

- It keeps one story, documentation page or thread, under the page's title as a heading. Mozilla's Readability, the engine of Firefox's reader view, picks the part to keep. The names of a thread's authors may be left out with the controls around each post.
- **Metadata:** as above, with the author and date also read from the page's structured data, and the name of the site in `properties.site`.
- **Warnings:** `no_article` when the page has no clear article, such as a home page made of links; all of it is then converted.

## Markdown

The input is parsed and written back with the fixed serializer, so its style changes and its content does not. Raw HTML becomes the Markdown it shows: a table becomes a GFM table, `<b>`, `<a>` and `<img>` their Markdown. Comments, scripts, hidden elements and embedded content are removed as from an [HTML](#html) page. Inline tags that Markdown has no form for, such as `<sup>` and `<br>`, stay without their attributes. HTML inside code stays as it is.

- **Anchors:** `{ section }` as for word processing.
- **Metadata** from YAML frontmatter: `title`; `author` or `authors`; `language` or `lang`; `date` or `created`; `modified`. Every other key with a string, number, boolean or string-list value goes to `properties`.
- **Assets:** files embedded as `data:` URLs, as for [HTML](#html).
- **Warnings:** `frontmatter_invalid` when the frontmatter is not a YAML mapping; the block then stays in the text. `frontmatter_value_dropped` for a key whose value cannot be kept, such as a nested object. `script_removed`, `hidden_text_removed` and `unsafe_url_removed` as for HTML.

## Email: EML, MSG

- **Anchors:** `{ section: "body" }` on the body and `{ section: "attachments" }` on the list of attachments. An HTML body keeps its own section and fragment anchors.
- **Metadata:** `title` from the subject, `authors` from the sender, `created` from the date. `properties` holds `from`, `to`, `cc`, `subject`, `messageId` and `inReplyTo` when present.
- **Assets:** every attachment, with `byteLength` and `sha256`, and the files an HTML body embeds as `data:` URLs, as for [HTML](#html).
- **Children:** each attachment that is not inline is converted through the same pipeline and added to `children`. An email inside an email nests.
- **Warnings:** `attachment_not_converted` with the error code, for an attachment of an unsupported type or one that fails. `max_attachment_depth` for each attachment that sits deeper than `maxAttachmentDepth`. Both name the attachment in `asset`, as does each child. `attachment_unreadable` and `rtf_body_unreadable` for parts of an MSG file that cannot be decoded.

## Captions: WebVTT, SRT

- **Anchors:** `{ startS, endS }` in seconds, to the millisecond as the file gives them, one per cue. Each cue becomes a paragraph; line breaks inside a cue are kept. Character references such as `&#39;` are decoded, and a WebVTT voice puts the speaker in front of what they say.
- **Plain segments:** when you want the cues rather than a document, use [`parseCaptions`](media.md#read-captions).
- **Rolling captions:** automatic captions often show each line twice or more as it moves up the screen. When most cues repeat the end of the cue before, the repeated lines are left out, and so are cues with nothing new.
- **Metadata:** `title` from a WebVTT `Title` header; `properties.cueCount`.
- **JSON transcripts:** a podcast transcript in the [Podcasting 2.0 JSON format](https://github.com/Podcastindex-org/podcast-namespace/blob/main/docs/examples/transcripts/transcripts.md), `{ "segments": [{ "speaker", "startTime", "endTime", "body" }] }`, converts the same way, one paragraph and anchor for each entry; entries of one word each are joined into phrases. An entry without an end lasts until the next one starts, and one without text or a start is skipped with `caption_parse_error`. The format is told by its shape, so its type stays `application/json` and the `text` converter reads it.
- **Warnings:** `caption_parse_error` with the line number. Parsing goes on past a bad cue. Text with no cue at all under a caption file's name fails with `convert_failed` and `reason: "not_captions"`.

## Plain text, source code, JSON, XML, YAML

- Prose becomes one paragraph for each block between blank lines, with its line breaks kept. Its characters stay text: a `#` or `*` is escaped, not read as Markdown. Web addresses become links.
- JSON, XML, YAML, logs and source code, told apart by extension, become one fenced code block with the language's name. So does text laid out by hand, with most of its lines indented or in columns.
- **Anchors:** none. The file has no places to name; cite the file, or offsets into `markdown`.
- **Warnings:** none.

To read a `.txt` file as Markdown, pass `hints: { mediaType: "text/markdown" }`.

## iCalendar

- Each event, task or journal entry becomes a section named by its summary, with a list of its time, place, organizer, attendees and repeat rule, then its description. Times stay in the time zone the file gives; repeats are not expanded. Alarms are left out.
- **Anchors:** `{ section }`.
- **Metadata:** `title` from the calendar's name, or from the summary of its only entry; `properties.entryCount` and `properties.method`, such as `REQUEST` or `CANCEL`.
- **Warnings:** none.

## Archives: ZIP, TAR, GZIP, mbox

- The Markdown is a list of the files. Each file is converted through the same pipeline and added to `children`, as an email's attachments are; the messages of an mbox are named `message 1.eml` and so on. Files that macOS and Windows add, such as `.DS_Store`, are skipped, and so are links in a TAR.
- **Anchors:** `{ section: "files" }` on the list.
- **Metadata:** `properties.fileCount`.
- **Assets:** every file, with `byteLength` and `sha256`.
- **Warnings:** `attachment_not_converted` with the error code, for a file of an unsupported type or one that fails. `max_attachment_depth` for each file nested deeper than `maxAttachmentDepth`. Both name the file in `asset`, as does each child.

One `timeoutMs` covers the whole archive. For a large one, raise it, or unpack the archive and convert the files one by one.

## Audio and video

No built-in converter reads audio or video, so the command and the MCP server do not take them. From code, pass one of these in `converters`:

- **`transcription`, local:** made by [`transcriptionConverter`](media.md#transcribe) from `@clockgrove/groveconvert/media`, with a speech model you add. It reads every type below.
- **`video`, hosted:** made by [`videoConverter`](hosted.md#describe-a-video) from `@clockgrove/groveconvert/media`. A model watches the video and gives its scenes, on-screen text and speech.
- **`azure-content-understanding`, hosted:** reads WAV, MP3 and MP4. See [hosted.md](hosted.md#audio-and-video).

| Kind  | Types detected                                                                       |
| ----- | ------------------------------------------------------------------------------------ |
| Audio | WAV, MP3, M4A, AAC, AIFF, AMR, FLAC, OGG and Opus, CAF, WMA                          |
| Video | MP4, MOV, WebM, MKV, AVI, WMV, FLV, MPEG, MPEG transport streams (TS, MTS), OGV, 3GP |

What the `transcription` converter returns:

- One paragraph for each segment of speech, as plain text, with the speaker in front when the transcriber names one.
- **Anchors:** `{ startS, endS }`, in seconds from the start of the file.
- **Metadata:** `language`.
- **Assets:** none, or with `frames` set and `assets: true`, a video's frames, each with its time range.
- **Warnings:** `no_audio` when the file has no sound; `speech_may_be_missing` when Whisper ran on a [processor where it can leave out speech](media.md#speech-models); `language_unsupported` when the model does not know the language asked for, or probably not the one it heard.

Without a converter for the type, a recording fails with `converter_missing`; with only hosted or paid ones that you did not name, with `hosted_not_named`. A caption file for the same recording converts with no model: see [Captions](#captions-webvtt-srt).

## Other types

AVIF converts only through the hosted `mistral-ocr` converter. Any other type fails with `unsupported_media`, which names the type found, such as a HEIF sequence.

## Hosted converters

[hosted.md](hosted.md) says what each hosted service accepts and returns, and helps you choose one by the job.
