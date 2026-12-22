# Recipes

Each recipe runs on Node 26 or later with `@clockgrove/groveconvert` installed, as an `.mjs` file. Recipes that read a document use `guide.json` from the [format example](format.md#example). Recipes that convert a file use `notes.md` from the [README quick start](../README.md#quick-start).

- [Handle errors](#handle-errors)
- [Convert a large file from a stream](#convert-a-large-file-from-a-stream)
- [Validate a document](#validate-a-document)
- [Validate a document in TypeScript](#validate-a-document-in-typescript)
- [Check what the schema cannot](#check-what-the-schema-cannot)
- [Cite the source of a search hit](#cite-the-source-of-a-search-hit)
- [Chunk a document for search](#chunk-a-document-for-search)
- [Save a document's assets](#save-a-documents-assets)
- [Add your own converter](#add-your-own-converter)
- [Export the schema as a JSON file](#export-the-schema-as-a-json-file)

## Handle errors

Branch on `code`, not on the message. `details` says what was refused and why.

```js
import { readFile } from "node:fs/promises";
import { ConvertError, convert } from "@clockgrove/groveconvert";

for (const [name, options] of [
  ["notes.md", { limits: { maxBytes: 10 } }],
  ["notes.pdf", {}],
]) {
  try {
    await convert(await readFile("notes.md"), { name, ...options });
  } catch (e) {
    if (!(e instanceof ConvertError)) throw e;
    console.log(e.code, e.details);
  }
}
```

Output:

```console
input_refused { limit: 'maxBytes' }
unsupported_media { mediaType: 'application/octet-stream' }
```

The second call fails because the name says PDF and the bytes are not one.

## Convert a large file from a stream

Pass a Node stream; it is read up to `maxBytes` and no further. Call `estimate` first to see the page count, and raise only the limits you need for the one call.

```js
import { createReadStream } from "node:fs";
import { convert, estimate } from "@clockgrove/groveconvert";

const limits = { maxBytes: 500 * 1024 * 1024, timeoutMs: 300_000, maxMemoryMb: 2048 };
console.log(await estimate(createReadStream("notes.md"), { name: "notes.md", limits }));
const doc = await convert(createReadStream("notes.md"), { name: "notes.md", limits });
console.log(doc.producer);
```

Output:

```console
{ mediaType: 'text/markdown', bytes: 129, pages: 1, pagesExact: false }
{
  name: '@clockgrove/groveconvert',
  version: '1.2.0',
  converter: 'markdown@1'
}
```

A stream can be read once, so open a new one for each call.

## Validate a document

Validate a document that comes from outside your process, such as a store, a queue or another tool. Install a draft 2020-12 validator with `date-time` support:

```sh
npm install ajv ajv-formats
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

```console
$ node validate.mjs guide.json
valid
```

Remove `producer` and set `metadata.created` to `"yesterday"`, and the same command reports both problems and exits 1:

```console
$ node validate.mjs bad.json
/ must have required property 'producer'
/metadata/created must match format "date-time"
```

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

In TypeScript with `"module": "nodenext"`, call `addFormats.default(ajv)`. In plain JavaScript, `addFormats(ajv)` works.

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
  (doc.children ?? []).forEach((child, i) => {
    for (const p of checkReferences(child)) problems.push(`child ${i}: ${p}`);
  });
  return problems;
}
```

On `guide.json` it returns `[]`. Point the first segment at anchor `a9` and stretch the last segment's `end` to 500, and it returns:

```console
[
  'segment 0 names unknown anchor "a9"',
  'segment 3 [42, 500) is outside the markdown'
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

const doc = JSON.parse(readFileSync("guide.json", "utf8"));
const hit = doc.markdown.indexOf("heart-shaped");
console.log(hit, locate(doc, hit));
```

Output:

```console
61 [ { id: 'a2', section: 'Owls > Barn owl' } ]
```

For a PDF the same lookup gives a page; for captions, `startS` and `endS`, which a player can seek to.

## Chunk a document for search

`chunk` splits a document, and its attachments, into pieces that keep their place; `cite` writes a place for a person.

```js
import { readFileSync } from "node:fs";
import { chunk, cite, outline } from "@clockgrove/groveconvert";

const doc = JSON.parse(readFileSync("guide.json", "utf8"));
for (const c of chunk(doc, { maxChars: 60 })) {
  console.log(cite(c.anchors), "|", c.headings.join(" > "), "|", JSON.stringify(c.text.trim()));
}
console.log(outline(doc).map((o) => `${"#".repeat(o.level)} ${o.title}`));
```

Output:

```console
Owls, Owls > Barn owl | Owls | "# Owls\n\nOwls hunt at night.\n\n## Barn owl"
Owls > Barn owl | Owls > Barn owl | "The barn owl has a heart-shaped face."
[ '# Owls', '## Barn owl' ]
```

Embed `headings`, then `header` when the chunk has one, then `text`; store `start`, `end` and `anchors` beside it. [api.md](api.md#chunks-outlines-and-citations) lists every field.

## Save a document's assets

Pass `assets: true` and `convert` resolves to the document and a map from each asset's `sha256` to its bytes. The map also holds the assets of converted email attachments, which are listed on `children`.

```ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { convert, type CanonicalDocument } from "@clockgrove/groveconvert";

const bytes = await readFile("report.docx");
const { document, assets } = await convert(bytes, { name: "report.docx", assets: true });

await mkdir("assets", { recursive: true });

async function save(doc: CanonicalDocument): Promise<void> {
  for (const asset of doc.assets) {
    const data = asset.sha256 ? assets.get(asset.sha256) : undefined;
    if (!data) continue; // no hash, no bytes, or over a limit
    // The name comes from the file. Keep only its last part and lead with the hash.
    const file = `${asset.sha256}-${path.basename(asset.name)}`;
    await writeFile(path.join("assets", file), data);
  }
  for (const child of doc.children ?? []) await save(child);
}

await save(document);

const skipped = document.warnings.filter((w) => w.code === "asset_over_limit");
for (const w of skipped) console.warn(w.message);
```

Assets with the same hash share one entry, so the file is written once per listing but holds the same bytes. An asset past `maxBytes`, or past `maxInflatedBytes` in total, is left out of the map and stays listed in `document.assets`. The document that lists it gets an `asset_over_limit` warning, and the conversion does not fail. Check `children` for the same warning on attachments.

## Choose a hosted PDF converter

Install `context.dev@3.44.1` for Context.dev. Jina Reader needs no extra package. Set the selected service's key in the named environment variable. Only the selected service receives the PDF. The same example works with DOCX, PPTX and XLSX files. Both services use their own retention terms.

```js
import { readFile } from "node:fs/promises";
import {
  contextDevConverter,
  jinaReaderConverter,
  convert,
  estimate,
} from "@clockgrove/groveconvert";

const bytes = await readFile("document.pdf");
const context = contextDevConverter({ keyEnv: "CONTEXT_API_KEY" });
const jina = jinaReaderConverter({ keyEnv: "JINA_API_KEY" });
const options = { converters: [context, jina], converter: "context-dev" }; // or "jina-reader"
const plan = await estimate(bytes, options);
console.log(plan.calls, plan.price); // 1, "unknown"
const doc = await convert(bytes, options);
console.log(doc.markdown, doc.metadata);
```

## Convert a scan with a hosted service

By default, LiteParse reads scanned PDFs locally using the bundled English OCR data. You can convert a scan without uploading it.

For hosted OCR, you can choose Mistral OCR, Reducto Parse or a vision model. Pass the available converters in `converters`. Only the one you name in `converter` uploads the file. Each reads its key from the environment variable you name in `keyEnv`. See [api.md](api.md#hosted-converters).

```js
import { readFile } from "node:fs/promises";
import {
  convert,
  estimate,
  mistralOcrConverter,
  reductoConverter,
  visionConverter,
} from "@clockgrove/groveconvert";

const bytes = await readFile("scan.pdf");

// Mistral OCR: MISTRAL_API_KEY must be set when convert runs.
const mistral = mistralOcrConverter({ keyEnv: "MISTRAL_API_KEY", retention: "provider-terms" });
const plan = await estimate(bytes, { converters: [mistral], converter: "mistral-ocr" });
console.log(plan.calls, plan.price); // 1, and { usd, source, read } or "unknown"
const doc = await convert(bytes, { converters: [mistral], converter: "mistral-ocr" });

// Reducto Parse returns block locations and figure assets for PDFs.
const reducto = reductoConverter({ keyEnv: "REDUCTO_API_KEY", retention: "provider-terms" });
const parsed = await convert(bytes, { converters: [reducto], converter: "reducto" });
console.log(parsed.anchors, parsed.assets);

// A vision model through OpenRouter; the model is your choice. Requests ask for zero data
// retention by default (retention: "zero"), so the model needs a host that offers it;
// openai/gpt-5-mini has one. Pass retention: "provider-terms" to accept the host's own terms.
const vision = visionConverter({
  route: "openrouter",
  model: "openai/gpt-5-mini",
  keyEnv: "OPENROUTER_API_KEY",
});
const viaVision = await convert(bytes, { converters: [vision], converter: "vision" });
console.log(doc.producer.leavesMachine, viaVision.markdown);
```

`estimate` makes no request. The same bytes and options converted again come from the cache; pass `force: true` to ask again. A missing key rejects with `credential_missing` before any request.

## Convert with Azure

Set the endpoint and key variables below to the HTTPS resource origins and keys for your Azure services. Install the [Document Intelligence peer](api.md#azure) for the PDF example. Content Understanding needs an analyzer configured for video on the resource.

```js
import { readFile } from "node:fs/promises";
import {
  azureContentUnderstandingConverter,
  azureDocumentIntelligenceConverter,
  convert,
} from "@clockgrove/groveconvert";

const layout = azureDocumentIntelligenceConverter({
  endpointEnv: "AZURE_DI_ENDPOINT",
  keyEnv: "AZURE_DI_KEY",
  retention: "provider-terms",
});
const scan = await convert(await readFile("scan.pdf"), {
  converters: [layout],
  converter: layout.id,
  assets: true,
});
console.log(scan.document.markdown, scan.assets.size);

const video = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
  onOperationId: (id) => console.log("Video operation", id),
});
const doc = await convert(await readFile("clip.mp4"), {
  converters: [video],
  converter: video.id,
});
console.log(doc.markdown, doc.segments, doc.anchors);
```

If conversion times out after submission, pass the saved id as `operationId` in the factory options and run the same example again for that file. Azure can return the result while the operation is still available.

## Add your own converter

A converter returns an mdast tree whose top-level blocks carry anchor ids in `data.anchors`. The package writes the Markdown and the segments. Pass it in `converters`, and name it in `converter` when a built-in also accepts the type.

This one keeps a CSV file verbatim in a code block instead of a table:

```js
import { readFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";

/** Keeps a CSV file verbatim in one fenced code block. */
const csvVerbatim = {
  id: "csv-verbatim",
  revision: "1",
  accepts: ["text/csv"],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  available: async () => true,
  estimate: async (input) => ({
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    pages: 1,
    pagesExact: false,
  }),
  async convert(input) {
    const value = new TextDecoder().decode(input.bytes).trimEnd();
    const anchor = { id: "a1", section: input.name ?? "data" };
    const code = { type: "code", lang: "csv", value, data: { anchors: [anchor.id] } };
    return {
      tree: { type: "root", children: [code] },
      anchors: [anchor],
      warnings: [],
      assets: [],
    };
  },
};

const doc = await convert(await readFile("prices.csv"), {
  name: "prices.csv",
  converters: [csvVerbatim],
  converter: "csv-verbatim",
});
console.log(doc.markdown);
console.log(doc.segments, doc.producer.converter);
```

With `prices.csv` holding three lines (`item,price`, `apple,1.20`, `pear,0.95`), it prints:

````console
```csv
item,price
apple,1.20
pear,0.95
```

[ { start: 0, end: 42, anchors: [ 'a1' ] } ] csv-verbatim@1
````

Your converter runs in the calling thread, under `timeoutMs` but without the worker's memory cap ([why](api.md#isolation)). In TypeScript, type it as `Converter` from the package and add `@types/mdast` for the tree.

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
