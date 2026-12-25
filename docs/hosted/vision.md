# Vision models

```sh
npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109
```

```ts
visionConverter(options: VisionOptions): Converter
```

| Option            | Meaning                                                                                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`, `fetch` | [As for every hosted converter](../hosted.md#keys-retention-and-failures).                                                                                                                                                                                                |
| `route`           | Required. `"vercel-ai-gateway"` (`https://ai-gateway.vercel.sh/v1`), `"openrouter"` (`https://openrouter.ai/api/v1`) or `"cloudflare-ai-gateway"` (`https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1`).                                                    |
| `accountId`       | Required for `"cloudflare-ai-gateway"`: the 32-character hexadecimal Cloudflare account id. A missing or malformed one fails at construction with `invalid_input` and `details.option: "accountId"`, as does one given on another route. It is not part of the cache key. |
| `model`           | Required. The model id as the route names it. The model is yours to choose; none is built in.                                                                                                                                                                             |
| `id`              | Converter id; default `"vision"`.                                                                                                                                                                                                                                         |
| `dpi`             | Resolution of rendered pages; default 150.                                                                                                                                                                                                                                |

It accepts PDF, PNG, JPEG, WebP and GIF. Each reply is Markdown, anchored by page. The prompt asks for an italic description line only for a figure on the page (a chart, diagram, photograph or drawing), and for no line when there is none.

Each PDF page is rendered to an image and sent alone, which uses LiteParse (`@llamaindex/liteparse`, see [formats.md](../formats.md#pdf-and-images-with-liteparse)). Each reply is anchored by the page LiteParse rendered; a page it could not render is not sent and gets a `page_not_rendered` warning. An image is sent as it is. `estimate()` reports `calls: 1` for an image, else one per page. The prompt is exported as `visionPrompt`; a change to it comes with a new `revision`.

On the Vercel AI Gateway and OpenRouter, with `retention: "zero"` (the default) every request asks the route for zero data retention, with no provider pinned: on the Vercel AI Gateway `providerOptions.gateway.zeroDataRetention: true`, on OpenRouter `provider.zdr: true`. A model the route cannot serve with zero data retention fails with `unavailable` and `details.reason: "no_zdr_host"`; choose one that it can, or pass `retention: "provider-terms"`. With `"provider-terms"` requests carry no retention requirement, so a model served only by hosts that retain data converts, and the provider's and host's own retention terms apply. `openai/gpt-5-mini`, the model in these examples, has zero-data-retention hosts on the Vercel AI Gateway and OpenRouter.

The Cloudflare AI Gateway route reads a Cloudflare API token from `keyEnv` (for example `CLOUDFLARE_API_TOKEN`; the account id may come from `CLOUDFLARE_ACCOUNT_ID`). The token needs the permission Workers AI: Read, for other makers' models too. The model is an id of the [Cloudflare model catalog](https://developers.cloudflare.com/ai/models/), spelled exactly as the catalog has it. An id that starts with `@cf/`, such as `@cf/google/gemma-4-26b-a4b-it`, is a model that Cloudflare hosts itself. Any other, such as `google/gemini-3.5-flash`, runs at its maker and needs prepaid Unified Billing credit on the account.

On this route `retention: "zero"` (the default) works only with `@cf/` models. Cloudflare has no setting for one request that makes another maker keep nothing, so any other model fails at construction with `invalid_input` and `details.option: "retention"`; pass `retention: "provider-terms"` to use it on its maker's terms. Every request carries `cf-aig-collect-log: false`, whatever the retention, so the gateway log keeps neither the request nor the response body. Cloudflare still logs every Unified Billing request, with its metadata and billing details, and the header does not change what Logpush exports. With `retention: "zero"` every request also carries `cf-aig-skip-cache: true`, because Cloudflare's cache would store the content. The route has been tried against the live service with two `@cf/` models, and not with models of other makers.

When the route reports what each reply cost (`usage.cost`, in US dollars; the Vercel AI Gateway and OpenRouter do, and Cloudflare's reply is not documented to), the sum is recorded in the document's `metadata.properties.costUsd`, but only when every reply reported one. A cached result keeps the cost and the `producer` of the conversion that produced it.

## At a glance

`visionConverter`, id `vision`.

- **Media types:** `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/gif`.
- **Sends:** Each page as an image, or the image (PDF, PNG, JPEG, WebP, GIF). To: The model you choose, through the Vercel AI Gateway, OpenRouter or Cloudflare AI Gateway.
- **Retention:** Each request asks for zero data retention; through Cloudflare, only `@cf/` models can have it. `retention: "provider-terms"` opts out.
- **Package:** `ai@7.1.15`, `@ai-sdk/openai-compatible@3.0.109`, Apache-2.0. Install size: 21.0 MB.
- **Price, `vision:vercel-ai-gateway`:** `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply.
- **Price, `vision:openrouter`:** `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply.
- **Price, `vision:cloudflare-ai-gateway`:** `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply. See https://developers.cloudflare.com/ai/models/.

## Public declarations

```ts
export interface VisionOptions extends HostedOptions {
  route: VisionRoute;
  model: string;
  accountId?: string;
  id?: string;
  dpi?: number;
  liteparse?: () => Promise<LiteParseModule | undefined>;
}

export type VisionRoute = "vercel-ai-gateway" | "openrouter" | "cloudflare-ai-gateway";

export declare function visionConverter(options: VisionOptions): Converter;

export declare const visionPrompt: string;
```
