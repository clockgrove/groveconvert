# GroveConvert

Turn documents, images, audio and video into Markdown that search and agents can cite back to the exact page, slide, cell range or timestamp. Every input becomes one document format, with one way to cite it.

- **On your machine, with no API key and no network:** PDFs, Office files, spreadsheets, email, web pages, captions and archives, and the text in scans, screenshots and photos, read by built-in OCR.
- **On your machine, once you add a speech model and FFmpeg:** [audio and video](#audio-and-video), as transcripts with timestamps.
- **Through a hosted service that you name, with your own key:** descriptions of pictures, charts and figures, and cloud transcription and OCR.

## Use it

From a shell, with nothing to install first. It needs Node 26 or later:

```sh
npx -y @clockgrove/groveconvert report.pdf               # Markdown on stdout, warnings on stderr
npx -y @clockgrove/groveconvert scan.jpg                 # an image: the text in it, read by OCR
npx -y @clockgrove/groveconvert talk.vtt --chunks        # one JSON object per chunk, each with a citation
npx -y @clockgrove/groveconvert report.pdf --outline     # headings, each with its offset and page
npx -y @clockgrove/groveconvert report.pdf --pages 1-2   # only these pages, slides or sheets
npx -y @clockgrove/groveconvert report.pdf --json        # Markdown, metadata, anchors and warnings
```

From code, after `npm install @clockgrove/groveconvert`. Save this as `convert.mjs`:

```js
import { readFile } from "node:fs/promises";
import { chunk, cite, convert } from "@clockgrove/groveconvert";

const name = "report.pdf";
const doc = await convert(await readFile(name), { name });

console.log(doc.markdown); // the whole file as Markdown
console.log(doc.warnings); // what was skipped or guessed
for (const c of chunk(doc)) console.log(cite(c.anchors), c.text); // "page 1", then its text
```

The same call takes every type in [What it reads](#what-it-reads). Only the citation differs: `page 4`, `slide 2`, `Budget!B2:E4`, `00:01:05–00:02:10`.

As tools for an agent, over the [Model Context Protocol](https://modelcontextprotocol.io). Set the folder it may read:

```json
{
  "mcpServers": {
    "groveconvert": {
      "command": "npx",
      "args": ["-y", "@clockgrove/groveconvert", "mcp", "--root", "/path/to/documents"]
    }
  }
}
```

The tools are `convert_file`, `outline_file` and `search_file`. [docs/cli.md](docs/cli.md#groveconvert-mcp) lists their arguments.

What to know before you call it:

- **Pass bytes, not a path,** and pass `name` too. Text formats such as CSV and Markdown are told apart only by the file extension.
- **Read `warnings`.** A page or attachment that fails does not throw. It is reported there, and the rest of the file still converts.
- **Failures throw a `ConvertError`** with a [`code`](docs/api.md#errors). The command exits 1 and prints the code to standard error.
- **A conversion stops after 60 seconds.** For a very large file, pass `limits: { timeoutMs: 300_000 }`, or `--timeout 300` to the command.
- **Nothing leaves the machine** unless you pass a [hosted converter](#local-or-hosted) and name it, or [capture a page](#web-pages-by-address).
- **Audio and video take [a few more lines of code](#audio-and-video).** The command and the MCP server do not take them.
- **Writing code with it?** `npx skills add clockgrove/groveconvert` installs its [agent skills](#agent-skills).

## What it reads

The type comes from the file's bytes. The file name only tells text formats apart.

| Input                    | Types                                                     | Runs                                               | Cite by                                          |
| ------------------------ | --------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------ |
| Documents                | PDF with text or scanned; DOC, DOCX, DOCM, ODT, RTF, EPUB | Local                                              | `{ page, bbox }` for PDF, else `{ section }`     |
| Slides                   | PPT, PPTX, PPTM, ODP                                      | Local                                              | `{ slide }`                                      |
| Spreadsheets             | XLS, XLSX, XLSM, XLSB, ODS, CSV, TSV                      | Local                                              | `{ sheet, range }`                               |
| Images: the text in them | PNG, JPEG, TIFF, WebP, BMP, GIF, SVG, HEIC, HEIF          | Local, by OCR; HEIC needs `libheif-js`             | `{ page, bbox }`                                 |
| Images: what they show   | PNG, JPEG, WebP, GIF, and the pages of a PDF              | Hosted: `visionConverter`, with a model you choose | `{ page }`                                       |
| Audio                    | WAV, MP3, M4A, FLAC, OGG, AAC and more                    | Local, with a speech model you add; or hosted      | `{ startS, endS }`                               |
| Video                    | MP4, MOV, WebM, MKV, AVI and more                         | Local, with a speech model you add; or hosted      | `{ startS, endS }`                               |
| Video: what it shows     | The same                                                  | Hosted: `videoConverter`, with a model you choose  | `{ startS, endS }`                               |
| Captions                 | WebVTT, SRT, Podcasting 2.0 JSON transcripts              | Local                                              | `{ startS, endS }`                               |
| Email and calendars      | EML, MSG, iCalendar                                       | Local                                              | `{ section }`; an attachment is a child document |
| Web pages and text       | HTML, Markdown; plain text, code, JSON, XML, YAML         | Local                                              | `{ section }`, `{ fragment }`; none for text     |
| Archives and mailboxes   | ZIP, TAR, GZIP, mbox                                      | Local                                              | Each file inside is a child document             |

**Local** rows need no key and no network, and the command and the MCP server convert all of them but audio and video. **Hosted** rows upload the file and run only from code, when you pass the converter and name it. Other types fail with `unsupported_media`; AVIF converts only through hosted Mistral OCR. Pass `pages: "1-3,7"` to convert only some pages, slides or sheets. [docs/formats.md](docs/formats.md) gives each format's engine, metadata, warnings, licence and install size.

**Scans, screenshots and photos.** PDFs and images go to LiteParse, which runs Tesseract OCR in English with no option, no extra package and no download. Each block of text gets its position on the page, and a photo's Exif, IPTC and XMP data becomes metadata. A HEIC photo converts the same way once `libheif-js@1.23.7` is installed; without it the call fails with `unavailable` and says how to install it. For another language, pass a folder of Tesseract data: `ocr: { tessdataPath: "/path", language: "eng+deu" }`. A page or picture on which OCR finds no text gets a `no_text_found` warning. [docs/api.md](docs/api.md#ocr) has the details.

**Pictures, charts and figures.** OCR reads text; it does not say what a picture shows. `visionConverter` sends each image or PDF page to a vision model and returns the text plus one short line that describes each figure. [docs/recipes.md](docs/recipes.md#describe-charts-figures-and-photos) has the code.

## Audio and video

Speech is transcribed on your machine by a model that you add. This one is for English:

```sh
npm install @clockgrove/groveconvert sherpa-onnx-node@2.0.4
export FFMPEG=$(command -v ffmpeg)   # reads every type but WAV; install it from your system's packages
curl -fLO https://raw.githubusercontent.com/clockgrove/groveconvert/main/test/fixtures/speech/phoebe.wav
```

**Speech is taken to be English unless you choose another model.** The default, Parakeet v3, is meant for English and also transcribes 24 other European languages: Bulgarian, Croatian, Czech, Danish, Dutch, Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish and Ukrainian. For any other language, such as Japanese or Arabic, install `@huggingface/transformers@4.3.2` and name Whisper, a 2.99 GB download: `const speech = { model: "whisper-large-v3-turbo", modelsDir: "models" };`.

Without that, Parakeet writes wrong text for those languages. It usually adds the warning `language_unsupported`, but it can miss one, so check `warnings` and do not rely on it.

Save this as `transcribe.mjs`. It turns a recording into the same document as any other file, so `chunk`, `cite` and your search code need no change:

```js
import { readFile } from "node:fs/promises";
import { cite, convert } from "@clockgrove/groveconvert";
import {
  installSpeechModel,
  loadTranscriber,
  transcriptionConverter,
} from "@clockgrove/groveconvert/media";

const speech = { model: "parakeet-tdt-0.6b-v3", modelsDir: "models" };
await installSpeechModel(speech); // downloads 673 MB the first time, then does nothing
const transcriber = await loadTranscriber(speech);
const recordings = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });

const name = process.argv[2];
const doc = await convert(await readFile(name), {
  name,
  converters: [recordings],
  limits: { timeoutMs: 600_000 },
});
for (const s of doc.segments) {
  const anchors = doc.anchors.filter((a) => s.anchors.includes(a.id));
  console.log(cite(anchors), doc.markdown.slice(s.start, s.end));
}
```

```console
$ node transcribe.mjs phoebe.wav
00:00:00–00:00:04 Well, I don't wish to see it any more, observed Phoebe, turning away her eyes.
00:00:05–00:00:07 It is certainly very like the old portrait.
```

When you want only the words and their times, `transcribe` skips the document. Save this as `subtitles.mjs`, which writes an SRT file for a video or a recording:

```js
import { installSpeechModel, loadTranscriber, transcribe } from "@clockgrove/groveconvert/media";

const speech = { model: "parakeet-tdt-0.6b-v3", modelsDir: "models" };
await installSpeechModel(speech);
const transcriber = await loadTranscriber(speech);
const source = { path: process.argv[2] };
const { segments } = await transcribe(source, { transcriber, ffmpeg: process.env.FFMPEG });

const time = (s) => new Date(s * 1000).toISOString().slice(11, 23).replace(".", ",");
for (const [i, s] of segments.entries()) {
  console.log(`${i + 1}\n${time(s.startS)} --> ${time(s.endS)}\n${s.text}\n`);
}
```

```console
$ node subtitles.mjs phoebe.wav
1
00:00:00,518 --> 00:00:04,278
Well, I don't wish to see it any more, observed Phoebe, turning away her eyes.

2
00:00:05,062 --> 00:00:07,222
It is certainly very like the old portrait.
```

**What a video shows.** A transcript misses the slide that nobody reads aloud. `videoConverter` sends the video to a model that watches it, and returns each scene, its on-screen text and the speech, with times. [docs/hosted.md](docs/hosted.md#describe-a-video) has the code.

[docs/media.md](docs/media.md) compares the two, and shows how to trim silence, take frames from a video and plug in your own model.

**In the cloud instead.** `elevenLabsTranscriber` needs a key and no model, takes the same files, tells the speakers apart and costs $0.20 an hour. `assemblyAiTranscriber` and `deepgramTranscriber` need only a key too, and `openRouterTranscriber`, `vercelAiGatewayTranscriber` and `cloudflareAiGatewayTranscriber` need a key and a model you choose (the last also an account id). AssemblyAI, Deepgram, and through Cloudflare the models it does not host itself, were built from the documentation and not yet tried against the live service. In `transcribe.mjs`, replace the two lines that load the model with `const transcriber = elevenLabsTranscriber({ keyEnv: "ELEVENLABS_API_KEY" });` and add `converter: "transcription"` to the options. [docs/media.md](docs/media.md#transcribe-with-a-hosted-service) has the whole script, and [a wrapper for any other speech API](docs/media.md#use-your-own-transcriber) in about 40 lines.

## Example, start to finish

Install the package, and download a small workbook with two sheets and a scanned balance sheet:

```sh
npm install @clockgrove/groveconvert
curl -fLO https://raw.githubusercontent.com/clockgrove/groveconvert/main/test/fixtures/xlsx/budget.xlsx
curl -fLO https://raw.githubusercontent.com/clockgrove/groveconvert/main/benchmark/files/statement-scan.jpg
```

No install scripts and no native build. The default install is about 113.4 MB in 135 packages; most of it is LiteParse's prebuilt binary for your platform and the English OCR data. HEIC photos, an iPhone's default, need one more package, left out of the default install because its licence (LGPL-3.0) is not permissive and it adds 9.1 MB:

```sh
npm install libheif-js@1.23.7
```

### Find a word and cite it

Save this as `find.mjs`. It converts a file, finds a word in the Markdown, and says where in the file that word came from:

```js
import { readFile } from "node:fs/promises";
import { cite, convert } from "@clockgrove/groveconvert";

const [name, word] = process.argv.slice(2);
const doc = await convert(await readFile(name), { name });

const at = doc.markdown.indexOf(word);
const segment = doc.segments.find((s) => s.start <= at && at < s.end);
const anchors = doc.anchors.filter((a) => segment?.anchors.includes(a.id));

console.log(`"${word}" is at offset ${at} of the Markdown`);
console.log("anchors:", anchors);
console.log("cite as:", cite(anchors));
```

```console
$ node find.mjs budget.xlsx Rent
"Rent" is at offset 62 of the Markdown
anchors: [ { id: 'a1', sheet: 'Budget', range: 'B2:E4' } ]
cite as: Budget!B2:E4
```

The scan is a picture with no text layer. The same script reads it by OCR and gives the place of the table on the page, in points:

```console
$ node find.mjs statement-scan.jpg Goodwill
"Goodwill" is at offset 334 of the Markdown
anchors: [ { id: 'a3', page: 1, bbox: [ 67.68, 146.3, 328.08, 335.88 ] } ]
cite as: page 1
```

For a slide deck the anchors are slides; for captions and for audio and video transcripts, time ranges.

### What `convert` returns

`--json` prints the same document that `convert` returns. This is all of it, with line breaks added for reading:

```sh
npx groveconvert budget.xlsx --json
```

```json
{
  "markdown": "## Budget\n\n| Item | Amount | Due | Paid |\n| - | - | - | - |\n| Rent | 1200.5 | 2024-01-01 | TRUE |\n| Food | 300 | 2024-02-01 | FALSE |\n\n## Notes\n\n| Note |\n| - |\n| Reviewed |\n",
  "metadata": {
    "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "title": "Budget & plan",
    "properties": { "sheets": ["Budget", "Notes"] }
  },
  "anchors": [
    { "id": "a1", "sheet": "Budget", "range": "B2:E4" },
    { "id": "a2", "sheet": "Notes", "range": "A1:A2" }
  ],
  "segments": [
    { "start": 0, "end": 133, "anchors": ["a1"] },
    { "start": 135, "end": 172, "anchors": ["a2"] }
  ],
  "assets": [],
  "warnings": [],
  "producer": {
    "name": "@clockgrove/groveconvert",
    "version": "1.9.0",
    "converter": "xlsx@4",
    "leavesMachine": false
  }
}
```

Each entry in `segments` ties a range of `markdown` to the `anchors` it came from. `assets` lists embedded images and files, and an email also has `children`, one document per attachment. The package exports this format as TypeScript types and as a JSON Schema, `canonicalDocumentSchema`. [docs/format.md](docs/format.md) explains every field, and [docs/recipes.md](docs/recipes.md#validate-a-document) shows how to validate a document.

## Chunk for search, and cite

`chunk(doc, { maxChars: 2000 })` splits a document and its attachments into pieces for a search index, or sizes them with your own token counter. Each piece keeps its `headings` and `anchors`, and never crosses a page, slide, sheet or section. `cite(chunk.anchors)` writes its place for a person, such as `page 4` or `Budget!B2:E4`, and `outline(doc)` lists the headings of a long file. [docs/recipes.md](docs/recipes.md#chunk-a-document-for-search) has examples.

## Web pages by address

`convert` never fetches anything: pass it a page's HTML. To start from an address, `@clockgrove/groveconvert/capture` has [Context.dev](https://docs.context.dev) open the page, run its scripts and send back the HTML and, if you ask, a picture:

```js
import { convert } from "@clockgrove/groveconvert";
import { contextDevCapture } from "@clockgrove/groveconvert/capture";

const pages = contextDevCapture({ keyEnv: "CONTEXT_API_KEY" }); // the variable that holds your key
const page = await pages.capture("https://example.com", { picture: "page" });
const doc = await convert(page.bytes, { hints: page.hints });
```

The address leaves your machine and each call can cost money. A PDF or image at the address comes back as the original file, and the same `convert` call reads it. [docs/capture.md](docs/capture.md) covers options, cost and errors.

## Local or hosted

Everything but describing pictures and videos can run on your machine. Ten hosted converters plug into the same call and return the same document format: for pictures and charts, for transcription in the cloud, and for a service's own OCR and layout. For documents, [Context.dev](https://docs.context.dev/parse/overview), for example, takes PDFs and Office files, needs only a key, and reads scans with columns and tables well. [Sign up with our referral link](https://link.context.dev/kirk-marple) for 10% off for a year. We earn 10% of what you pay in that year.

```sh
npm install context.dev@3.44.1
export CONTEXT_API_KEY=your-key
```

Save this as `compare.mjs`. It converts one file both ways:

```js
import { readFile } from "node:fs/promises";
import { contextDevConverter, convert } from "@clockgrove/groveconvert";

const bytes = await readFile("report.pdf");
const context = contextDevConverter({ keyEnv: "CONTEXT_API_KEY" });

const local = await convert(bytes);
const hosted = await convert(bytes, { converters: [context], converter: "context-dev" });

for (const doc of [local, hosted]) {
  console.log(doc.producer.converter, "left the machine:", doc.producer.leavesMachine);
  console.log(doc.markdown);
}
```

|                | Local (default)                      | Context.dev                   |
| -------------- | ------------------------------------ | ----------------------------- |
| File goes to   | Nowhere                              | Context.dev, under its terms  |
| Needs          | Nothing more                         | An account, a key and its SDK |
| Reads          | Every local type in the table above  | PDF, DOCX, PPTX, XLSX         |
| OCR            | Tesseract, English by default        | The service's own, for PDFs   |
| Source anchors | Page and position, slide, cells      | None                          |
| Better at      | Digital files, and citing the source | Scans with columns or tables  |

A hosted converter runs only when you name it. Choose by the job: a vision model for pictures and charts; a model that watches a video, for its scenes and on-screen text; ElevenLabs, AssemblyAI, Deepgram, OpenRouter, the Vercel AI Gateway, the Cloudflare AI Gateway or Azure Content Understanding for audio and video in the cloud; Mistral OCR, Azure Document Intelligence, Google Document AI, Amazon Textract or Reducto for scans with page anchors; Context.dev or Jina Reader for whole PDFs and Office files. [docs/hosted.md](docs/hosted.md#choose-by-the-job) compares them and covers keys, retention, prices and caching.

## Untrusted input

Every conversion runs in a worker thread. By default it is bounded to 100 MiB of input, 512 MiB after inflating a zip container, 10,000 pages, 60 seconds and a 1024 MiB heap; pass `limits` to change any bound for one call. Running out of memory or time ends the worker, not your process. Encrypted files, zip entries with `..` paths and SVGs that reference outside files are refused before any parser runs. Macros and scripts never run, and external references are never fetched. [docs/api.md](docs/api.md#limits) says how each limit applies.

## Agent skills

`npx skills add clockgrove/groveconvert` installs three skills, in the open `SKILL.md` format, for an agent that writes code with this package:

- [groveconvert](skills/groveconvert/SKILL.md): convert files, act on warnings and errors, chunk and cite.
- [groveconvert-hosted](skills/groveconvert-hosted/SKILL.md): choose and call a hosted service, with consent, retention, cost and cache.
- [groveconvert-custom-converter](skills/groveconvert-custom-converter/SKILL.md): write and check your own converter.

The npm package carries the same folder, so the skills in `node_modules/@clockgrove/groveconvert/skills` match your version.

## Docs

- [docs/cli.md](docs/cli.md): the command and the MCP server.
- [docs/api.md](docs/api.md): `convert`, `estimate`, every option, limit and [error](docs/api.md#errors); [`available()` and `describe()`](docs/api.md#available-and-describe) say what can run on this machine.
- [docs/formats.md](docs/formats.md): each format's engine, anchors, metadata, warnings, licence and size.
- [docs/format.md](docs/format.md): every field of the document, and its JSON Schema.
- [docs/media.md](docs/media.md): audio and video, on your machine or in the cloud: speech models, subtitles, decoding, frames, your own speech service.
- [docs/capture.md](docs/capture.md): a web page by its address, with a picture.
- [docs/hosted.md](docs/hosted.md): the hosted converters, by job: pictures, scans, audio and video.
- [docs/recipes.md](docs/recipes.md): transcripts, photos, charts, streams, validation, search, assets, [your own converter](docs/recipes.md#add-your-own-converter), [a hosted service of your choice](docs/recipes.md#wrap-a-hosted-service).

## Built on

GroveConvert picks an engine for each format and turns its output into one document with anchors. These projects do the reading: [LiteParse](https://github.com/run-llama/liteparse) by LlamaIndex with [Tesseract](https://github.com/tesseract-ocr/tesseract) (PDF layout, images and OCR); [anydoc](https://github.com/firecrawl/anydoc) and [pdf-inspector](https://github.com/firecrawl/pdf-inspector) by Firecrawl (Office files, and the `pdf` converter); [read-excel-file](https://www.npmjs.com/package/read-excel-file) and [Papa Parse](https://www.papaparse.com) (XLSX and CSV); [unified](https://unifiedjs.com)'s mdast and hast tools (Markdown and HTML); Mozilla's [Readability](https://github.com/mozilla/readability) (the article of a web page); [postal-mime](https://github.com/postalsys/postal-mime) and [msgreader](https://github.com/HiraokaHyperTools/msgreader) (email); [media-captions](https://github.com/vidstack/media-captions) (captions); and [exifr](https://www.npmjs.com/package/exifr) (photo metadata). The speech models you can add run on [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) and [Transformers.js](https://github.com/huggingface/transformers.js), and [FFmpeg](https://ffmpeg.org) decodes media. [docs/formats.md](docs/formats.md#licences-and-install-sizes) lists the licence of each.

## Version and license

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Stable: the public API and the document format change only in a major version. Node 26 or later, ESM. [MIT](LICENSE).
