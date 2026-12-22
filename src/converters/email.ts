import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import msgModule from "@kenjiuno/msgreader";
import type { PhrasingContent, Root, RootContent } from "mdast";
import PostalMime from "postal-mime";
import { deEncapsulateSync } from "rtf-stream-parser";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Asset, CanonicalDocument, DocumentMetadata, Warning } from "../document.ts";
import { ConvertError, refuse } from "../errors.ts";
import { decodeHtml } from "../text.ts";
import { anchorSections, htmlToMdast, toRfc3339 } from "./html.ts";

const EML = "message/rfc822";
const MSG = "application/vnd.ms-outlook";

interface Attachment {
  name: string;
  mediaType: string;
  bytes: Uint8Array;
  /** Referenced from the body by content id; kept as an asset only. */
  inline: boolean;
}

interface Parsed {
  subject?: string;
  from: string[];
  to: string[];
  cc: string[];
  created?: string;
  messageId?: string;
  inReplyTo?: string;
  html?: string;
  text?: string;
  attachments: Attachment[];
  warnings: Warning[];
}

type Mailbox = { name: string; address?: string; group?: Mailbox[] };

function formatAddresses(list: Mailbox[] | Mailbox | undefined): string[] {
  const out: string[] = [];
  for (const entry of list === undefined ? [] : Array.isArray(list) ? list : [list]) {
    if (entry.group) out.push(...formatAddresses(entry.group));
    else if (entry.address)
      out.push(entry.name ? `${entry.name} <${entry.address}>` : entry.address);
  }
  return out;
}

async function parseEml(input: ConverterInput): Promise<Parsed> {
  const mail = await PostalMime.parse(input.bytes, {
    attachmentEncoding: "arraybuffer",
    maxNestingDepth: 32,
  });
  const parsed: Parsed = {
    from: formatAddresses(mail.from),
    to: formatAddresses(mail.to),
    cc: formatAddresses(mail.cc),
    attachments: [],
    warnings: [],
  };
  if (mail.subject) parsed.subject = mail.subject;
  if (mail.date) parsed.created = toRfc3339(mail.date);
  if (mail.messageId) parsed.messageId = mail.messageId;
  if (mail.inReplyTo) parsed.inReplyTo = mail.inReplyTo;
  if (mail.html) parsed.html = mail.html;
  if (mail.text) parsed.text = mail.text;
  mail.attachments.forEach((a, i) => {
    const content = a.content;
    const bytes =
      typeof content === "string"
        ? new TextEncoder().encode(content)
        : content instanceof Uint8Array
          ? content
          : new Uint8Array(content);
    parsed.attachments.push({
      name: a.filename ?? `attachment${i + 1}`,
      mediaType: a.mimeType || "application/octet-stream",
      bytes,
      inline: a.related === true,
    });
  });
  return parsed;
}

const requireFromMsgReader = createRequire(
  createRequire(import.meta.url).resolve("@kenjiuno/msgreader"),
);

function rtfBody(compressed: Uint8Array): { html?: string; text?: string } {
  const { decompressRTF } = requireFromMsgReader("@kenjiuno/decompressrtf") as {
    decompressRTF(input: number[]): number[];
  };
  const rtf = Buffer.from(decompressRTF(Array.from(compressed)));
  const out = deEncapsulateSync(rtf, {
    mode: "either",
    decode: (buffer: Buffer, encoding: string) => {
      try {
        return new TextDecoder(encoding).decode(buffer);
      } catch {
        return new TextDecoder("windows-1252").decode(buffer);
      }
    },
  });
  const text = typeof out.text === "string" ? out.text : out.text.toString("utf8");
  return out.mode === "html" ? { html: text } : { text };
}

/** Code pages that mean "no single-byte ANSI code page": Unicode, UTF-7 and UTF-8. */
const notAnsi = new Set([1200, 1201, 65000, 65001]);

/**
 * Reads a message, decoding its 8-bit string properties in the message's own code page
 * (PidTagMessageCodepage, else PidTagInternetCodepage); msgreader alone reads them as Latin-1.
 */
function readMsg(bytes: Uint8Array) {
  const open = (ansiEncoding?: string) => {
    const reader = new msgModule.default(new Uint8Array(bytes).buffer);
    if (ansiEncoding) reader.parserConfig = { ansiEncoding };
    return { reader, data: reader.getFileData() };
  };
  const plain = open();
  if (plain.data.error) throw new Error(plain.data.error);
  const codepage = plain.data.messageCodepage ?? plain.data.internetCodepage;
  if (codepage === undefined || notAnsi.has(codepage)) return plain;
  try {
    return open(String(codepage));
  } catch {
    return plain; // a code page iconv-lite does not know: keep the Latin-1 reading
  }
}

function parseMsg(input: ConverterInput): Parsed {
  const { reader, data } = readMsg(input.bytes);
  const parsed: Parsed = {
    from: [],
    to: [],
    cc: [],
    attachments: [],
    warnings: [],
  };
  if (data.subject) parsed.subject = data.subject;
  if (data.senderEmail) {
    parsed.from = [data.senderName ? `${data.senderName} <${data.senderEmail}>` : data.senderEmail];
  } else if (data.senderName) {
    parsed.from = [data.senderName];
  }
  const recipient = (r: { name?: string; email?: string; smtpAddress?: string }) => {
    const address = r.smtpAddress ?? r.email;
    return address ? (r.name && r.name !== address ? `${r.name} <${address}>` : address) : r.name;
  };
  for (const r of data.recipients ?? []) {
    const text = recipient(r);
    if (!text) continue;
    (r.recipType === "cc" ? parsed.cc : parsed.to).push(text);
  }
  const sent = data.clientSubmitTime ?? data.messageDeliveryTime ?? data.creationTime;
  if (sent && !Number.isNaN(Date.parse(sent))) parsed.created = new Date(sent).toISOString();
  if (data.messageId) parsed.messageId = data.messageId;
  if (data.bodyHtml) parsed.html = data.bodyHtml;
  else if (data.html && data.html.length > 0) parsed.html = decodeHtml(data.html);
  else if (data.compressedRtf && data.compressedRtf.length > 0) {
    try {
      Object.assign(parsed, rtfBody(data.compressedRtf));
    } catch {
      parsed.warnings.push({
        code: "rtf_body_unreadable",
        message: "The RTF body could not be decoded.",
      });
    }
  }
  if (parsed.html === undefined && parsed.text === undefined && data.body) parsed.text = data.body;

  (data.attachments ?? []).forEach((att, i) => {
    const name = att.fileName ?? att.fileNameShort ?? att.name ?? `attachment${i + 1}`;
    try {
      const content = reader.getAttachment(att).content;
      if (content.length === 0) throw new Error("empty");
      parsed.attachments.push({
        name,
        mediaType: att.innerMsgContent ? MSG : (att.attachMimeTag ?? "application/octet-stream"),
        bytes: content,
        inline: att.pidContentId !== undefined && att.pidContentId !== "",
      });
    } catch {
      parsed.warnings.push({
        code: "attachment_unreadable",
        message: `Attachment "${name}" could not be read from the message.`,
      });
    }
  });
  return parsed;
}

function paragraphs(text: string): RootContent[] {
  const blocks: RootContent[] = [];
  for (const chunk of text.replace(/\r\n?/g, "\n").split(/\n[ \t]*\n/)) {
    const lines = chunk.replace(/^\n+|\n+$/g, "").split("\n");
    if (lines.length === 1 && lines[0] === "") continue;
    const children: PhrasingContent[] = [];
    lines.forEach((line, i) => {
      if (i > 0) children.push({ type: "break" });
      children.push({ type: "text", value: line.trim() });
    });
    blocks.push({ type: "paragraph", children });
  }
  return blocks;
}

function errorCode(error: unknown): string {
  return error instanceof ConvertError ? error.code : "convert_failed";
}

async function convertEmail(input: ConverterInput): Promise<ConverterResult> {
  let parsed: Parsed;
  try {
    parsed = input.mediaType === MSG ? parseMsg(input) : await parseEml(input);
  } catch (cause) {
    throw new ConvertError(
      "convert_failed",
      "The email could not be parsed.",
      { converter: "email" },
      { cause },
    );
  }

  const total = parsed.attachments.reduce((n, a) => n + a.bytes.byteLength, 0);
  if (total > input.limits.maxInflatedBytes) {
    throw refuse("maxInflatedBytes", "The attachments are larger than the allowed size.", {
      converter: "email",
    });
  }

  const book = new AnchorBook();
  const warnings: Warning[] = [...parsed.warnings];
  const tree: Root = { type: "root", children: [] };
  let htmlTitle: string | undefined;
  if (parsed.html !== undefined) {
    const out = htmlToMdast(parsed.html, book);
    tree.children.push(...out.tree.children);
    warnings.push(...out.warnings);
    htmlTitle = out.title;
  } else if (parsed.text !== undefined) {
    tree.children.push(...paragraphs(parsed.text));
  }
  anchorSections(tree, book);
  for (const block of tree.children) {
    if (!block.data?.anchors?.length) anchorBlock(block, book.add({ section: "body" }));
  }

  const assets: Asset[] = [];
  const assetBytes = input.keepAssets ? new Map<string, Uint8Array>() : undefined;
  const children: CanonicalDocument[] = [];
  const convertChild =
    input.depth < input.limits.maxAttachmentDepth ? input.convertChild : undefined;
  let depthWarned = false;
  for (const [i, att] of parsed.attachments.entries()) {
    const sha256 = createHash("sha256").update(att.bytes).digest("hex");
    assets.push({
      id: `att${i + 1}`,
      name: att.name,
      mediaType: att.mediaType,
      byteLength: att.bytes.byteLength,
      sha256,
    });
    assetBytes?.set(sha256, att.bytes);
    if (att.inline) continue;
    if (input.depth >= input.limits.maxAttachmentDepth) {
      if (!depthWarned) {
        depthWarned = true;
        warnings.push({
          code: "max_attachment_depth",
          message: `Attachments were not converted: the attachment depth limit is ${input.limits.maxAttachmentDepth}.`,
        });
      }
    } else if (convertChild) {
      try {
        children.push((await input.convertChild?.({ bytes: att.bytes, name: att.name })) as never);
      } catch (error) {
        warnings.push({
          code: "attachment_not_converted",
          message: `Attachment "${att.name}" was not converted (${errorCode(error)}).`,
        });
      }
    }
  }

  if (assets.length > 0) {
    const id = book.add({ section: "attachments" });
    const heading: RootContent = {
      type: "heading",
      depth: 2,
      children: [{ type: "text", value: "Attachments" }],
    };
    const list: RootContent = {
      type: "list",
      ordered: false,
      spread: false,
      children: assets.map((a) => ({
        type: "listItem",
        spread: false,
        children: [{ type: "paragraph", children: [{ type: "text", value: a.name }] }],
      })),
    };
    anchorBlock(heading, id);
    anchorBlock(list, id);
    tree.children.push(heading, list);
  }

  const metadata: Omit<DocumentMetadata, "mediaType"> = {};
  const title = parsed.subject ?? htmlTitle;
  if (title) metadata.title = title;
  if (parsed.from.length > 0) metadata.authors = parsed.from;
  if (parsed.created) metadata.created = parsed.created;
  const properties: NonNullable<DocumentMetadata["properties"]> = {};
  if (parsed.from.length > 0) properties.from = parsed.from.join(", ");
  if (parsed.to.length > 0) properties.to = parsed.to;
  if (parsed.cc.length > 0) properties.cc = parsed.cc;
  if (parsed.subject) properties.subject = parsed.subject;
  if (parsed.messageId) properties.messageId = parsed.messageId;
  if (parsed.inReplyTo) properties.inReplyTo = parsed.inReplyTo;
  if (Object.keys(properties).length > 0) metadata.properties = properties;

  const result: ConverterResult = { tree, metadata, anchors: book.list(), warnings, assets };
  if (children.length > 0) result.children = children;
  if (assetBytes) result.assetBytes = assetBytes;
  return result;
}

export const emailConverter: Converter = {
  id: "email",
  revision: "3",
  accepts: [EML, MSG],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return typeof PostalMime.parse === "function" && typeof msgModule.default === "function";
  },
  async estimate(input): Promise<Estimate> {
    const bytes = input.bytes.byteLength;
    return {
      mediaType: input.mediaType,
      bytes,
      pages: Math.max(1, Math.ceil(bytes / 3000)),
      pagesExact: false,
    };
  },
  convert: convertEmail,
};
