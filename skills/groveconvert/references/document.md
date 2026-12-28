# The document

- [Fields](#fields)
- [Save assets](#save-assets)
- [Store and validate](#store-and-validate)

## Fields

| Field      | Holds                                                                                                                                      |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `markdown` | CommonMark with GFM extensions. May be empty                                                                                               |
| `metadata` | `mediaType` always. When known: `title`, `authors` (array), `language`, `created`, `modified` (RFC 3339), `pageCount`, `properties`          |
| `anchors`  | `{ id }` plus one kind: `page` and optional `bbox`; `section`; `slide`; `sheet` and `range`; `startS` and `endS`; `fragment`               |
| `segments` | `{ start, end, anchors }`: a range of `markdown` and the anchor ids it came from                                                           |
| `assets`   | `{ id, name, mediaType, byteLength?, sha256?, anchor? }`: embedded images, attachments, and page screenshots with `assets: true`. Never the bytes                  |
| `warnings` | `{ code, message, anchor?, asset? }`                                                                                                       |
| `producer` | `{ name, version, converter, leavesMachine, retention? }`: `converter` is `id@revision`, such as `html@1`                                  |
| `asset`    | On a child: the `id` in its parent's `assets` of the file it was converted from, so its name is known                                      |
| `children` | One document per converted attachment, archive member or mbox message                                                                     |

In Markdown input, `a <pre>word</pre> b` becomes `a word b` in `markdown`. The same applies to `<xmp>` and `<listing>`. Adding `hidden` to the opening tag removes the enclosed text. In `Write <xmp><b>Hello</b></xmp> for bold`, the reader sees `<b>Hello</b>` including both tags.

`metadata.properties` holds what is specific to a format: an email's `from`, `to`, `cc`, `subject` and `messageId`; a workbook's `sheets`; Markdown frontmatter keys.

In TypeScript, import the types (`CanonicalDocument`, `Anchor`, `Segment`, `Asset`, `Warning`) instead of declaring your own.

## Save assets

```js
// save-assets.mjs
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { convert } from "@clockgrove/groveconvert";

const file = process.argv[2] ?? "report.pdf";
const { document, assets } = await convert(await readFile(file), {
  name: path.basename(file),
  assets: true,
});
await mkdir("assets", { recursive: true });

async function save(doc) {
  for (const warning of doc.warnings) {
    if (warning.code === "asset_over_limit") console.warn("Skipped asset", warning.asset);
  }
  for (const asset of doc.assets) {
    const bytes = asset.sha256 && assets.get(asset.sha256);
    if (!bytes) continue; // over a limit, or the converter gave no bytes
    // The name comes from an untrusted file, so only the hash decides the path.
    const ext = path.extname(asset.name).replace(/[^.a-z0-9]/gi, "");
    await writeFile(path.join("assets", `${asset.sha256}${ext}`), bytes);
  }
  for (const child of doc.children ?? []) await save(child);
}
await save(document);
```

For an mbox, `document.children?.[0]?.markdown` gives the first message’s text, even when the mailbox begins with a space, a blank line or a UTF-8 byte order mark followed by a blank line.

The one `assets` map covers the document and all its children. In office files, web pages and Markdown, the Markdown names each embedded picture where it sat, as the image's address, such as `image1.png`, and never holds its data. Pictures in a PDF are only in `assets`; `anchor` says where they sat.

## Store and validate

The document is plain JSON, so `JSON.stringify` stores it whole. Store all of it: `markdown` alone cannot be cited later. Record `producer`, and convert again when `producer.converter` changes, because a new revision may write different text and offsets.

Validate documents that come from a store, a queue or another tool; there is no need to validate what `convert` just returned. The package exports a JSON Schema, draft 2020-12. With `npm install ajv ajv-formats`:

```js
// validate.mjs
import { readFile } from "node:fs/promises";
import { canonicalDocumentSchema } from "@clockgrove/groveconvert";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv); // the schema uses date-time; strict mode will not compile without it
const validate = ajv.compile(canonicalDocumentSchema);

const doc = JSON.parse(await readFile(process.argv[2] ?? "document.json", "utf8"));
if (!validate(doc)) {
  console.error(validate.errors);
  process.exitCode = 1;
}
```

Import `Ajv2020`, not the default `Ajv`, which does not know this draft. In TypeScript with `"module": "nodenext"`, call `addFormats.default(ajv)`. Objects are closed: put your own fields beside the document, not in it.
