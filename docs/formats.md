# Formats

What each built-in converter reads, and the anchors, metadata and warnings it writes. [api.md](api.md#detection) covers how the type is detected.

Every converter writes `metadata.mediaType` and `producer`. Anchor ids are `a1`, `a2`, … in order of first use, and identical anchors share one id. A block before the first anchor point, such as text before the first heading, has no segment.

| Format                               | Media types                                                                                                                                                            | Converter                     | Library                                                                |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------- |
| PDF                                  | `application/pdf`                                                                                                                                                      | `pdf`                         | `@firecrawl/pdf-inspector-wasm`                                        |
| PDF, with a LiteParse peer           | `application/pdf`                                                                                                                                                      | `liteparse`, `liteparse-wasm` | `@llamaindex/liteparse`, `@llamaindex/liteparse-wasm` (optional peers) |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG | `image/png`, `image/jpeg`, `image/tiff`, `image/webp`, `image/bmp`, `image/gif`, `image/svg+xml`                                                                       | `liteparse`, `liteparse-wasm` | `@llamaindex/liteparse`, `@llamaindex/liteparse-wasm` (optional peers) |
| DOCX, DOCM, ODT, RTF, EPUB           | `…wordprocessingml.document`, `application/vnd.ms-word.document.macroEnabled.12`, `application/vnd.oasis.opendocument.text`, `application/rtf`, `application/epub+zip` | `anydoc`                      | `@firecrawl/anydoc-wasm`                                               |
| PPTX, PPTM, ODP                      | `…presentationml.presentation`, `application/vnd.ms-powerpoint.presentation.macroEnabled.12`, `application/vnd.oasis.opendocument.presentation`                        | `anydoc`                      | `@firecrawl/anydoc-wasm`                                               |
| XLSB, ODS                            | `application/vnd.ms-excel.sheet.binary.macroEnabled.12`, `application/vnd.oasis.opendocument.spreadsheet`                                                              | `anydoc`                      | `@firecrawl/anydoc-wasm`                                               |
| XLSX, XLSM                           | `…spreadsheetml.sheet`, `application/vnd.ms-excel.sheet.macroEnabled.12`                                                                                               | `xlsx`                        | `read-excel-file`                                                      |
| CSV, TSV                             | `text/csv`, `text/tab-separated-values`                                                                                                                                | `csv`                         | `papaparse`                                                            |
| HTML                                 | `text/html`                                                                                                                                                            | `html`                        | `hast-util-from-html`, `hast-util-to-mdast`                            |
| Markdown                             | `text/markdown`                                                                                                                                                        | `markdown`                    | `mdast-util-from-markdown` with GFM, math, YAML frontmatter            |
| EML, MSG                             | `message/rfc822`, `application/vnd.ms-outlook`                                                                                                                         | `email`                       | `postal-mime`; `@kenjiuno/msgreader` and `rtf-stream-parser` for MSG   |
| WebVTT, SRT                          | `text/vtt`, `application/x-subrip`                                                                                                                                     | `captions`                    | `media-captions`                                                       |
| PDF, PNG, JPEG, WebP, AVIF, hosted   | `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/avif`                                                                                               | `mistral-ocr` (named)         | `@mistralai/mistralai` (optional peer)                                 |
| PDF, PNG, JPEG, WebP, GIF, hosted    | `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/gif`                                                                                                | `vision` (named)              | `ai`, `@ai-sdk/openai-compatible` (optional peers)                     |

`…` stands for `application/vnd.openxmlformats-officedocument.`.

## PDF

This is the `pdf` converter, the text-layer engine. With a LiteParse peer installed, PDFs go to LiteParse unless you name `pdf`; see [PDF and images with LiteParse](#pdf-and-images-with-liteparse).

- **Anchors:** `{ page }`, 1-based, one per page with text. No `bbox`.
- **Metadata:** `title`, `authors`, `created`, `modified`, `pageCount`; `properties.subject`, `keywords`, `creator`, `producer` when present.
- **Warnings:** `needs_ocr`, one per page with no text layer, anchored to that page. `active_content_ignored` when the file carries JavaScript, actions, launch commands or embedded files. None of them runs.
- **Errors:** an encrypted PDF fails with `input_refused`, `reason: "encrypted"`.

The page count is exact, so `maxPages` applies.

## PDF and images with LiteParse

Two optional peers, pinned to `2.26.0` exactly, add the converters `liteparse` (native, `npm install --save-exact @llamaindex/liteparse@2.26.0`) and `liteparse-wasm` (WebAssembly, `npm install --save-exact @llamaindex/liteparse-wasm@2.26.0`). For PDF the order is `liteparse`, `liteparse-wasm`, `pdf`. Images convert only through these peers; without one they fail with `unavailable`, naming the peers and their install commands. The Markdown goes through the same serializer as every converter, so a PDF has the same Markdown shape with or without LiteParse.

- **Anchors:** `{ page, bbox }` on every block, `bbox` being `[x0, y0, x1, y1]` in PDF points with a top-left origin, rounded to two decimals. An image is page 1. A page with no blocks gets `{ page }` for its warnings.
- **Blocks:** headings, paragraphs, lists, code, tables and rules, as LiteParse lays them out.
- **Assets** (native only): page screenshots `page-<n>.png` anchored to `{ page }`, and embedded images anchored to `{ page, bbox }`. Like all assets, they are listed by name, media type, byte length and sha256; the bytes are not in the document, and figures do not appear in the Markdown.
- **OCR** (native only): with `ocr.tessdataPath` or `ocr.allowDownloads: ["tessdata"]`, Tesseract reads pages that need it. Without either, OCR is off and nothing is loaded or downloaded. See [api.md](api.md#ocr).
- **Metadata:** `pageCount`; `properties.creator` and `producer` when present.
- **Warnings:** `needs_ocr`, anchored to the page, for a page still without text (always, on the wasm peer, for an image). `page_failed` for a page LiteParse could not read; the others are still converted. `active_content_ignored` as for `pdf`.
- **Errors:** an encrypted PDF fails with `input_refused`, `reason: "encrypted"`. An SVG with a reference that leaves the file (an `href` or CSS `url()` naming a path or URL, `@import`, an entity declaration) fails with `input_refused`, `reason: "external_reference"`, before LiteParse sees it; fragment references (`#id`) and embedded PNG, JPEG, GIF or WebP data are kept. Missing OCR data in `tessdataPath` fails with `unavailable`.

`estimate()` counts pages exactly and adds `pagesNeedingOcr`, the pages with no usable text layer.

## Word processing: DOCX, DOCM, ODT, RTF, EPUB

- **Anchors:** `{ section }`. A heading starts a section named by its path of headings, joined with `>`, such as `Results > North`.
- **Metadata:** `title`, `authors`, `language`, `created`, `modified` from the package's document properties, and `pageCount` when the package declares one. RTF has no package, so it gets none.
- **Assets:** embedded images, with `name`, `mediaType`, `byteLength` and `sha256`.
- **Warnings:** `macros_ignored` for a file with macros. `external_reference_ignored` with a count of linked resources that were not fetched. `needs_ocr` when the parser finds no text to read and the content needs OCR.

## Presentations: PPTX, PPTM, ODP

- **Anchors:** `{ slide }`, 1-based, on every block of that slide.
- **Metadata:** as for word processing; `pageCount` is the slide count.
- **Warnings:** `slide_failed`, anchored to the slide, when one slide cannot be converted; the others still are. If every slide fails, the call fails with `convert_failed`. Also `macros_ignored` and `external_reference_ignored`.

## Spreadsheets

All spreadsheets anchor each sheet's table with `{ sheet, range }`. `range` is in A1 notation.

**XLSX, XLSM** (`xlsx` converter):

- Each sheet becomes a heading with its name and a GFM table. `range` is the sheet's used range, such as `B2:E4`.
- **Metadata:** `title`; `properties.sheets` lists the sheet names.
- **Warnings:** `sheet_failed` for a sheet that cannot be read; the others still are. `macros_ignored`.

**XLSB, ODS** (`anydoc` converter): each sheet becomes a heading and a table. `range` is the sheet's used range, such as `B2:E4`, as for XLSX.

**CSV, TSV** (`csv` converter):

- One table, one anchor. `sheet` is the file name without its extension, or `Sheet1` when there is no `name` option.
- The delimiter is detected for CSV and is a tab for TSV. Empty lines are skipped.
- **Warnings:** `csv_parse_error` with the row number, such as an unclosed quote.

## HTML

- **Anchors:** `{ section }` as for word processing, plus `{ fragment }` for each element with an `id` that overlaps the block. A heading `<h2 id="results">` gets both.
- **Metadata:** `title` from `<title>` or the first `<h1>`; `authors` from `<meta name="author">`; `language` from `<html lang>`; `created` and `modified` from date meta tags.
- **Removed before conversion:** scripts, styles, templates, embedded content (`iframe`, `object`, `embed`, frames), hidden elements (`hidden`, `display: none`, `visibility: hidden`, zero font size or opacity), hidden inputs, comments, and `javascript:` and `vbscript:` URLs.
- **Warnings:** `script_removed`, `hidden_text_removed`, `unsafe_url_removed`.

Links and image URLs stay in the Markdown. Nothing is fetched.

## Markdown

The input is parsed and written back with the fixed serializer, so its style changes and its content does not.

- **Anchors:** `{ section }` as for word processing.
- **Metadata** from YAML frontmatter: `title`; `author` or `authors`; `language` or `lang`; `date` or `created`; `modified`. Every other key with a string, number, boolean or string-list value goes to `properties`.
- **Warnings:** `frontmatter_invalid` when the frontmatter is not a YAML mapping. `frontmatter_value_dropped` for a key whose value cannot be kept, such as a nested object.

## Email: EML, MSG

- **Anchors:** `{ section: "body" }` on the body and `{ section: "attachments" }` on the list of attachments. An HTML body keeps its own section and fragment anchors.
- **Metadata:** `title` from the subject, `authors` from the sender, `created` from the date. `properties` holds `from`, `to`, `cc`, `subject`, `messageId` and `inReplyTo` when present.
- **Assets:** every attachment, with `byteLength` and `sha256`.
- **Children:** each attachment that is not inline is converted through the same pipeline and added to `children`. An email inside an email nests.
- **Warnings:** `attachment_not_converted` with the error code, for an attachment of an unsupported type or one that fails. `max_attachment_depth` when attachments sit deeper than `maxAttachmentDepth`. `attachment_unreadable` and `rtf_body_unreadable` for parts of an MSG file that cannot be decoded.

## Captions: WebVTT, SRT

- **Anchors:** `{ startS, endS }` in seconds, one per cue. Each cue becomes a paragraph; line breaks inside a cue are kept.
- **Metadata:** `title` from a WebVTT `Title` header; `properties.cueCount`.
- **Warnings:** `caption_parse_error` with the line number. Parsing goes on past a bad cue.

## Hosted: Mistral OCR and vision models

These converters send the file to a service, so they run only when you construct them, pass them in `converters` and name them in `converter`; see [api.md](api.md#hosted-converters). `producer.leavesMachine` is true.

- **Anchors:** `{ page }`, 1-based, one per page. The Mistral OCR converter adds `{ page, bbox }` to each image it finds, `bbox` being `[x0, y0, x1, y1]` in PDF points, top-left origin.
- **Assets:** Mistral OCR returns the images of each page (`page-<n>-<id>`). The vision converter has none.
- **Metadata:** `pageCount`. The vision converter adds `properties.costUsd`, the US dollars its replies cost, when the route reports a cost for every reply.
- **Warnings:** `image_missing` and `asset_over_limit` (Mistral OCR, for an image that came without bytes or passes `maxBytes`). `pages_unmarked` (vision, `pdf` mode, when the reply has no `<!-- page N -->` lines; all of it is placed on page 1). `page_marker_out_of_range` (vision, `pdf` mode, for a marker below 1 or past the counted pages; its text stays on the page before). `page_not_rendered` (vision, for a page LiteParse could not render; it is not sent).
- **Output varies:** the converters are not deterministic, so results are cached; see [api.md](api.md#caching).
