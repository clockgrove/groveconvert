import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import type { Converter, ConverterInput, ConverterResult } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  hostedFailure,
  providerTerms,
  readKey,
  uploadEstimate,
  uploadExtensions,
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
  const retention = providerTerms(id, options.retention);
  return {
    id,
    revision: "1",
    accepts: Object.keys(uploadExtensions),
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { retention },
    async available() {
      return true;
    },
    estimate(input) {
      return uploadEstimate(input, "jina-reader");
    },
    async convert(input: ConverterInput): Promise<ConverterResult> {
      const extension = uploadExtensions[input.mediaType];
      if (!extension) {
        throw new ConvertError("unsupported_media", "Unsupported Reader file type", {
          converter: id,
          mediaType: input.mediaType,
        });
      }
      const key = readKey(id, keyEnv);
      try {
        const fetcher = options.fetch ?? globalThis.fetch;
        const headers = new Headers({
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          "X-Respond-With": "markdown",
        });
        let body: string | FormData;
        if (extension === "pdf") {
          headers.set("Content-Type", "application/json");
          body = JSON.stringify({ pdf: Buffer.from(input.bytes).toString("base64") });
        } else {
          body = new FormData();
          body.set(
            "file",
            new File([input.bytes], `document.${extension}`, { type: input.mediaType }),
          );
        }
        const response = await fetcher("https://r.jina.ai/", {
          method: "POST",
          headers,
          body,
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
