# Google Document AI and Amazon Textract

Install the SDK for the service you use.

```sh
npm install @google-cloud/documentai@10.4.1
npm install @aws-sdk/client-textract@3.1194.0
```

Both converters accept PDF, PNG and JPEG. Each sends the whole file in one synchronous request and requires `retention: "provider-terms"`. Provider size and page limits apply. Use a single-page PDF for Textract. Both support optional `fetch` and `id` overrides. Neither SDK searches for credentials.

`googleDocumentAiConverter(options: GoogleDocumentAiOptions)` defaults to the id `google-document-ai`. Set `processor` to the resource name of a Layout Parser processor, optionally ending in `/processorVersions/VERSION`. Its location selects the regional endpoint. Put a current OAuth access token in the variable named by `keyEnv`. The converter does not refresh it.

```ts
import { readFile } from "node:fs/promises";
import { convert, googleDocumentAiConverter } from "@clockgrove/groveconvert";

const google = googleDocumentAiConverter({
  processor: "projects/PROJECT/locations/us/processors/PROCESSOR",
  keyEnv: "DOCUMENT_AI_TOKEN",
  retention: "provider-terms",
});
const doc = await convert(await readFile("scan.pdf"), {
  converters: [google],
  converter: google.id,
});
```

`textractConverter(options: TextractOptions)` defaults to the id `textract`. It calls `AnalyzeDocument` with `LAYOUT` and `TABLES` in the specified AWS `region`. Name the access key ID and secret access key variables. Include `sessionTokenEnv` for temporary credentials and omit it for long-lived keys.

```ts
import { readFile } from "node:fs/promises";
import { convert, textractConverter } from "@clockgrove/groveconvert";

const aws = textractConverter({
  region: "us-west-2",
  accessKeyIdEnv: "TEXTRACT_ACCESS_KEY_ID",
  secretAccessKeyEnv: "TEXTRACT_SECRET_ACCESS_KEY",
  sessionTokenEnv: "TEXTRACT_SESSION_TOKEN",
  retention: "provider-terms",
});
const doc = await convert(await readFile("scan.pdf"), { converters: [aws], converter: aws.id });
```

What they return:

- **Markdown** includes headings, paragraphs and GFM tables in layout order.
  - Google preserves heading levels 1–5, image OCR text and table captions. A `heading-3` block containing “Sales” becomes `### Sales`. Spanning cells leave covered positions blank, with column spans capped at 64.
  - Textract matches layout tables to structured tables by shared blocks, then by the greatest bounding box overlap on the same page. Unmatched layout tables retain their text. Each list item has its own anchor.
- **Anchors** identify each text block or table by its starting page and bounding box when available. See [coordinate units](../format.md#anchors).
- **Metadata** includes `pageCount` when known. Neither converter returns assets or warnings.

## Google Document AI at a glance

`googleDocumentAiConverter`, id `google-document-ai`.

- **Media types:** `application/pdf`, `image/png`, `image/jpeg`.
- **Sends:** The file (PDF, PNG, JPEG). To: Google Document AI Layout Parser.
- **Retention:** Pass `retention: "provider-terms"` to accept your Google Cloud terms.
- **Package:** `@google-cloud/documentai@10.4.1`, Apache-2.0. Install size: unmeasured.
- **Price:** `"unknown"` ([Google Document AI pricing](https://cloud.google.com/document-ai/pricing)).

## Amazon Textract at a glance

`textractConverter`, id `textract`.

- **Media types:** `application/pdf`, `image/png`, `image/jpeg`.
- **Sends:** The file (single-page PDF, PNG, JPEG). To: Amazon Textract AnalyzeDocument with layout and tables.
- **Retention:** Pass `retention: "provider-terms"` to accept your AWS terms.
- **Package:** `@aws-sdk/client-textract@3.1194.0`, Apache-2.0. Install size: unmeasured.
- **Price:** `"unknown"` ([Amazon Textract pricing](https://aws.amazon.com/textract/pricing/)).

## Public declarations

```ts
export interface GoogleDocumentAiOptions extends HostedOptions {
  processor: string;
  id?: string;
}

export declare function googleDocumentAiConverter(options: GoogleDocumentAiOptions): Converter;

export interface TextractOptions extends Omit<HostedOptions, "keyEnv"> {
  region: string;
  accessKeyIdEnv: string;
  secretAccessKeyEnv: string;
  sessionTokenEnv?: string;
  id?: string;
}

export declare function textractConverter(options: TextractOptions): Converter;
```
