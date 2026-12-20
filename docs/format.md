# The canonical document format

A canonical document is one JSON object. It carries a converted file's text as Markdown, the file's metadata, and the anchors that map ranges of the Markdown back to places in the source.

The format has two definitions in the package, and they agree:

- TypeScript types in `src/document.ts`, for code that builds or reads documents.
- A JSON Schema (draft 2020-12) in `src/schema.ts`, exported as `canonicalDocumentSchema`, for run-time validation.

## Exports

| Export                    | Kind  | What it is                                                              |
| ------------------------- | ----- | ----------------------------------------------------------------------- |
| `canonicalDocumentSchema` | value | The JSON Schema object. Pass it to any draft 2020-12 validator.         |
| `CanonicalDocumentSchema` | type  | `typeof canonicalDocumentSchema`, with every literal kept (`as const`). |
| `CanonicalDocument`       | type  | The whole document.                                                     |
| `DocumentMetadata`        | type  | `metadata`.                                                             |
| `Anchor`                  | type  | Union of the six anchor kinds below.                                    |
| `PageAnchor`              | type  | Location on a page, with an optional box.                               |
| `SectionAnchor`           | type  | Location in a named section.                                            |
| `TimeAnchor`              | type  | Time range in seconds.                                                  |
| `SheetAnchor`             | type  | Cell range in a spreadsheet.                                            |
| `SlideAnchor`             | type  | Location on a slide.                                                    |
| `FragmentAnchor`          | type  | Location by fragment identifier.                                        |
| `BoundingBox`             | type  | `[x0, y0, x1, y1]`.                                                     |
| `Segment`                 | type  | One entry of `segments`.                                                |
| `Asset`                   | type  | One entry of `assets`.                                                  |
| `Warning`                 | type  | One entry of `warnings`.                                                |
| `Producer`                | type  | `producer`.                                                             |

## Top level

All seven fields are required. Arrays may be empty. No other key is allowed.

| Field      | Type             | Rule                                          |
| ---------- | ---------------- | --------------------------------------------- |
| `markdown` | string           | CommonMark with GFM extensions. May be empty. |
| `metadata` | object           | See [metadata](#metadata).                    |
| `anchors`  | array of anchor  | See [anchors](#anchors).                      |
| `segments` | array of segment | See [segments](#segments).                    |
| `assets`   | array of asset   | See [assets](#assets).                        |
| `warnings` | array of warning | See [warnings](#warnings).                    |
| `producer` | object           | See [producer](#producer).                    |

Every object in the format is closed: a key not listed in this document fails validation.

## metadata

Describes the source file.

| Field       | Required | Type            | Rule                                                           |
| ----------- | -------- | --------------- | -------------------------------------------------------------- |
| `mediaType` | yes      | string          | Non-empty. The source's media type, such as `application/pdf`. |
| `title`     | no       | string          |                                                                |
| `authors`   | no       | array of string |                                                                |
| `language`  | no       | string          | A BCP 47 tag, such as `en` or `en-GB`.                         |
| `created`   | no       | string          | RFC 3339 date-time, such as `2026-10-01T09:30:00Z`.            |
| `modified`  | no       | string          | RFC 3339 date-time.                                            |
| `pageCount` | no       | integer         | At least 1.                                                    |

## anchors

An anchor names one place in the source. Segments and warnings point at anchors by `id`.

Every anchor has `id`, a non-empty string, plus the keys of exactly one kind:

| Kind     | Keys             | Rule                                                                         | Typical source      |
| -------- | ---------------- | ---------------------------------------------------------------------------- | ------------------- |
| page     | `page`, `bbox?`  | `page` is an integer, at least 1. `bbox` is four numbers `[x0, y0, x1, y1]`. | PDF, scanned image  |
| section  | `section`        | Non-empty string naming the section.                                         | Word file, web page |
| time     | `startS`, `endS` | Seconds, each at least 0.                                                    | Audio, video        |
| sheet    | `sheet`, `range` | Non-empty strings. `range` is in A1 notation, such as `A1:C10`.              | Spreadsheet         |
| slide    | `slide`          | Integer, at least 1.                                                         | Presentation        |
| fragment | `fragment`       | Non-empty fragment identifier, such as `chapter-1`.                          | HTML, EPUB          |

```json
[
  { "id": "a1", "page": 2, "bbox": [10, 20.5, 300, 400] },
  { "id": "a2", "section": "Introduction" },
  { "id": "a3", "startS": 0, "endS": 12.5 },
  { "id": "a4", "sheet": "Budget", "range": "A1:C10" },
  { "id": "a5", "slide": 3 },
  { "id": "a6", "fragment": "chapter-1" }
]
```

An anchor that mixes two kinds, such as `{ "id": "a1", "page": 1, "slide": 2 }`, fails validation. The TypeScript types reject it at compile time too.

## segments

A segment ties a range of `markdown` to the anchors it came from.

| Field     | Required | Type            | Rule                                                    |
| --------- | -------- | --------------- | ------------------------------------------------------- |
| `start`   | yes      | integer         | At least 0. Offset of the first character, inclusive.   |
| `end`     | yes      | integer         | At least 0. Offset after the last character, exclusive. |
| `anchors` | yes      | array of string | Ids of anchors in `anchors`. Each id is non-empty.      |

Offsets count UTF-16 code units, the unit of JavaScript's `String.length` and `String.slice`. So `markdown.slice(start, end)` returns the segment's text. In other languages, convert offsets before slicing: a character outside the Basic Multilingual Plane, such as most emoji, counts as two units.

A segment may name several anchors, for example a paragraph that runs across a page break.

## assets

Binary resources taken from the source, such as embedded images.

| Field        | Required | Type    | Rule                                         |
| ------------ | -------- | ------- | -------------------------------------------- |
| `id`         | yes      | string  | Non-empty.                                   |
| `name`       | yes      | string  | Non-empty. A file name, such as `chart.png`. |
| `mediaType`  | yes      | string  | Non-empty.                                   |
| `byteLength` | no       | integer | At least 0.                                  |
| `sha256`     | no       | string  | 64 lowercase hex characters.                 |

The format lists assets. It does not carry their bytes.

## warnings

Non-fatal problems the converter met. A document with warnings is still a valid document.

| Field     | Required | Type   | Rule                                                             |
| --------- | -------- | ------ | ---------------------------------------------------------------- |
| `code`    | yes      | string | Non-empty. A short machine-readable code, such as `ocr-skipped`. |
| `message` | yes      | string | Text for a person.                                               |
| `anchor`  | no       | string | Non-empty id of the anchor the problem concerns.                 |

The format fixes no list of codes. Each converter chooses its own.

## producer

The tool that made the document.

| Field       | Required | Type   | Rule                                           |
| ----------- | -------- | ------ | ---------------------------------------------- |
| `name`      | yes      | string | Non-empty. The tool's name.                    |
| `version`   | yes      | string | Non-empty. The tool's version.                 |
| `converter` | yes      | string | Non-empty. Which of the tool's converters ran. |

## What the schema does not check

JSON Schema checks each value on its own. These rules span several values, so the schema cannot check them. Check them in code; [recipes.md](recipes.md#check-what-the-schema-cannot) has a function.

- Every id in `segments[].anchors` and `warnings[].anchor` names an anchor in `anchors`.
- Every segment has `start <= end <= markdown.length`.
- Every time anchor has `endS >= startS`.

The schema also does not parse `markdown` as CommonMark or check `language` against BCP 47.

## Validating with the schema

The schema declares `"$schema": "https://json-schema.org/draft/2020-12/schema"`. It uses `prefixItems`, so the validator must support draft 2020-12.

`metadata.created` and `metadata.modified` use `"format": "date-time"`. Draft 2020-12 treats `format` as a note unless the validator asserts it. With Ajv, add `ajv-formats`. Without it, Ajv in strict mode refuses to compile the schema (`unknown format "date-time"`).

The schema has no `$id`. Give it one if you register it with other schemas.

## Full example

A two-page PDF with a heading, a paragraph, a table and one chart image. It passes the schema and the cross-reference checks.

```json
{
  "markdown": "# Quarterly report\n\nRevenue grew by **12%** in Q3.\n\n| Quarter | Revenue |\n| --- | --- |\n| Q2 | 1.0M |\n| Q3 | 1.12M |\n",
  "metadata": {
    "mediaType": "application/pdf",
    "title": "Quarterly report",
    "authors": ["Ada Lovelace"],
    "language": "en",
    "created": "2026-10-01T09:30:00Z",
    "pageCount": 2
  },
  "anchors": [
    { "id": "p1", "page": 1, "bbox": [72, 72, 540, 110] },
    { "id": "p2", "page": 2, "bbox": [72, 90, 540, 120] },
    { "id": "p2-table", "page": 2, "bbox": [72, 140, 540, 260] }
  ],
  "segments": [
    { "start": 0, "end": 18, "anchors": ["p1"] },
    { "start": 20, "end": 50, "anchors": ["p2"] },
    { "start": 52, "end": 116, "anchors": ["p2-table"] }
  ],
  "assets": [
    {
      "id": "img1",
      "name": "revenue-chart.png",
      "mediaType": "image/png",
      "byteLength": 18432,
      "sha256": "4e3f0b491cce27fb8911f14acd49f917cb11c6a61e53707a7d8efcc0123ddfd2"
    }
  ],
  "warnings": [
    {
      "code": "ocr-skipped",
      "message": "Text inside the chart image was not extracted.",
      "anchor": "p2"
    }
  ],
  "producer": { "name": "my-converter", "version": "1.0.0", "converter": "pdf-text" }
}
```

The three segments slice to:

| Segment     | `markdown.slice(start, end)`     | Source        |
| ----------- | -------------------------------- | ------------- |
| `[0, 18)`   | `# Quarterly report`             | page 1        |
| `[20, 50)`  | `Revenue grew by **12%** in Q3.` | page 2        |
| `[52, 116)` | the four table lines             | page 2, table |
