# Context.dev and Jina Reader

```sh
npm install context.dev@3.44.1   # for contextDevConverter
```

Jina Reader needs no extra package. Set the selected service's key in the named environment variable. Only the selected service receives the PDF. The same example works with DOCX, PPTX and XLSX files. Both services use their own retention terms.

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

```ts
contextDevConverter(options: ContextDevOptions): Converter
jinaReaderConverter(options: JinaReaderOptions): Converter
```

Both accept PDF, DOCX, PPTX and XLSX uploads and take `HostedOptions` plus an optional `id` (default `"context-dev"` or `"jina-reader"`, respectively). Only `keyEnv` is required. Both default to `retention: "provider-terms"` and reject `"zero"` at construction with `invalid_input`. Each estimates one request at an unknown price and counts PDF pages locally. For Office files, both report `pages: 1` and `pagesExact: false`. A cache miss uploads the entire file in one POST.

- Run `npm install context.dev@3.44.1` for [Context.dev Parse](https://docs.context.dev/parse/overview). The SDK sends raw bytes with the detected file extension and enables OCR only for PDFs. Its [ParseHandleResponse](https://unpkg.com/context.dev@3.44.1/resources/parse.d.ts) specifies GitHub Flavored Markdown in `markdown`. The response's `type` becomes `metadata.properties.type`.
- [Jina Reader](https://r.jina.ai/docs) uses the runtime's `fetch` without an SDK. It posts a base64 PDF in the JSON field `pdf` or Office bytes in the multipart field `file` to `https://r.jina.ai/`. It accepts no URL. [Reader’s upload guide](https://github.com/jina-ai/reader/blob/main/cookbooks.md#pdf-and-office-files) describes its server-side use of LibreOffice for Office files. GroveConvert reads Markdown from `data.content`. Nonempty `data.title` and `data.description` become `metadata.title` and `metadata.properties.description`.

Both return whole-document Markdown without page anchors or extracted assets. Tables depend on the Markdown the service returns. Context.dev enables OCR only for PDFs and maps the response type to `metadata.properties.type`. Jina Reader supplies `metadata.title` and `metadata.properties.description` when present and nonempty. Both default to provider terms and cache non-deterministic results.

## Context.dev at a glance

`contextDevConverter`, id `context-dev`.

- **Media types:** `application/pdf`, `…wordprocessingml.document`, `…presentationml.presentation`, `…spreadsheetml.sheet`.
- **Sends:** PDF (OCR), DOCX, PPTX or XLSX bytes. To: Context.dev Parse.
- **Retention:** Defaults to `"provider-terms"`. Zero retention is unavailable.
- **Package:** `context.dev@3.44.1`, MIT. Install size: unmeasured.
- **Price, `context-dev`:** `"unknown"` per page.
- **Price, `context-dev-capture`:** `"unknown"` per page; [capture.md](../capture.md#what-it-costs) says what our tests used ([Context.dev pricing](https://www.context.dev/pricing)).

## Jina Reader at a glance

`jinaReaderConverter`, id `jina-reader`.

- **Media types:** `application/pdf`, `…wordprocessingml.document`, `…presentationml.presentation`, `…spreadsheetml.sheet`.
- **Sends:** Base64 PDF in JSON or multipart DOCX, PPTX or XLSX. To: Jina Reader.
- **Retention:** Defaults to `"provider-terms"`. Zero retention is unavailable.
- **Package:** Runtime `fetch`, —. Install size: no extra package.
- **Price:** `"unknown"` per page.

## Public declarations

```ts
export interface ContextDevOptions extends HostedOptions {
  id?: string;
}

export declare function contextDevConverter(options: ContextDevOptions): Converter;

export interface JinaReaderOptions extends HostedOptions {
  id?: string;
}

export declare function jinaReaderConverter(options: JinaReaderOptions): Converter;
```
