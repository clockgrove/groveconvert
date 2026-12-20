# GroveConvert

Turns any file into canonical markdown and metadata for search and agents: local converters first, tools on your PATH and hosted OCR only when you name them. Published as `@clockgrove/groveconvert`.

## Commands

- `corepack pnpm install --frozen-lockfile`
- `corepack pnpm check`: Biome lint and format check, then `tsc --noEmit`.
- `corepack pnpm test`: the Node test runner over `test/**/*.test.ts`.

## Rules

- GroveConvert serves any app. Code, tests and docs never name a caller.
- Its output is the canonical document format whose contract and JSON Schema GroveIndex publishes; GroveConvert depends on no Grove package.
- The default install is pure JavaScript with permissive licences: no native build, no install scripts, no GPL or AGPL code. External tools (Pandoc, LibreOffice, MarkItDown, Docling) run as separate programs with a fixed argv, never a shell.
- A converter that sends content off the machine runs only when the caller names it, with its key from a named environment variable.
- Input is untrusted: limits on bytes, pages and inflated size; no macros, scripts or external references; conversion runs with a timeout.
- Every issue goes through `pendulum file-issue` with a native type and one priority label; every pull request closes one (`Fixes #N`).
- Docs state what holds now.
