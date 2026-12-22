import { BlockList, isIP } from "node:net";
import type { PriceQuote } from "../converter.ts";
import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";

export interface CaptureOptions {
  /** Also take a picture: of the first `"screen"`, or of the whole `"page"`. Default none. */
  picture?: "screen" | "page";
  /** Size of the browser's window in pixels. Default 1280 by 800. */
  viewport?: { width: number; height: number };
  /** Oldest copy to accept from the service's cache, in seconds. Default 0: always read the page again. */
  maxAgeS?: number;
  /** Country to read the page from, as two letters such as `US`. Default: the service chooses. */
  country?: string;
  /** Default 120,000. */
  timeoutMs?: number;
  /** Largest page or file to accept, in bytes; a picture may be as large too. Default 100 MiB. */
  maxBytes?: number;
  signal?: AbortSignal;
}

/** The `hints` with which `convert` reads a captured page right. */
export interface PageHints {
  mediaType: string;
  /** Set for a page, whose own `charset` may name what it was sent in and not what `bytes` is in. */
  encoding?: string;
  url: string;
}

export interface CaptureWarning {
  /** The page came without the picture that was asked for. */
  code: "picture_failed";
  message: string;
}

/** What is at an address. */
export interface CapturedPage {
  /** Its address after redirects, with the `#` part you gave when it has none of its own. */
  url: string;
  /** The HTML of the page after its scripts ran, in UTF-8; or the file, when a file such as a PDF is there. */
  bytes: Uint8Array;
  /** Pass these to `convert` with `bytes`. */
  hints: PageHints;
  title?: string;
  /** A PNG as wide as `viewport.width`, one pixel to a point. */
  picture?: Uint8Array;
  /** Age of the service's copy in seconds; 0 when it read the page for this call. */
  ageS?: number;
  /** What the service says the call cost, in its own credits. An error has it in `details.credits`. */
  credits?: number;
  warnings: CaptureWarning[];
}

/** A service that reads web pages. */
export interface PageCapture {
  readonly id: string;
  /** True when a page's address leaves this machine. */
  readonly leavesMachine: boolean;
  readonly paid: boolean;
  readonly retention?: Retention;
  /** Price of one page in US dollars, when a page of the service that states it was read. */
  readonly price: PriceQuote | "unknown";
  /** Reads one page. Throws `page_failed` when the fault is the page's and `service_failed` when it is the service's. */
  capture(url: string, options?: CaptureOptions): Promise<CapturedPage>;
}

const invalid = (option: string, message: string) =>
  new ConvertError("invalid_input", message, { option });

const privateAddresses = new BlockList();
for (const [address, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  privateAddresses.addSubnet(address, bits, "ipv4");
}
for (const [address, bits] of [
  ["::", 127],
  ["fc00::", 7],
  ["fe80::", 10],
] as const) {
  privateAddresses.addSubnet(address, bits, "ipv6");
}

/** Checks that a service may be sent this address: a public one, with no password in it. */
export function publicUrl(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw invalid("url", "The address is not a full URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw invalid("url", "The address must start with http: or https:");
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("url", "The address holds a user name or password, which the service would see");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const family = isIP(host);
  const inside =
    family === 0
      ? !host.includes(".") || /\.(?:localhost|local|internal|home\.arpa)$/.test(host)
      : privateAddresses.check(host, family === 6 ? "ipv6" : "ipv4");
  if (inside) {
    throw invalid("url", "The address is on a private network, which the service cannot reach");
  }
  return url.href;
}

/** The options with their defaults. */
export function checkOptions(options: CaptureOptions) {
  const {
    picture,
    viewport = { width: 1280, height: 800 },
    maxAgeS = 0,
    timeoutMs = 120_000,
    maxBytes = 100 * 1024 * 1024,
  } = options;
  if (picture !== undefined && picture !== "screen" && picture !== "page") {
    throw invalid("picture", 'picture must be "screen" or "page"');
  }
  const whole = {
    timeoutMs,
    maxBytes,
    "viewport.width": viewport.width,
    "viewport.height": viewport.height,
  };
  for (const [option, value] of Object.entries(whole)) {
    if (!Number.isInteger(value) || value < 1) {
      throw invalid(option, `${option} must be a positive integer`);
    }
  }
  if (!(maxAgeS >= 0 && Number.isFinite(maxAgeS)))
    throw invalid("maxAgeS", "maxAgeS must be 0 or more");
  if (options.country !== undefined && !/^[A-Za-z]{2}$/.test(options.country)) {
    throw invalid("country", "country must be two letters, such as US");
  }
  return { ...options, viewport, maxAgeS, timeoutMs, maxBytes };
}
