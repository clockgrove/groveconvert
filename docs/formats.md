# Formats

What each built-in converter reads, and the anchors, metadata and warnings it writes. [api.md](api.md#detection) covers how the type is detected.

Every converter writes `metadata.mediaType` and `producer`. Anchor ids are `a1`, `a2`, … in order of first use, and identical anchors share one id. A block before the first anchor point, such as text before the first heading, has no segment.

| Format                     | Media types                                                                                                                                                            | Converter  | Library                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------- |
| PDF                        | `application/pdf`                                                                                                                                                      | `pdf`      | `@firecrawl/pdf-inspector-wasm`                                      |
| DOCX, DOCM, ODT, RTF, EPUB | `…wordprocessingml.document`, `application/vnd.ms-word.document.macroEnabled.12`, `application/vnd.oasis.opendocument.text`, `application/rtf`, `application/epub+zip` | `anydoc`   | `@firecrawl/anydoc-wasm`                                             |
| PPTX, PPTM, ODP            | `…presentationml.presentation`, `application/vnd.ms-powerpoint.presentation.macroEnabled.12`, `application/vnd.oasis.opendocument.presentation`                        | `anydoc`   | `@firecrawl/anydoc-wasm`                                             |
| XLSB, ODS                  | `application/vnd.ms-excel.sheet.binary.macroEnabled.12`, `application/vnd.oasis.opendocument.spreadsheet`                                                              | `anydoc`   | `@firecrawl/anydoc-wasm`                                             |
| XLSX, XLSM                 | `…spreadsheetml.sheet`, `application/vnd.ms-excel.sheet.macroEnabled.12`                                                                                               | `xlsx`     | `read-excel-file`                                                    |
| CSV, TSV                   | `text/csv`, `text/tab-separated-values`                                                                                                                                | `csv`      | `papaparse`                                                          |
| HTML                       | `text/html`                                                                                                                                                            | `html`     | `hast-util-from-html`, `hast-util-to-mdast`                          |
| Markdown                   | `text/markdown`                                                                                                                                                        | `markdown` | `mdast-util-from-markdown` with GFM, math, YAML frontmatter          |
| EML, MSG                   | `message/rfc822`, `application/vnd.ms-outlook`                                                                                                                         | `email`    | `postal-mime`; `@kenjiuno/msgreader` and `rtf-stream-parser` for MSG |
| WebVTT, SRT                | `text/vtt`, `application/x-subrip`                                                                                                                                     | `captions` | `media-captions`                                                     |

`…` stands for `application/vnd.openxmlformats-officedocument.`.

## PDF

- **Anchors:** `{ page }`, 1-based, one per page with text. No `bbox`.
- **Metadata:** `title`, `authors`, `created`, `modified`, `pageCount`; `properties.subject`, `keywords`, `creator`, `producer` when present.
- **Warnings:** `needs_ocr`, one per page with no text layer, anchored to that page. `active_content_ignored` when the file carries JavaScript, actions, launch commands or embedded files. None of them runs.
- **Errors:** an encrypted PDF fails with `input_refused`, `reason: "encrypted"`.

The page count is exact, so `maxPages` applies.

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
