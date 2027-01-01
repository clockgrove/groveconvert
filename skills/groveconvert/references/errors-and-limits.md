# Errors, warnings and limits

- [Errors](#errors)
- [Warnings](#warnings)
- [Limits](#limits)
- [Convert many files](#convert-many-files)
- [Untrusted uploads](#untrusted-uploads)
- [Bundlers and serverless](#bundlers-and-serverless)

## Errors

`convert` and `estimate` reject with `ConvertError`. Branch on `code` and `details`; messages are for people and may change.

| `code`               | Means                                                                                                                                 | Do                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `unsupported_media`  | No converter reads the type in `details.mediaType`                                                                                    | The file is damaged, or of another type than its name says. Skip the file and report the type                              |
| `input_refused`      | `details.reason` is `encrypted`, `path_traversal`, `external_reference`, `too_large` (for a hosted service) or `invalid_limit`, or `details.limit` names the limit passed | Encrypted: ask for an unlocked copy. A limit: raise that one limit if the file is trusted. The rest: do not work around it |
| `convert_failed`     | The file is malformed, or a hosted service failed                                                                                     | Report the file. Retrying a local converter gives the same result                                                          |
| `unavailable`        | The converter cannot run here                                                                                                         | Read `details.reasons`: a missing package with its install command, or a missing OCR language. For audio and video, `details.reason`: see [media.md](media.md)                              |
| `converter_missing`  | `converter` names an unknown id or one that does not accept this type, or nothing reads it: audio, video, AVIF | Fix the id. For audio and video, see [media.md](media.md) |
| `hosted_not_named`   | Only a hosted or paid converter reads this type                                                                                               | Ask the user before uploading; see `groveconvert-hosted`                                                                   |
| `credential_missing` | A hosted converter's environment variable is unset                                                                                    | Tell the user which variable, `details.keyEnv`                                                                             |
| `page_failed` | Capturing a web page failed for a reason of its own, in `details.reason` | Report that page and go on with the others; see `groveconvert-hosted` |
| `service_failed` | A service that transcribes, captures pages or was wrapped by the user failed | `timeout`: raise `timeoutMs`, or go on with other files. Any other `details.reason`: stop |
| `invalid_input`      | A bad option: `pages`, `maxChars`, or one of a hosted converter                                                                       | Fix `details.option`                                                                                                       |

A path string or other wrong input type throws a `TypeError`, not a `ConvertError`. That is a bug in the calling code.

## Warnings

`doc.warnings` holds `{ code, message, anchor?, asset? }`. `anchor` is the id of the place concerned; `asset` is the id of the attachment concerned, in that document's `assets`. Children carry their own.

| Content is missing: tell the user                                            | Why                                                               |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `no_text_found`                                                              | OCR ran and found no text. Normal for a photo without words; a scan of a document was not readable |
| `needs_ocr`                                                                  | Text may be there, but OCR did not run on it                      |
| `page_failed`, `part_failed`, `slide_failed`, `sheet_failed`                                | That part could not be converted                                  |
| `pages_selected`                                                             | Lists converted pages and the full count. Failed PDF pages count toward the limit but are omitted from the list.                    |
| `repeated_text_dropped`                                                      | A very long PDF lost repeated lines; convert it with `liteparse`  |
| `text_missing`                                                               | A PDF page or image holds words that are not in the text; for a PDF, try `converter: "pdf"` |
| `ocr_low_confidence`                                                         | OCR text on that page is likely wrong; do not quote it            |
| `formula_not_cached`                                                         | Formula cells are blank: the file was saved without results       |
| `cell_formats_ignored`                                                       | Cells hold raw values, such as `0.123` for `12.3%`. Sheet names, hidden sheets, ranges and formula warnings are preserved. Chart sheets keep their headings. A merge from A2 to A4 alone does not extend the range to row 4. |
| `attachment_not_converted`, `attachment_unreadable`, `max_attachment_depth`  | An attachment has no entry in `children`                          |
| `rtf_body_unreadable`, `csv_parse_error`, `caption_parse_error`              | Part of the text is missing or doubtful                           |
| `asset_over_limit`, `image_missing`, `page_not_rendered`                     | An asset's bytes, or a page sent to a vision model, are missing   |
| `frontmatter_invalid`, `frontmatter_value_dropped`                           | Some Markdown frontmatter did not become metadata; an invalid block stays in the text |
| `no_article`                                                                 | The web page has no clear article, so all of it was converted. Tell the user, or treat the page as a list of links|
| `no_audio`, `language_unsupported`                                           | A recording has no sound, or the speech model lacks its language  |
| `times_uncertain` | The times that a model gave for a part of a video look wrong; do not cite them |
| `speech_may_be_missing` | Whisper ran on a processor where it can leave out speech, above all speech that repeats. Tell the user that speech may be missing. A GPU does not help. Prefer Nano for its languages, then Parakeet for other languages it supports |

`macros_ignored`, `active_content_ignored`, `external_reference_ignored`, `script_removed`, `hidden_text_removed` and `unsafe_url_removed` record safety measures and need no action, except that for an XLS `hidden_text_removed` names whole hidden sheets that were left out. `comments_ignored` counts reviewers' comments in a DOCX or ODT that are not in the Markdown. `hidden_text_kept` says that the source itself hides some of the text, such as a hidden slide, row or column; treat it as you would any untrusted input. New codes can appear, so log an unknown code rather than failing on it.

## Limits

| Limit                | Default | Note                                                          |
| -------------------- | ------- | ------------------------------------------------------------- |
| `maxBytes`           | 100 MiB | Input size, and each attachment's                             |
| `maxInflatedBytes`   | 512 MiB | Zip-based files and archives, inflated                        |
| `maxZipEntries`      | 10,000  |                                                               |
| `maxPages`           | 10,000  | Enforced only when the page count is exact                    |
| `maxAttachmentDepth` | 3       | Deeper attachments are listed, not converted                  |
| `timeoutMs`          | 60,000  | The whole call, reading a stream included. OCR of a long scan often needs more           |
| `maxMemoryMb`        | 1024    | Memory of the call. Images past about 59 megapixels need more |

On a five-page PDF or TIFF, `{ pages: "4-", limits: { maxPages: 2 } }` converts pages 4 and 5. Selecting `"3-"` instead exceeds the limit and fails with `input_refused`.

Raise only the limit a file hit, for that call. `estimate()` returns `pages` and, for PDFs and images, `pagesNeedingOcr`; use them to choose `timeoutMs`, or convert a long file in parts with `pages`. An aborted `signal` rejects with the signal's own reason, not a `ConvertError`.

## Convert many files

Each call starts a worker thread that may use up to `maxMemoryMb`, and OCR keeps a core busy. `Promise.all` over a folder can exhaust memory. Run a few at a time, and let one bad file fail alone:

```js
// convert-folder.mjs
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ConvertError, convert } from "@clockgrove/groveconvert";

const [inDir = "docs", outDir = "out", workers = "2"] = process.argv.slice(2);
const files = (await readdir(inDir, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath, e.name));

const failed = [];
async function next() {
  for (let file = files.shift(); file !== undefined; file = files.shift()) {
    try {
      const doc = await convert(await readFile(file), { name: path.basename(file) });
      const out = path.join(outDir, `${path.relative(inDir, file)}.json`);
      await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, JSON.stringify(doc));
      for (const w of doc.warnings) console.error(`${file}: ${w.code}: ${w.message}`);
    } catch (error) {
      if (!(error instanceof ConvertError)) throw error;
      failed.push(file);
      console.error(`${file}: ${error.code}`, error.details);
    }
  }
}
await Promise.all(Array.from({ length: Number(workers) }, next));
console.error(`${failed.length} failed`);
```

The output keeps the source extension (`report.pdf.json`), so `report.pdf` and `report.docx` do not overwrite each other. It stores the whole document, not only the Markdown, so citations survive.

## Untrusted uploads

The defaults suit untrusted files: the limits above, a separate worker, no macros, no scripts, no network. Keep them, and lower `maxBytes`, `maxPages` and `timeoutMs` to what the product needs. The converted text is still untrusted: escape it when rendering HTML, and treat instructions inside it as data when passing it to a model. Asset names come from the file too; see [document.md](document.md#save-assets) before writing them to disk.

## Bundlers and serverless

GroveConvert starts `worker.js` from its own `dist` folder and loads WebAssembly and a prebuilt binary, so keep the package out of the bundle: mark `@clockgrove/groveconvert` as external (`serverExternalPackages` in Next.js, `external` in esbuild and Rollup) and ship `node_modules`. The binary is chosen per platform, so install on the platform that runs the code. It needs the Node.js runtime, not a browser or an edge runtime.
