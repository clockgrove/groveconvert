# Contributing to GroveConvert

For 0.x releases, GroveConvert does not accept pull requests from outside contributors. Issues are welcome, and so are private security reports ([SECURITY.md](SECURITY.md)).

GroveConvert is licensed under the [MIT License](LICENSE). Contributions are accepted under the MIT License: by opening a pull request you agree that your contribution is licensed under it, and you confirm that you have the right to license it so.

Read [AGENTS.md](AGENTS.md) for the repository rules; they apply to human and agent contributors alike.

## Versioning

Starting with 1.0.0, follow semantic versioning. Changes to the public API or canonical document format require a major release. Keep both stable in minor and patch releases across 1.x and each later major version.

## Issues

Search the existing issues first. Each issue has a native type (`Feature`, `Task` or `Bug`) and exactly one priority label: `P0`, `P1` or `P2`.

## Pull requests

- Reference the issue the pull request resolves, for example `Fixes #123`, and keep it to that one outcome.
- Run `corepack pnpm check` and `corepack pnpm test`, and report the commands you ran and their results.
- Never include credentials, secrets, personal data or private source in an issue, a pull request or a commit.

## Real-world corpus

`corpus/manifest.json` lists real files from open projects, each pinned to a commit with its open licence, sha256 and size, plus what converting it must produce. `corepack pnpm corpus` downloads the files on demand into a cache outside the repository (`GROVECONVERT_CORPUS_CACHE`, else `$XDG_CACHE_HOME/groveconvert/corpus`, else `~/.cache/groveconvert/corpus`), verifies each sha256, converts each locally and checks it against its expectation: no crash or hang, valid against the JSON Schema, expected text and phrases, anchors inside the document, or the expected typed error. Scanned PDFs and images of printed text expect the words OCR reads from them. It lists every file that misses with the reason. `--timeout <ms>` sets the default time limit (a file's own `timeoutMs` wins) and `--only <id>` (repeatable) runs chosen files. Exit code 0 means every file met its expectation, 1 that some missed, 2 a bad manifest, argument or cache directory. The release suite runs it; per-change CI does not.

## Security

Report a suspected vulnerability privately, as [SECURITY.md](SECURITY.md) describes, never in a public issue or pull request.
