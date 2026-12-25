# The canonical document format

A canonical document is one JSON object: a converted file's text as Markdown, the file's metadata, and the anchors that map ranges of the Markdown back to places in the source. `convert` returns one. Other tools can write one too, and anything that reads it can validate it.

The package defines the format twice, and the two agree:

- TypeScript types, for code that builds or reads documents.
- A JSON Schema (draft 2020-12), exported as `canonicalDocumentSchema`, for run-time validation.

## Example

`convert` turns this `guide.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <title>Field guide</title>
  <meta name="author" content="Ada Lovelace">
</head>
<body>
  <h1 id="owls">Owls</h1>
  <p>Owls hunt at night.</p>
  <h2 id="barn-owl">Barn owl</h2>
  <p>The barn owl has a heart-shaped face.</p>
  <script>track();</script>
</body>
</html>
```

into this document, saved as `guide.json`:

```json
{
  "markdown": "# Owls\n\nOwls hunt at night.\n\n## Barn owl\n\nThe barn owl has a heart-shaped face.\n",
  "metadata": {
    "mediaType": "text/html",
    "title": "Field guide",
    "authors": ["Ada Lovelace"],
    "language": "en"
  },
  "anchors": [
    { "id": "a1", "section": "Owls" },
    { "id": "a2", "section": "Owls > Barn owl" },
    { "id": "a3", "fragment": "owls" },
    { "id": "a4", "fragment": "barn-owl" }
  ],
  "segments": [
    { "start": 0, "end": 6, "anchors": ["a1", "a3"] },
    { "start": 8, "end": 27, "anchors": ["a1"] },
    { "start": 29, "end": 40, "anchors": ["a2", "a4"] },
    { "start": 42, "end": 79, "anchors": ["a2"] }
  ],
  "assets": [],
  "warnings": [
    { "code": "script_removed", "message": "Scripts, styles and embedded content were removed." }
  ],
  "producer": {
    "name": "@clockgrove/groveconvert",
    "version": "1.10.1",
    "converter": "html@6",
    "leavesMachine": false
  }
}
```

The segments slice to:

| Segment    | `markdown.slice(start, end)`            | Source                                 |
| ---------- | --------------------------------------- | -------------------------------------- |
| `[0, 6)`   | `# Owls`                                | section `Owls`, `#owls`                |
| `[8, 27)`  | `Owls hunt at night.`                   | section `Owls`                         |
| `[29, 40)` | `## Barn owl`                           | section `Owls > Barn owl`, `#barn-owl` |
| `[42, 79)` | `The barn owl has a heart-shaped face.` | section `Owls > Barn owl`              |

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

| Field      | Required | Type                        | Rule                                                                                                                          |
| ---------- | -------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `markdown` | yes      | string                      | CommonMark with GFM extensions. May be empty.                                                                                 |
| `metadata` | yes      | object                      | See [metadata](#metadata).                                                                                                    |
| `anchors`  | yes      | array of anchor             | See [anchors](#anchors).                                                                                                      |
| `segments` | yes      | array of segment            | See [segments](#segments).                                                                                                    |
| `assets`   | yes      | array of asset              | See [assets](#assets).                                                                                                        |
| `warnings` | yes      | array of warning            | See [warnings](#warnings).                                                                                                    |
| `producer` | yes      | object                      | See [producer](#producer).                                                                                                    |
| `asset`    | no       | string                      | Non-empty id of the asset in the parent document's `assets` this document was converted from. Absent on a top-level document. |
| `children` | no       | array of canonical document | Documents embedded in the source, such as email attachments. Each is a full document with its own anchors.                    |

Arrays may be empty. Every object in the format is closed: a key not listed here fails validation, except inside `metadata.properties`.

## metadata

Describes the source file.

| Field        | Required | Type            | Rule                                                                                                                          |
| ------------ | -------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `mediaType`  | yes      | string          | Non-empty. The source's media type, such as `application/pdf`.                                                                |
| `title`      | no       | string          |                                                                                                                               |
| `authors`    | no       | array of string |                                                                                                                               |
| `language`   | no       | string          | A BCP 47 tag, such as `en` or `en-GB`.                                                                                        |
| `created`    | no       | string          | RFC 3339 date-time, such as `2026-10-01T09:30:00Z`.                                                                           |
| `modified`   | no       | string          | RFC 3339 date-time.                                                                                                           |
| `pageCount`  | no       | integer         | At least 1.                                                                                                                   |
| `properties` | no       | object          | Source-specific keys, such as frontmatter keys or email headers. Each value is a string, number, boolean or array of strings. |

## anchors

An anchor names one place in the source. Segments and warnings point at anchors by `id`.

Every anchor has `id`, a non-empty string, plus the keys of exactly one kind:

| Kind     | Keys             | Rule                                                                         | Example sources                                         |
| -------- | ---------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
| page     | `page`, `bbox?`  | `page` is an integer, at least 1. `bbox` is four numbers `[x0, y0, x1, y1]`. | PDF, images (LiteParse), hosted layouts including Azure |
| section  | `section`        | Non-empty string naming the section.                                         | Word processing, HTML, Markdown, email                  |
| time     | `startS`, `endS` | Seconds, each at least 0.                                                    | WebVTT, SRT, Azure Content Understanding                |
| sheet    | `sheet`, `range` | Non-empty strings. `range` is in A1 notation, such as `A1:C10`.              | Spreadsheets, CSV, TSV                                  |
| slide    | `slide`          | Integer, at least 1.                                                         | Presentations                                           |
| fragment | `fragment`       | Non-empty fragment identifier, such as `chapter-1`.                          | HTML                                                    |

An anchor that mixes two kinds, such as `{ "id": "a1", "page": 1, "slide": 2 }`, fails validation. The TypeScript types reject it at compile time too.

Google Document AI and Amazon Textract anchor text blocks and tables to the 1-based starting page. Coordinates start at the top left. For example, `{ "id": "a1", "page": 1, "bbox": [0, 0, 1, 0.25] }` covers the top quarter of a page in normalized coordinates. Textract uses normalized coordinates. Google prefers normalized vertices and falls back to absolute vertex coordinates when supplied instead. A nested Google block can inherit its parent’s box on the same page. Without geometry, the anchor has only its id and page.

## segments

A segment ties a range of `markdown` to the anchors it came from.

| Field     | Required | Type            | Rule                                                                         |
| --------- | -------- | --------------- | ---------------------------------------------------------------------------- |
| `start`   | yes      | integer         | At least 0. Offset of the first character, inclusive.                        |
| `end`     | yes      | integer         | At least 0. Offset after the last character, exclusive.                      |
| `anchors` | yes      | array of string | Ids of anchors in `anchors`. Each id is non-empty.                           |
| `source`  | no       | string          | `generated` when a model wrote this text about the source. Absent otherwise. |

Offsets count UTF-16 code units, the unit of JavaScript's `String.length` and `String.slice`. So `markdown.slice(start, end)` returns the segment's text. In other languages, convert offsets before slicing: a character outside the Basic Multilingual Plane, such as most emoji, counts as two units.

`source: "generated"` marks the scene descriptions of the video converter, and the summaries and fields of Azure Content Understanding. The range it names is what the text is about, not where it was said or printed. The lines a vision model writes about the figures on a page are not marked: they are in italics.

A segment may name several anchors, as the headings in the example do. Text that no anchor covers, such as text before the first heading, is in no segment.

## assets

Binary resources found in the source, such as embedded images or email attachments.

| Field        | Required | Type    | Rule                                                                                          |
| ------------ | -------- | ------- | --------------------------------------------------------------------------------------------- |
| `id`         | yes      | string  | Non-empty.                                                                                    |
| `name`       | yes      | string  | Non-empty. A file name, such as `chart.png`.                                                  |
| `mediaType`  | yes      | string  | Non-empty.                                                                                    |
| `byteLength` | no       | integer | At least 0.                                                                                   |
| `sha256`     | no       | string  | 64 lowercase hex characters.                                                                  |
| `anchor`     | no       | string  | Non-empty id of the anchor where the asset sits in the source, such as a page or a box on it. |

The format lists assets. It does not carry their bytes. To get them, pass `assets: true` to `convert`; the bytes come beside the document. See [convert](api.md#convert).

The LiteParse converter anchors embedded images to `{ page, bbox }` and, with `assets: true`, lists a screenshot of each page, anchored to `{ page }`:

```json
{
  "id": "page1",
  "name": "page-1.png",
  "mediaType": "image/png",
  "byteLength": 48211,
  "sha256": "…",
  "anchor": "a1"
}
```

## warnings

Non-fatal problems the converter met. A document with warnings is still a valid document.

| Field     | Required | Type   | Rule                                                                            |
| --------- | -------- | ------ | ------------------------------------------------------------------------------- |
| `code`    | yes      | string | Non-empty. A short machine-readable code, such as `needs_ocr`.                  |
| `message` | yes      | string | Text for a person.                                                              |
| `anchor`  | no       | string | Non-empty id of the anchor the problem concerns.                                |
| `asset`   | no       | string | Non-empty id of the asset in the same document's `assets` the problem concerns. |

The format fixes no list of codes. [formats.md](formats.md) lists the codes the built-in converters write.

## producer

The tool that made the document.

| Field           | Required | Type    | Rule                                                                                           |
| --------------- | -------- | ------- | ---------------------------------------------------------------------------------------------- |
| `name`          | yes      | string  | Non-empty. `@clockgrove/groveconvert` for `convert` output.                                    |
| `version`       | yes      | string  | Non-empty. The tool's version.                                                                 |
| `converter`     | yes      | string  | Non-empty. Which converter ran; `convert` writes `id@revision`, such as `html@1`.              |
| `leavesMachine` | yes      | boolean | True when the converter sent the content off this machine.                                     |
| `retention`     | no       | string  | `zero` or `provider-terms`: the retention terms of a hosted converter. Absent for a local one. |

## What the schema does not check

JSON Schema checks each value on its own. These rules span several values, so the schema cannot check them. Check them in code; [recipes.md](recipes.md#check-what-the-schema-cannot) has a function.

- Every id in `segments[].anchors` and `warnings[].anchor` names an anchor in the same document's `anchors`.
- Every segment has `start <= end <= markdown.length`.
- Every time anchor has `endS >= startS`.

The schema also does not parse `markdown` as CommonMark or check `language` against BCP 47.

## Validating with the schema

The schema declares `"$schema": "https://json-schema.org/draft/2020-12/schema"`. It uses `prefixItems`, so the validator must support draft 2020-12.

`metadata.created` and `metadata.modified` use `"format": "date-time"`. Draft 2020-12 treats `format` as a note unless the validator asserts it. With Ajv, add `ajv-formats`. Without it, Ajv in strict mode refuses to compile the schema (`unknown format "date-time"`).

`children` refers back to the root with `"$ref": "#"`. The schema has no `$id`. Give it one if you register it with other schemas.
