# GroveConvert

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

GroveConvert defines the canonical document: one JSON shape for a converted file. It holds the file's text as Markdown, its metadata, and anchors that tie each range of that Markdown back to a page, section, time range, cell range or slide in the source.

It is for two kinds of code:

- **Converters** that turn PDFs, Office files, web pages, audio transcripts and other sources into Markdown. They get one output contract, with TypeScript types.
- **Consumers** such as search indexes, retrieval pipelines and agent tools. They get one input contract they can validate, and a way to cite the exact page or timestamp behind a hit.

```ts
import { type CanonicalDocument, canonicalDocumentSchema } from "@clockgrove/groveconvert";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020();
addFormats.default(ajv); // the schema uses the date-time format
const validate = ajv.compile<CanonicalDocument>(canonicalDocumentSchema);

const doc: unknown = JSON.parse(json);
if (validate(doc)) console.log(doc.segments); // doc is a CanonicalDocument here
```

**Status:** version 0.1.0, pre-1.0. The format may change in any 0.x release. This release ships the format: TypeScript types and a JSON Schema. It has no conversion functions.

## Install

Requires Node 24 or later. The package is ESM.

```sh
npm install @clockgrove/groveconvert
```

The package has no runtime dependencies. To validate documents at run time, add a JSON Schema validator that supports draft 2020-12 and the `date-time` format. The examples use Ajv:

```sh
npm install ajv ajv-formats
```

## Quick start

Save a converted document as `report.json`. This one is a two-page PDF:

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

Save this as `validate.mjs`:

```js
import { readFileSync } from "node:fs";
import { canonicalDocumentSchema } from "@clockgrove/groveconvert";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(canonicalDocumentSchema);

const doc = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (validate(doc)) {
  console.log("valid");
} else {
  for (const e of validate.errors) console.log(`${e.instancePath || "/"} ${e.message}`);
  process.exitCode = 1;
}
```

Run it:

```console
$ node validate.mjs report.json
valid
```

Remove `producer` and set `metadata.created` to `"yesterday"`, and the same command reports both problems and exits 1:

```console
$ node validate.mjs bad.json
/ must have required property 'producer'
/metadata/created must match format "date-time"
```

## The format in one table

| Field      | Holds                                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `markdown` | The document's text as CommonMark with GFM extensions.                                                         |
| `metadata` | `mediaType` (required), plus optional `title`, `authors`, `language`, `created`, `modified`, `pageCount`.      |
| `anchors`  | Locations in the source. Each has an `id` and exactly one kind: page, section, time, sheet, slide or fragment. |
| `segments` | Ranges of `markdown` (`start`, `end` in UTF-16 code units, end exclusive), each tied to anchor ids.            |
| `assets`   | Binary resources taken from the source, such as images: `id`, `name`, `mediaType`, optional size and SHA-256.  |
| `warnings` | Non-fatal problems: `code`, `message`, optional anchor id.                                                     |
| `producer` | The tool that made the document: `name`, `version`, `converter`.                                               |

All seven fields are required; the arrays may be empty. No object accepts keys beyond the ones listed. The full rules, with every constraint, are in [docs/format.md](docs/format.md).

In the example, the hit `12%` sits at offset 38. Segment `[20, 50)` covers it and names anchor `p2`, so a search result can cite page 2 and draw its box.

## Docs

| Doc                                | Read it to                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [docs/format.md](docs/format.md)   | Look up every field, anchor kind and constraint, and what the schema does not check.                    |
| [docs/recipes.md](docs/recipes.md) | Validate documents, check cross-references, cite a hit, write a converter, export the schema as a file. |

## License

MIT. See [LICENSE](LICENSE).
