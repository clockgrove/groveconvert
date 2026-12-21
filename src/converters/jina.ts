import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  checkRetention,
  countPages,
  hostedFailure,
  quote,
  readKey,
} from "../hosted.ts";

export interface JinaReaderOptions extends HostedOptions {
  /** Converter id; default "jina-reader". */
  id?: string;
}

interface ReaderReply {
  data?: { content?: unknown; title?: unknown; description?: unknown };
}

export function jinaReaderConverter(options: JinaReaderOptions): Converter {
  const id = options.id ?? "jina-reader";
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = checkRetention(id, options.retention);
  if (retention !== "provider-terms") {
    throw new ConvertError(
      "invalid_input",
      `${id}: Jina Reader does not guarantee zero retention; pass retention: "provider-terms" to accept its terms`,
      { converter: id, option: "retention" },
    );
  }
  return {
    id,
    revision: "1",
    accepts: ["application/pdf"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { retention },
    async available() {
      return true;
    },
    async estimate(input: ConverterInput): Promise<Estimate> {
      const { pages, pagesExact } = await countPages(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages,
        pagesExact,
        calls: 1,
        price: quote("jina-reader", "*", pages),
      };
    },
    async convert(input: ConverterInput): Promise<ConverterResult> {
      const key = readKey(id, keyEnv);
      try {
        const fetcher = options.fetch ?? globalThis.fetch;
        const response = await fetcher("https://r.jina.ai/", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-Respond-With": "markdown",
          },
          body: JSON.stringify({ pdf: Buffer.from(input.bytes).toString("base64") }),
          redirect: "error",
          signal: AbortSignal.timeout(input.limits.timeoutMs),
        });
        if (!response.ok) {
          throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
        }
        const reply = (await response.json()) as ReaderReply;
        const data = reply?.data;
        if (typeof data?.content !== "string") throw new Error("Missing Reader Markdown content");
        const { title, description } = data;
        return {
          tree: fromMarkdown(data.content, {
            extensions: [gfm(), math()],
            mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
          }),
          metadata: {
            ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}),
            ...(typeof description === "string" && description.trim()
              ? { properties: { description: description.trim() } }
              : {}),
          },
          anchors: [],
          warnings: [],
          assets: [],
        };
      } catch (error) {
        throw hostedFailure(id, key, keyEnv, error);
      }
    },
  };
}
