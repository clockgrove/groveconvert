# Recipes

Each recipe runs on Node 24 or later with `@clockgrove/groveconvert` installed. The examples use `report.json` from the [README quick start](../README.md#quick-start).

- [Validate a document in TypeScript](#validate-a-document-in-typescript)
- [Check what the schema cannot](#check-what-the-schema-cannot)
- [Cite the source of a search hit](#cite-the-source-of-a-search-hit)
- [Write a converter against the types](#write-a-converter-against-the-types)
- [Export the schema as a JSON file](#export-the-schema-as-a-json-file)

## Validate a document in TypeScript

Compile the schema once and reuse the function. Ajv's compiled validator narrows the value's type when it passes.

```ts
import { type CanonicalDocument, canonicalDocumentSchema } from "@clockgrove/groveconvert";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats.default(ajv);
const validate = ajv.compile<CanonicalDocument>(canonicalDocumentSchema);

export function parseDocument(json: string): CanonicalDocument {
  const doc: unknown = JSON.parse(json);
  if (!validate(doc)) {
    const detail = validate.errors?.map((e) => `${e.instancePath || "/"} ${e.message}`);
    throw new Error(`not a canonical document: ${detail?.join("; ")}`);
  }
  return doc;
}
```

In TypeScript with `"module": "nodenext"`, call `addFormats.default(ajv)`. In plain JavaScript, `addFormats(ajv)` works, as in the quick start.

## Check what the schema cannot

The schema does not follow ids between fields or compare offsets with the Markdown's length ([why](format.md#what-the-schema-does-not-check)). Run this after the schema passes:

```js
/** Returns the problems the JSON Schema cannot see; [] when there are none. */
export function checkReferences(doc) {
  const problems = [];
  const ids = new Set(doc.anchors.map((a) => a.id));
  for (const a of doc.anchors) {
    if ("startS" in a && a.endS < a.startS) problems.push(`anchor "${a.id}" ends before it starts`);
  }
  doc.segments.forEach((s, i) => {
    if (s.start > s.end || s.end > doc.markdown.length) {
      problems.push(`segment ${i} [${s.start}, ${s.end}) is outside the markdown`);
    }
    for (const id of s.anchors) {
      if (!ids.has(id)) problems.push(`segment ${i} names unknown anchor "${id}"`);
    }
  });
  doc.warnings.forEach((w, i) => {
    if (w.anchor !== undefined && !ids.has(w.anchor)) {
      problems.push(`warning ${i} names unknown anchor "${w.anchor}"`);
    }
  });
  return problems;
}
```

On `report.json` it returns `[]`. Point the first segment at anchor `p9` and stretch the last segment's `end` to 500, and it returns:

```console
[
  'segment 0 names unknown anchor "p9"',
  'segment 2 [52, 500) is outside the markdown'
]
```

## Cite the source of a search hit

A search index matches text in `markdown`. To show where the match came from, find the segments that cover its offset and read their anchors.

```js
import { readFileSync } from "node:fs";

/** The anchors of every segment that covers `offset` in the markdown. */
function locate(doc, offset) {
  const byId = new Map(doc.anchors.map((a) => [a.id, a]));
  return doc.segments
    .filter((s) => s.start <= offset && offset < s.end)
    .flatMap((s) => s.anchors.map((id) => byId.get(id)));
}

const doc = JSON.parse(readFileSync("report.json", "utf8"));
const hit = doc.markdown.indexOf("12%");
console.log(hit, locate(doc, hit));
```

Output:

```console
38 [ { id: 'p2', page: 2, bbox: [ 72, 90, 540, 120 ] } ]
```

The hit is on page 2, inside the box `[72, 90, 540, 120]`. For a time anchor the same lookup gives `startS` and `endS`, which a player can seek to.

To index by chunk, split `markdown` along segment boundaries. Each chunk then carries its anchors with it.

## Write a converter against the types

Type the converter's return value as `CanonicalDocument`. The compiler then catches a missing field, an extra key or an anchor that mixes two kinds.

This converter turns plain text into a document with one section anchor per paragraph:

```ts
import type { Anchor, CanonicalDocument, Segment } from "@clockgrove/groveconvert";

/** Converts a plain-text file: one section anchor per paragraph. */
export function convertText(text: string, name: string): CanonicalDocument {
  const anchors: Anchor[] = [];
  const segments: Segment[] = [];
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim() !== "");
  let markdown = "";
  paragraphs.forEach((paragraph, i) => {
    const id = `para-${i + 1}`;
    anchors.push({ id, section: `Paragraph ${i + 1}` });
    const start = markdown.length;
    markdown += paragraph.trim();
    segments.push({ start, end: markdown.length, anchors: [id] });
    markdown += "\n\n";
  });
  return {
    markdown,
    metadata: { mediaType: "text/plain", title: name },
    anchors,
    segments,
    assets: [],
    warnings: [],
    producer: { name: "my-converter", version: "1.0.0", converter: "plain-text" },
  };
}
```

`convertText("First paragraph.\n\nSecond paragraph.\n", "notes.txt")` returns segments `[0, 16)` and `[18, 35)` and passes the schema.

Measure offsets with `String.length` while you build the Markdown, as above. It counts UTF-16 code units, the unit the format uses.

## Export the schema as a JSON file

Tools outside JavaScript, such as editors and validators in other languages, read the schema from a file:

```sh
node --input-type=module -e '
import { writeFileSync } from "node:fs";
import { canonicalDocumentSchema } from "@clockgrove/groveconvert";
writeFileSync("canonical-document.schema.json", `${JSON.stringify(canonicalDocumentSchema, null, 2)}\n`);
'
```

The file starts:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Canonical document",
  "description": "Markdown plus metadata, anchors, segments, assets, warnings and producer for a converted document.",
  "type": "object",
```

Add an `$id` to the file if you register it with other schemas.
