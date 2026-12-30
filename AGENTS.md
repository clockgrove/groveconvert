# GroveConvert

Converts files to canonical markdown and metadata for search and agents. Published as `@clockgrove/groveconvert`. Entry points: `convert` (`src/convert.ts`), the converters (`src/converters/`), the command (`src/cli.ts`) and its MCP server (`src/mcp.ts`), the format's types (`src/document.ts`) and JSON Schema (`src/schema.ts`). User docs: `README.md`, `docs/api.md`, `docs/formats.md`, `docs/format.md`, `docs/hosted.md` with a page for each service in `docs/hosted/`, `docs/recipes.md`, `docs/cli.md`. Agent skills for users of the package: `skills/`.

## Commands

- `corepack pnpm install --frozen-lockfile`
- `corepack pnpm check`: Biome lint and format check, then `tsc --noEmit`.
- `corepack pnpm test`: runs unit tests, as in the merge queue. Pull request CI also runs changed long test files. Name files to run only those, for example `corepack pnpm test test/long/plain.test.ts --test-name-pattern "read text"`.
- `corepack pnpm test:all` runs every `test/**/*.test.ts`, including long integration tests under `test/long/`, as in daily and manual CI and releases.
- `corepack pnpm benchmark`: score the converters against known-correct text; see `CONTRIBUTING.md`.
- `corepack pnpm fidelity`: score them on independently written documents, which it downloads; see `fidelity/README.md`.
- `corepack pnpm build`: compile `src/` to `dist/`, the files npm ships.
- Before a release that changes `skills/`, run the [skill evaluations](evals/README.md) with your signed-in Claude Code.

## Rules

- GroveConvert serves any app. Code, tests and docs never name a caller.
- GroveConvert owns its output, the canonical document format, and publishes its types and JSON Schema (`src/document.ts`, `src/schema.ts`); it depends on no Grove package.
- The default install is the full local baseline, one engine per job, with permissive licences: no install scripts, no native build (prebuilt binaries from a dependency, such as LiteParse's, are allowed), no GPL or AGPL code. External tools (Pandoc, LibreOffice, MarkItDown, Docling) run as separate programs with a fixed argv, never a shell.
- A converter that sends content off the machine runs only when the caller names it, with its key from a named environment variable.
- Input is untrusted: limits on bytes, pages and inflated size; no macros, scripts or external references; conversion runs with a timeout.
- A feature offered through one AI gateway is offered through all three: Vercel, OpenRouter and Cloudflare.
- Every issue goes through `pendulum file-issue` with a native type, one priority label and `--labels pendulum:objective,pendulum:draft`; only a very small fix goes without those two. Whoever files one starts it with `pendulum start` in the same turn, or says in its first line what it waits for. Objectives run in the local loop, `pendulum serve`. Every pull request closes an issue (`Fixes #N`).
- Docs state what holds now. A change to the API, a converter's output, the types or the schema updates the matching doc, the skills in `skills/` and their examples in the same pull request.
- A change adds no entry to a file that unrelated changes also add to when the item can carry it itself. A list that must exist is sorted and checked against what it lists.
