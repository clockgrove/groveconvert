# Contributing to GroveConvert

Issues and pull requests are welcome, and so are private security reports ([SECURITY.md](SECURITY.md)). Open an issue before a large change, so we can agree on it first.

GroveConvert is licensed under the [MIT License](LICENSE). Contributions are accepted under the MIT License: by opening a pull request you agree that your contribution is licensed under it, and you confirm that you have the right to license it so.

Read [AGENTS.md](AGENTS.md) for the repository rules; they apply to human and agent contributors alike.

## Versioning

Follow semantic versioning. Changes to the public API or canonical document format require a major release. Keep both stable in minor and patch releases.

## Issues

Search the existing issues first. Each issue has a native type (`Feature`, `Task` or `Bug`) and exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the issue the pull request resolves, for example `Fixes #123`, and keep it to that one outcome.
- Run `corepack pnpm check` and `corepack pnpm test`, and report the commands you ran and their results.
- Never include credentials, secrets, personal data or private source in an issue, a pull request or a commit.

## Tests

`corepack pnpm test` runs the unit tests. Put long integration tests in `test/long/` and keep quick cases in separate files elsewhere under `test/`. Name files to run just those tests, for example `corepack pnpm test test/plain.test.ts test/long/plain.test.ts`.

The merge queue runs unit tests. On a pull request, the required `ci` check also runs each long test file the change adds or edits. Daily and manual CI, the release suite on every operating system and the release workflow run all tests with `corepack pnpm test:all`.

## Real-world corpus

`corpus/manifest.json` lists real files from open projects, each pinned to a commit with its open licence, sha256 and size, plus what converting it must produce. `corepack pnpm corpus` downloads the files on demand into a cache outside the repository (`GROVECONVERT_CORPUS_CACHE`, else `$XDG_CACHE_HOME/groveconvert/corpus`, else `~/.cache/groveconvert/corpus`), verifies each sha256, converts each locally and checks it against its expectation: no crash or hang, valid against the JSON Schema, expected text and phrases, anchors inside the document, or the expected typed error. Scanned PDFs and images of printed text expect the words OCR reads from them. It lists every file that misses with the reason. `--timeout <ms>` sets the default time limit (a file's own `timeoutMs` wins) and `--only <id>` (repeatable) runs chosen files. Exit code 0 means every file met its expectation, 1 that some missed, 2 a bad manifest, argument or cache directory. The release suite runs it; per-change CI does not.

## Benchmark

`corepack pnpm benchmark` measures how well the converters read. `benchmark/files/` holds invoices, a policy, a two-column paper, financial tables, scans, workbooks, slides and an email, written from `benchmark/cases.ts`, so their correct text, tables and positions are known. Each file gets six scores: words kept (`text`), words not invented (`clean`), reading order (`order`), numbers exact to the digit, with an exponent kept apart from its base so that 10⁶ is not 106 (`numbers`), neighbouring table cells (`tables`) and citations to the right page, sheet, slide or section (`cites`).

- With no argument it runs the default converter for each type and exits with 1 when a score is more than 0.02 below `benchmark/baseline.json`. `corepack pnpm test:all` makes the same check. After a change that raises scores, run it with `--update` and commit the baseline.
- `--converter <id>` (repeatable) runs one converter on the files it accepts, to compare it with others: `liteparse`, `pdf` or a hosted id. `--json` prints the results as JSON.
- A hosted converter only prints what it would upload and the estimated price, unless you add `--upload`. The files hold no real data. Keys come from the environment variables that `benchmark/converters.ts` names.
- To add a document, add a case and run `node benchmark/generate.ts`, which needs LibreOffice, Chromium and ImageMagick.

## Fidelity on real-world documents

`corepack pnpm fidelity` scores chosen corpus documents against reference answers checked by hand: passages in order, exact values in context, and citations. It downloads, so neither `corepack pnpm test` nor CI runs it. [fidelity/README.md](fidelity/README.md) says how to run it, review a baseline change and add a document; [fidelity/RESULTS.md](fidelity/RESULTS.md) has the results.

## Security

Report a suspected vulnerability privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue or pull request.
