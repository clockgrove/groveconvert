# Mistral OCR

```sh
npm install @mistralai/mistralai@4.2.0
```

```ts
mistralOcrConverter(options: MistralOcrOptions): Converter
```

| Option            | Meaning                                                                    |
| ----------------- | -------------------------------------------------------------------------- |
| `keyEnv`, `fetch` | [As for every hosted converter](../hosted.md#keys-retention-and-failures). |
| `retention`       | Required to be `"provider-terms"`; see below.                              |
| `model`           | OCR model; default `"mistral-ocr-latest"`.                                 |
| `id`              | Converter id; default `"mistral-ocr"`.                                     |
| `serverURL`       | API base URL; default the SDK's.                                           |

It accepts PDF, PNG, JPEG, WebP and AVIF, in one request (`calls: 1`). Each page's Markdown is one `{ page }` anchor, 1-based. Images the service finds become assets, anchored on their page with a `bbox` in PDF points when the service gives a position; the bytes come back with `assets: true`. An image that came without bytes gives `image_missing`. An image over the [asset limits](../api.md#limits) stays listed and linked in Markdown. Only with `assets: true` does it give an `asset_over_limit` warning whose `asset` is the image id. Its bytes are omitted from the map. Pages past `maxPages` are dropped.

The file goes to the Mistral API. How long Mistral keeps it follows the terms of your Mistral account; its API has no per-request retention flag, so the converter cannot ask for zero data retention. It therefore requires `retention: "provider-terms"`; without it, or with `"zero"`, construction fails with `invalid_input` naming the option.

## At a glance

`mistralOcrConverter`, id `mistral-ocr`.

- **Media types:** `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/avif`.
- **Sends:** The file (PDF, PNG, JPEG, WebP, AVIF). To: The Mistral API; model `mistral-ocr-latest` by default.
- **Retention:** Your Mistral account's terms. The API has no per-request flag, so you pass `retention: "provider-terms"`.
- **Package:** `@mistralai/mistralai@4.2.0`, Apache-2.0. Install size: 44.0 MB.
- **Price:** By `model`, whatever the converter's `id`: $0.004 per page ($4 per 1,000 pages, OCR 4.1) for `mistral-ocr-latest`, `mistral-ocr-4-1` and `mistral-ocr-4`; from https://docs.mistral.ai/inference/pricing, read 2026-12-20. Any other model is `"unknown"`.

## Public declarations

```ts
export interface MistralOcrOptions extends HostedOptions {
  model?: string;
  id?: string;
  serverURL?: string;
}

export declare function mistralOcrConverter(options: MistralOcrOptions): Converter;
```
