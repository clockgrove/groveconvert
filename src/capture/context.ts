import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { providerTerms, quote } from "../hosted.ts";
import { hostedService } from "../service.ts";
import {
  type CaptureOptions,
  type CapturedPage,
  checkOptions,
  type PageCapture,
  publicUrl,
} from "./page.ts";

export interface ContextDevCaptureOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"context-dev"`. */
  id?: string;
  /** Only `"provider-terms"`, the default. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** One output of the reply, as https://docs.context.dev and context.dev 3.44.1's WebScrapeResponse give it. */
interface Output<T> {
  success?: boolean | null;
  data?: T | null;
  error_code?: string;
  message?: string;
}

interface Reply {
  url?: string;
  html?: Output<string>;
  bytes?: Output<{ base64: string; contentType?: string }>;
  screenshot?: Output<string>;
  metadata?: { title?: string };
  cache_metadata?: { age_ms?: number };
  key_metadata?: { credits_consumed?: number };
  error_code?: unknown;
  message?: unknown;
}

/** What Context.dev calls a page's own faults, in the words of this package. */
const pageFaults: Record<string, string> = {
  NOT_FOUND: "not_found",
  WEBSITE_BLOCKED: "blocked",
  WEBSITE_NOT_FOUND: "no_such_host",
  WEBSITE_ACCESS_ERROR: "unreachable",
  UNSUPPORTED_CONTENT: "unsupported_content",
};

/** What a call that failed cost, when the service says. */
function cost(body: Reply | undefined): { credits?: number } {
  const credits = body?.key_metadata?.credits_consumed;
  return credits === undefined ? {} : { credits };
}

/** A redirect keeps the `#` part of an address, which a server never sees. */
function withFragment(final: string, asked: string): string {
  const url = new URL(final);
  if (url.hash === "") url.hash = new URL(asked).hash;
  return url.href;
}

/** Reads web pages with Context.dev, which runs their scripts and gets past most blocks on automated readers. */
export function contextDevCapture(options: ContextDevCaptureOptions): PageCapture {
  const id = options.id ?? "context-dev";
  const service = hostedService({
    id,
    keyEnv: options.keyEnv,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    explain({ status, body }) {
      const { error_code: code, message: said, key_metadata } = (body ?? {}) as Reply;
      const message = Array.isArray(said) ? said.map((m) => m?.message).join("; ") : said;
      return {
        // The service refuses the address or a setting, not a file.
        ...(status === 400 || status === 422 ? { code: "invalid_input" } : {}),
        ...(typeof message === "string" ? { message } : {}),
        details: {
          ...(typeof code === "string" ? { serviceCode: code } : {}),
          ...cost({ key_metadata }),
        },
      };
    },
  });
  const retention = providerTerms(id, options.retention);

  const failed = (reason: string, message: string, details: Record<string, unknown> = {}) =>
    new ConvertError("service_failed", `${id}: ${message}`, { service: id, reason, ...details });

  /** The error for a page that did not come. */
  function missing(body: Reply, output: Output<unknown>) {
    const { error_code: code = "" } = output;
    const message = service.redact(output.message ?? "No page came back");
    const reason = pageFaults[code];
    const details = { ...(code === "" ? {} : { serviceCode: code }), ...cost(body) };
    if (reason === undefined) {
      return failed(/TIMEOUT/.test(code) ? "timeout" : "unavailable", message, details);
    }
    const status = /\bHTTP (\d{3})\b/.exec(message)?.[1];
    return new ConvertError("page_failed", message, {
      service: id,
      reason,
      ...details,
      ...(status === undefined ? {} : { status: Number(status) }),
    });
  }

  const tooLarge = (message: string, details: Record<string, unknown> = {}) =>
    new ConvertError("page_failed", `${message}, more than maxBytes allows`, {
      service: id,
      reason: "too_large",
      ...details,
    });

  async function capture(address: string, given: CaptureOptions = {}): Promise<CapturedPage> {
    const url = publicUrl(address);
    const { picture, viewport, maxAgeS, country, timeoutMs, maxBytes, signal } =
      checkOptions(given);
    // The page comes as text and as base64, a picture as base64, and other fields are small.
    const maxReplyBytes = maxBytes * (picture ? 5 : 4) + 2 ** 20;
    const body = (await service
      .request("https://api.context.dev/v1/web/scrape", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url,
          formats: { html: true, bytes: true, ...(picture ? { screenshot: true } : {}) },
          ...(picture
            ? {
                screenshotParams: {
                  area: picture === "page" ? "fullPage" : "viewport",
                  format: "png",
                },
              }
            : {}),
          sharedParams: { viewport, ...(country ? { country: country.toLowerCase() } : {}) },
          maxAgeMs: Math.round(maxAgeS * 1000),
          timeoutOpts: { milliseconds: timeoutMs, behavior: "fail" },
        }),
        // The service stops first, so that its own words arrive.
        timeoutMs: timeoutMs + 5000,
        maxReplyBytes,
        ...(signal ? { signal } : {}),
      })
      .catch((e: unknown) => {
        const long = e instanceof ConvertError && e.details.reason === "reply_too_large";
        throw long ? tooLarge("The reply is too long") : e;
      })) as Reply;
    if (!body?.html)
      throw failed("unavailable", "the reply holds no page", { status: 200, ...cost(body) });

    const { html, bytes: file, screenshot: shot } = body;
    const type = (file?.data?.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const isFile =
      file?.success === true &&
      type !== "" &&
      !/^(?:text\/html|application\/xhtml\+xml)$/.test(type);
    const over = (length: number) =>
      tooLarge(`The page has ${length} bytes`, { bytes: length, ...cost(body) });
    let bytes: Uint8Array;
    if (isFile) {
      const base64 = file.data?.base64 ?? "";
      const length = Buffer.byteLength(base64, "base64");
      if (length > maxBytes) throw over(length);
      bytes = Buffer.from(base64, "base64");
    } else if (html.success && html.data?.startsWith("<html><pdf>")) {
      // What the service makes of a PDF is no page.
      throw missing(body, file ?? {});
    } else if (html.success && typeof html.data === "string") {
      const length = Buffer.byteLength(html.data, "utf8");
      if (length > maxBytes) throw over(length);
      bytes = Buffer.from(html.data, "utf8");
    } else throw missing(body, html);

    const finalUrl = withFragment(body.url ?? url, url);
    const png = /^data:image\/png;base64,(.+)$/s.exec(shot?.data ?? "")?.[1];
    const fits = png !== undefined && Buffer.byteLength(png, "base64") <= maxBytes;
    const { title } = body.metadata ?? {};
    const age = body.cache_metadata?.age_ms;
    return {
      url: finalUrl,
      bytes,
      hints: isFile
        ? { mediaType: type, url: finalUrl }
        : { mediaType: "text/html", encoding: "utf-8", url: finalUrl },
      ...(title ? { title } : {}),
      ...(picture && fits ? { picture: Buffer.from(png, "base64") } : {}),
      ...(age === undefined ? {} : { ageS: age / 1000 }),
      ...cost(body),
      warnings:
        picture && !fits
          ? [
              {
                code: "picture_failed",
                message: png
                  ? "The picture is larger than maxBytes"
                  : service.redact(shot?.message ?? "No picture came back"),
              },
            ]
          : [],
    };
  }

  return {
    id,
    leavesMachine: true,
    paid: true,
    retention,
    price: quote("context-dev-capture", "*", 1),
    capture,
  };
}
