# Recipes

Each recipe runs on Node 26 or later with `@clockgrove/groveconvert` installed, as an `.mjs` file. The first three convert a photo, a recording and a chart. Recipes that read a document use `guide.json` from the [format example](format.md#example). The other recipes that convert a file use this one, saved as `notes.md`:

```markdown
---

title: Release notes
author: Ada Lovelace
---

# Install

Run `npm install`.

# Usage

Call `convert()` on the file's bytes.
```

- [Read a photo, a scan or a screenshot](#read-a-photo-a-scan-or-a-screenshot)
- [Transcribe a recording with timestamps](#transcribe-a-recording-with-timestamps)
- [Describe charts, figures and photos](#describe-charts-figures-and-photos)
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

## Read a photo, a scan or a screenshot

An image converts locally, with no key and no network. OCR reads the text in it and gives each block its place on the page. It does not say what the picture shows; for that, see [Describe charts, figures and photos](#describe-charts-figures-and-photos). Download a scanned balance sheet:

```sh
curl -fLO https://raw.githubusercontent.com/clockgrove/groveconvert/main/benchmark/files/statement-scan.jpg
```

Save this as `photo.mjs`:

```js
import { readFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";

const name = process.argv[2];
const doc = await convert(await readFile(name), { name });

console.log(doc.metadata);
console.log(doc.warnings.map((w) => w.code));
for (const s of doc.segments.slice(0, 2)) {
  const [place] = doc.anchors.filter((a) => s.anchors.includes(a.id));
  console.log(place.page, place.bbox, JSON.stringify(doc.markdown.slice(s.start, s.end)));
}
```

```console
$ node photo.mjs statement-scan.jpg
{ mediaType: 'image/jpeg', pageCount: 1 }
[]
1 [ 56.74, 76.32, 283.89, 90.32 ] "# Consolidated Balance Sheet"
1 [ 57.02, 115.78, 233.49, 122.78 ] "In thousands of dollars, at 31 December."
```

- **Place:** an image is page 1, and `bbox` is `[x0, y0, x1, y1]` in points from the top left. Use it to draw a box around a search hit.
- **Check the warnings.** `no_text_found` means OCR ran and found no text: as expected for a photo of a landscape, but a scan of a document was not readable. `needs_ocr` means text may be there that OCR has not read. `ocr_low_confidence` means most of the text is likely wrong, as with a language the OCR data does not cover; pass [`ocr`](api.md#ocr) for other languages. `text_missing` means a few words on the page are not in the text, such as a label inside a chart.
- **A camera photo** also gets metadata from its Exif, IPTC and XMP data: when it was taken, the author, the camera and a description. The place it was taken is left out. [formats.md](formats.md#pdf-and-images-with-liteparse) lists the fields.
- **Types:** PNG, JPEG, TIFF, WebP, BMP, GIF, SVG, and HEIC and HEIF. A phone's HEIC photo converts like a JPEG once the optional decoder is installed, `npm install libheif-js@1.23.7`; without it the call fails with `unavailable`.

## Transcribe a recording with timestamps

To transcribe on your own machine, use the scripts in the [README](../README.md#audio-and-video). This recipe uses the cloud: `azureContentUnderstandingConverter` uploads a WAV, MP3 or MP4 file to your Azure resource. [azure.md](hosted/azure.md#audio-and-video) says what it needs and returns. The script chunks the transcript for search and keeps the second to seek a player to. It saves the operation id, so a run that times out can start again without a second upload.

Save this as `transcript.mjs`:

```js
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { azureContentUnderstandingConverter, chunk, cite, convert } from "@clockgrove/groveconvert";

const name = process.argv[2];
const saved = `${name}.operation`; // the id of an analysis that is still running
const azure = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
  operationId: existsSync(saved) ? readFileSync(saved, "utf8") : undefined,
  onOperationId: (id) => writeFileSync(saved, id),
});
const doc = await convert(readFileSync(name), {
  name,
  converters: [azure],
  converter: azure.id,
  limits: { timeoutMs: 600_000 },
});
rmSync(saved, { force: true });

for (const c of chunk(doc, { maxChars: 800 })) {
  const startS = Math.min(...c.anchors.map((a) => a.startS));
  console.log({ cite: cite(c.anchors), startS, text: c.text });
}
```

For a recording of 20 seconds with two voices, all of it fits in one chunk. The summary in italics is the service's:

```console
$ node transcript.mjs call.wav
{
  cite: '00:00:00–00:00:19',
  startS: 0,
  text: '*The conversation involves a brief exchange where Phoebe expresses a desire not to see something any longer, noting its resemblance to an old portrait. Another speaker greets and informs that a meeting starts at nine and that a report is available on the table. The dialogue is short and somewhat fragmented, focusing on these observations and meeting details.*\n' +
    '\n' +
    "Speaker 1: Well, I don't wish to see it any more, observed Phoebe, turning away her eyes.\n" +
    '\n' +
    'Speaker 1: It is certainly very like the old portrait.\n' +
    '\n' +
    'Speaker 2: Good morning.\n' +
    '\n' +
    'Speaker 2: The meeting starts at nine and the report is on the table.\n' +
    '\n' +
    "Speaker 1: Well, I don't wish to see it any more, observed Phoebe, turning away her eyes.\n" +
    '\n' +
    'Speaker 1: It is certainly very like the old portrait.\n'
}
```

Each phrase keeps its own anchor in `c.anchors`, so a hit inside a chunk can still be placed to the phrase with the lookup in [Cite the source of a search hit](#cite-the-source-of-a-search-hit). When you already have captions, convert the WebVTT or SRT file instead: that runs locally and gives the same time anchors.

## Describe charts, figures and photos

OCR reads text. To learn what a chart, a diagram or a photo shows, send the page to a vision model with the hosted `visionConverter`. It takes PNG, JPEG, WebP, GIF and PDF, one request per image or PDF page, and returns the text of the page plus one short italic line for each figure on it. The model is yours to choose. Install its packages:

```sh
npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109
```

Save this as `figures.mjs`:

```js
import { readFile } from "node:fs/promises";
import { convert, estimate, visionConverter } from "@clockgrove/groveconvert";

const name = process.argv[2];
const bytes = await readFile(name);
const vision = visionConverter({
  route: "openrouter",
  model: "openai/gpt-5-mini",
  keyEnv: "OPENROUTER_API_KEY",
});
const options = { name, converters: [vision], converter: vision.id };

const plan = await estimate(bytes, options);
console.log(`${plan.calls} request, price ${plan.price}`);
try {
  const doc = await convert(bytes, options);
  console.log(doc.markdown);
  console.log("cost in US dollars:", doc.metadata.properties?.costUsd);
} catch (error) {
  console.log(error.code, error.details.keyEnv);
}
```

A description needs a key, so none is shown here. With `OPENROUTER_API_KEY` unset, the script stops before any request:

```console
$ node figures.mjs statement-scan.jpg
1 request, price unknown
credential_missing OPENROUTER_API_KEY
```

With the key set, each page's Markdown has a `{ page }` anchor, and requests ask for zero data retention unless you pass `retention: "provider-terms"`. For a long PDF, pass `pages: "4,7"` to send only the pages with figures. [vision.md](hosted/vision.md) covers routes, models, retention and cost.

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
  version: '1.11.3',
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

`chunk` splits a document, and its attachments, into pieces that keep their place; `cite` writes a place for a person. Save this as `chunks.mjs`:

```js
import { chunk, cite, convert, outline } from "@clockgrove/groveconvert";

const guide = `# Owls

Owls hunt at night.

## Barn owl

The barn owl has a heart-shaped face.
`;
const doc = await convert(Buffer.from(guide), { name: "guide.md" });

for (const c of chunk(doc, { maxChars: 60 })) {
  console.log(cite(c.anchors), "|", JSON.stringify(c.text.trim()));
}
console.log(outline(doc).map((o) => `${"#".repeat(o.level)} ${o.title}`));
```

```console
$ node chunks.mjs
Owls | "# Owls\n\nOwls hunt at night."
Owls > Barn owl | "## Barn owl\n\nThe barn owl has a heart-shaped face."
[ '# Owls', '## Barn owl' ]
```

A chunk never crosses a heading, so its `headings` hold for all of it.

Embed `headings`, then `plain`, in which each row of a table names its columns. To embed `text` instead, put `header` in front of it when the chunk has one; store `start`, `end` and `anchors` beside it. [api.md](api.md#chunks-outlines-and-citations) lists every field.

### Chunk by tokens

A model's limit is in tokens, and characters are a poor guess at them. Give `chunk` a function that counts, and the most it may count. Count the text as you will send it. This one counts words, to run without a tokenizer; put your model's in its place. Save it as `tokens.mjs`:

```js
import { chunk, convert } from "@clockgrove/groveconvert";

const csv = ["city,ferries", "Oslo,12", '"Bergen, west",7', "Tromsø,3", "Bodø,5"].join("\n");
const doc = await convert(Buffer.from(csv), { name: "ports.csv" });

const written = (c) => [c.headings.at(-1), c.plain].filter(Boolean).join("\n");
const countTokens = (text) => text.split(/\s+/).length;

for (const c of chunk(doc, { size: (piece) => countTokens(written(piece)), max: 10 })) {
  console.log(c.anchors[0].range, JSON.stringify(c.plain), countTokens(written(c)));
}
```

```console
$ node tokens.mjs
A1:B3 "city: Oslo; ferries: 12\ncity: Bergen, west; ferries: 7" 9
A4:B5 "city: Tromsø; ferries: 3\ncity: Bodø; ferries: 5" 8
```

A chunk of a sheet cites its own rows, so a smaller limit gives a closer citation. In a long paragraph, `overlap: 30` lets each chunk repeat up to 30 tokens of the one before it.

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

## Wrap a hosted service

To convert with a service that this package does not have, write a converter that calls it through `hostedService`. You write the request and turn the reply into a tree; it takes care of the key, the time limit, a busy service and the errors. Save this as `my-parser.mjs`:

```js
import { readFile } from "node:fs/promises";
import { AnchorBook, convert, hostedService } from "@clockgrove/groveconvert";

const service = hostedService({ id: "my-parser", keyEnv: "MY_PARSER_KEY" });

/** Sends a PDF to a service that answers `{ pages: [{ number, paragraphs: ["..."] }] }`. */
export const myParser = {
  id: "my-parser",
  revision: "1",
  accepts: ["application/pdf"],
  leavesMachine: true, // so it runs only when it is named
  paid: true,
  deterministic: false,
  retention: "provider-terms",
  available: async () => service.available(), // whether the key is set
  estimate: async (input) => ({
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    pages: 1,
    pagesExact: false,
    calls: 1,
    price: "unknown",
  }),
  async convert(input) {
    const reply = await service.request("https://parser.example.com/v1/parse", {
      headers: { "content-type": input.mediaType },
      body: input.bytes,
      timeoutMs: input.limits.timeoutMs,
      signal: input.signal,
    });
    const book = new AnchorBook();
    const children = reply.pages.flatMap(({ number, paragraphs }) =>
      paragraphs.map((value) => ({
        type: "paragraph",
        data: { anchors: [book.add({ page: number })] },
        children: [{ type: "text", value }],
      })),
    );
    return { tree: { type: "root", children }, anchors: book.list(), warnings: [], assets: [] };
  },
};

const doc = await convert(await readFile(process.argv[2]), {
  converters: [myParser],
  converter: myParser.id,
});
console.log(doc.markdown, doc.anchors, doc.producer.leavesMachine);
```

A wrapper for a speech service is shorter, because `serviceTranscriber` does more of the work: [media.md](media.md#use-your-own-transcriber) has one for a real API.

| `hostedService` does                                                                                 | So that                                                     |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Reads the key from the named variable at each request, and takes it out of every error               | No key is in your code, a log or a message                  |
| Sends the key only over HTTPS or to this machine, and follows no redirect                            | No other server gets it                                     |
| Stops at `timeoutMs` (10 minutes by default) or when `signal` aborts                                 | A call always ends                                          |
| Asks a busy service again, up to three times: after 429, and after 503 for a request that only reads | A short rush is not a failure, and nothing is charged twice |
| Reads at most `maxReplyBytes` (64 MiB by default)                                                    | A bad reply cannot fill the memory                          |
| Throws a [`ConvertError`](api.md#errors) whose `details.reason` says what went wrong                 | Your caller can tell a wrong key from a busy service        |

`request(url, { method, headers, body, timeoutMs, signal, maxReplyBytes })` returns the JSON of the reply. It is not checked: treat it as any other input from outside. `auth` sets the headers that carry the key, when it does not go in `Authorization: Bearer`. When a reply that arrives as a success tells of a failure, pass the service's words through `service.redact(text)`, which takes the key out, before you put them in an error or a warning. To test a wrapper, pass a `fetch` that returns a reply you saved.

### What goes wrong

| `code`               | `details.reason`      | The service answered                                                              |
| -------------------- | --------------------- | --------------------------------------------------------------------------------- |
| `credential_missing` | None                  | Nothing: the variable is not set, and nothing was sent                            |
| `service_failed`     | `credential_rejected` | 401 or 403                                                                        |
| `service_failed`     | `over_quota`          | 402 or 429. `details.retryAfterS` is there when the service says how long to wait |
| `service_failed`     | `timeout`             | 408, 504, or nothing in time                                                      |
| `service_failed`     | `reply_too_large`     | More than `maxReplyBytes`                                                         |
| `service_failed`     | `unavailable`         | Any other failure, something that is not JSON, or it could not be reached         |
| `input_refused`      | `too_large`           | 413                                                                               |
| `convert_failed`     | `request_refused`     | 400, 415 or 422: it does not accept the file or a setting                         |

`details` also has `service`, and `status` when the service answered. A service can mean something else by a status, or say more. `explain` reads its reply and returns what to change:

```js
const service = hostedService({
  id: "my-parser",
  keyEnv: "MY_PARSER_KEY",
  explain: ({ status, body }) => ({
    message: body?.error?.message, // the service's own words; the key is taken out
    ...(status === 400 && body?.error?.type === "no_credit"
      ? { code: "service_failed", reason: "over_quota" }
      : {}),
    details: { requestId: body?.request_id },
  }),
});
```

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
