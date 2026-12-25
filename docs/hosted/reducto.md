# Reducto Parse

```sh
npm install reductoai@0.22.0
```

```ts
reductoConverter(options: ReductoOptions): Converter
```

Pass `keyEnv` and `retention: "provider-terms"` to accept your Reducto account's retention terms. Any other retention value or omission fails at construction with `invalid_input`. The optional `fetch` lets you supply the HTTP transport, for example to replay responses in tests.

Name `converter: "reducto"` to send a PDF. The estimate counts two calls, one upload and one Parse request. Downloading a result or individual figure crops can require additional requests.

Blocks appear in chunk order, including Markdown tables. A chunk without blocks contributes its own Markdown. Block anchors use 1-based `page` and normalized `bbox` coordinates `[left, top, right, bottom]`, measured from the top left as fractions of page width and height. Figure crops become assets.

Each crop download is capped at the larger of 100 MiB and `maxBytes`. A missing crop or one that exceeds this cap produces an `image_missing` warning. With `assets: true`, a downloaded crop that exceeds the [asset limits](../api.md#limits) stays listed in `document.assets`. Its bytes are omitted from the map and the document gets an `asset_over_limit` warning.

## At a glance

`reductoConverter`, id `reducto`.

- **Media types:** `application/pdf`.
- **Sends:** The PDF. To: Reducto Parse.
- **Retention:** Pass `retention: "provider-terms"` to accept your Reducto account's terms.
- **Package:** `reductoai@0.22.0`, Apache-2.0. Install size: unmeasured.
- **Price:** `"unknown"`.

## Public declarations

```ts
export type ReductoOptions = HostedOptions;

export declare function reductoConverter(options: ReductoOptions): Converter;
```
