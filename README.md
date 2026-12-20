# GroveConvert

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

GroveConvert turns a file into one JSON document: its text as Markdown, its metadata, and anchors that tie each range of that Markdown to a page, section, time range, cell range, slide or HTML fragment in the source. Search indexes, retrieval pipelines and agent tools read that one shape for every format, and can cite the exact place behind a hit.

- **Local.** Every built-in converter runs in this process, in pure JavaScript and WebAssembly. Nothing goes over the network.
- **Bounded.** Each conversion runs in a worker thread with limits on bytes, pages, inflated size, memory and time.
- **Checkable.** The output has TypeScript types and a JSON Schema.

**Status:** 0.x, pre-1.0. The API and format may change in any 0.x release.

## Install

Requires Node 26 or later, because Node 24's V8 cannot compile the PDF engine. The package is ESM.

```sh
npm install @clockgrove/groveconvert
```

Pure JavaScript and WebAssembly: no native code and no install scripts. The default install is about 30.2 MB in 131 packages. A test measures this from the packed tarball.

## Quick start

Save this as `notes.md`:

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

Save this as `convert.mjs`:

```js
import { readFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";

const name = process.argv[2];
const doc = await convert(await readFile(name), { name });

console.log(doc.metadata);
const byId = new Map(doc.anchors.map((a) => [a.id, a]));
for (const s of doc.segments) {
  const where = s.anchors.map((id) => byId.get(id));
  console.log(where, JSON.stringify(doc.markdown.slice(s.start, s.end)));
}
```

Run it:

```console
$ node convert.mjs notes.md
{
  mediaType: 'text/markdown',
  title: 'Release notes',
  authors: [ 'Ada Lovelace' ]
}
[ { id: 'a1', section: 'Install' } ] "# Install\n\nRun `npm install`."
[ { id: 'a2', section: 'Usage' } ] "# Usage\n\nCall `convert()` on the file's bytes."
```

The frontmatter became metadata. Each segment is a range of the Markdown with the anchors it came from. Point the same script at a PDF and the anchors are pages; at a spreadsheet, sheets and cell ranges.

## Formats

The type comes from the file's bytes. The file name only tells text formats apart.

| Format                     | Anchors                                      |
| -------------------------- | -------------------------------------------- |
| PDF                        | `{ page }`                                   |
| DOCX, DOCM, ODT, RTF, EPUB | `{ section }`                                |
| PPTX, PPTM, ODP            | `{ slide }`                                  |
| XLSX, XLSM, XLSB, ODS      | `{ sheet, range }`                           |
| CSV, TSV                   | `{ sheet, range }`                           |
| HTML                       | `{ section }`, `{ fragment }`                |
| Markdown                   | `{ section }`                                |
| EML, MSG                   | `{ section }`; attachments become `children` |
| WebVTT, SRT                | `{ startS, endS }`                           |

Legacy binary Office files (`.doc`, `.xls`, `.ppt`), plain text and every other type fail with `unsupported_media`. [docs/formats.md](docs/formats.md) lists each format's metadata and warnings.

## Errors

`convert` and `estimate` throw `ConvertError`, with a `code` and a `details` object:

| Code                | When                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `unsupported_media` | No converter handles the detected type                                                                             |
| `input_refused`     | The input is encrypted, unsafe, or passes a limit, or a `limits` value is invalid; `details.limit` names the limit |
| `convert_failed`    | The parser failed on malformed input                                                                               |
| `converter_missing` | The converter named in `converter` is not registered or does not accept the type                                   |
| `unavailable`       | The converter cannot run here                                                                                      |
| `hosted_not_named`  | Only a converter that leaves the machine handles the type, and you did not name it                                 |

A sheet, slide or attachment that fails does not fail the call. It becomes an entry in `warnings`.

## Docs

| Doc                                | Read it to                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| [docs/api.md](docs/api.md)         | Look up `convert`, `estimate`, every option and limit with its default, errors and the worker. |
| [docs/formats.md](docs/formats.md) | See how each format is detected, and the anchors, metadata and warnings it produces.           |
| [docs/format.md](docs/format.md)   | Look up every field of the canonical document and what its JSON Schema checks.                 |
| [docs/recipes.md](docs/recipes.md) | Handle errors, convert streams, validate output, cite a hit, add your own converter.           |

## Real-world corpus

`corpus/manifest.json` lists real files from open projects, each pinned to a commit with its open licence, sha256 and size, plus what converting it must produce. `pnpm corpus` downloads the files on demand into a cache outside the repository (`GROVECONVERT_CORPUS_CACHE`, else `$XDG_CACHE_HOME/groveconvert/corpus`, else `~/.cache/groveconvert/corpus`), verifies each sha256, converts each locally and checks it against its expectation: no crash or hang, valid against the JSON Schema, expected text and phrases, anchors inside the document, or the expected typed error. It lists every file that misses with the reason. `--timeout <ms>` sets the default time limit (a file's own `timeoutMs` wins) and `--only <id>` (repeatable) runs chosen files. Exit code 0 means every file met its expectation, 1 that some missed, 2 a bad manifest, argument or cache directory. The release suite runs it; per-change CI does not.

```sh
corepack pnpm corpus
```

## License

MIT. See [LICENSE](LICENSE).
