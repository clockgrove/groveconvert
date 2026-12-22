# Capture a web page

`convert` takes bytes and never fetches anything. To convert a page by its address, `@clockgrove/groveconvert/capture` reads it through a hosted service, [Context.dev](https://docs.context.dev), which opens it in a browser, runs its scripts and gets past most blocks on automated readers. It needs an account and a key; no other part of this package fetches a page.

**The address leaves your machine, and each call can cost money.** Ask before you send a private or signed link. [Sign up with our referral link](https://link.context.dev/kirk-marple) for 10% off for a year. We earn 10% of what you pay in that year.

```sh
npm install @clockgrove/groveconvert
export CONTEXT_API_KEY=your-key
```

Save this as `page.mjs`. It captures a page, converts it and saves a picture of it:

```js
import { writeFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";
import { contextDevCapture } from "@clockgrove/groveconvert/capture";

const pages = contextDevCapture({ keyEnv: "CONTEXT_API_KEY" });
const page = await pages.capture(process.argv[2], { picture: "page" });
const doc = await convert(page.bytes, { hints: page.hints });

console.log(page.title, page.url);
console.log(doc.markdown.split("\n")[0]);
if (page.picture) await writeFile("page.png", page.picture);
```

```console
$ node page.mjs https://example.com
Example Domain https://example.com/
This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.
```

- **Always pass `page.hints` to `convert`.** They carry the type, the address that completes the page's links, and the encoding: `bytes` is UTF-8 whatever the page says of itself. For the main text alone, without menus and footers, add `converter: "article"`.
- **A file comes back as the file.** When the address holds a PDF, an image or JSON, `bytes` is the original and `hints.mediaType` its type, and the same `convert` call reads it.
- **It reads one page a call.** It does not follow links, try again or read `robots.txt`; those are yours to decide.

## Options

| Option      | Meaning                                                                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `picture`   | Also take a PNG: `"screen"` for the first screen, `"page"` for the whole page. One a call; cut the screen from the page for both |
| `viewport`  | The browser window, 1280 by 800 pixels by default. A web page's picture is exactly this wide; a file's has the service's size    |
| `maxAgeS`   | Accept a copy from the service's cache up to this old. Default 0: read the page again                                            |
| `country`   | Read the page from this country, as two letters                                                                                  |
| `timeoutMs` | Default 120,000. Pages with many scripts took up to 42 seconds in our tests                                                      |
| `maxBytes`  | Refuse a larger page or file, and leave out a larger picture. Default 100 MiB. A reply of several times this is not read         |
| `signal`    | Stops the wait. The service may still finish, and charge for, the page                                                           |

`contextDevCapture` takes `keyEnv`, the name of the variable that holds the key and never the key itself. The service's own terms apply to what it keeps: `retention` is `"provider-terms"`.

## What it costs

`price` is `"unknown"`, because the service prices in credits. `credits` says what each call used. In our tests in December 2026 a page cost 1 credit, with or without a picture and from the cache too. An address that answered 404 also cost 1, and one that could not be reached cost nothing. See [Context.dev's pricing](https://www.context.dev/pricing) for what holds now.

## What a page cannot tell you

A page that worked comes without its HTTP status and headers. So a page that says "not found" but answers 200 looks like any other, and there is no `ETag` or date to check later for a change: compare the converted text instead. Look for signs of a sign-in or error page before you index the text.

## Errors and warnings

A failure throws a [`ConvertError`](api.md#errors). `page_failed` is the page's fault, and other pages may work. `service_failed` is the service's. `details.reason` says more:

| `code`               | `details.reason`              | What to do                                                                                     |
| -------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------- |
| `page_failed`        | `not_found`                   | The page is gone                                                                               |
| `page_failed`        | `blocked`                     | The site refused the service too. Another `country` may help                                   |
| `page_failed`        | `no_such_host`, `unreachable` | Check the address. `unreachable` includes a page that asks for a password                      |
| `page_failed`        | `unsupported_content`         | The service cannot read what is there                                                          |
| `page_failed`        | `too_large`                   | Raise `maxBytes`                                                                               |
| `service_failed`     | `credential_rejected`         | The key is wrong. Stop: every call will fail                                                   |
| `service_failed`     | `over_quota`                  | It was asked again up to three times. Wait `details.retryAfterS` when it is there, or buy more |
| `service_failed`     | `timeout`                     | This page took too long. Raise `timeoutMs`; other pages may work                               |
| `service_failed`     | `unavailable`                 | The service failed or could not be reached. Try again later                                    |
| `credential_missing` | None                          | Set the variable in `details.keyEnv`. Nothing was sent                                         |
| `invalid_input`      | None                          | Fix `details.option`. An address on a private network, or with a password, is not sent         |

`details` also has the page's `status` when the service states it, the service's own `serviceCode`, and the `credits` that the failure cost.

One warning can come with a page: `picture_failed`, when it has no picture though you asked for one.

## Use another service

`PageCapture` is an interface: an object with these fields and a `capture` method that returns a `CapturedPage` fits wherever `contextDevCapture` does.

## Public declarations

These TypeScript declarations cover `@clockgrove/groveconvert/capture`. `PriceQuote` and `Retention` come from the [package root](api.md#public-declarations).

```ts
export interface CaptureOptions {
  picture?: "screen" | "page";
  viewport?: {
    width: number;
    height: number;
  };
  maxAgeS?: number;
  country?: string;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface PageHints {
  mediaType: string;
  encoding?: string;
  url: string;
}

export interface CaptureWarning {
  code: "picture_failed";
  message: string;
}

export interface CapturedPage {
  url: string;
  bytes: Uint8Array;
  hints: PageHints;
  title?: string;
  picture?: Uint8Array;
  ageS?: number;
  credits?: number;
  warnings: CaptureWarning[];
}

export interface PageCapture {
  readonly id: string;
  readonly leavesMachine: boolean;
  readonly paid: boolean;
  readonly retention?: Retention;
  readonly price: PriceQuote | "unknown";
  capture(url: string, options?: CaptureOptions): Promise<CapturedPage>;
}

export interface ContextDevCaptureOptions {
  keyEnv: string;
  id?: string;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function contextDevCapture(options: ContextDevCaptureOptions): PageCapture;
```
