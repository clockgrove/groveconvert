import { gunzipSync } from "node:zlib";
import { unzipSync } from "fflate";
import type { Root } from "mdast";
import { AnchorBook } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import { ConvertError, refuse } from "../errors.ts";
import type { Limits } from "../limits.ts";
import { mailBytes, mboxStart } from "../text.ts";
import { type EmbeddedFile, convertEmbedded } from "./embedded.ts";

const ZIP = "application/zip";
const TAR = "application/x-tar";
const GZIP = "application/gzip";
const MBOX = "application/mbox";

interface Entry {
  name: string;
  bytes: Uint8Array;
}

const damaged = (why: string, cause?: unknown) =>
  new ConvertError(
    "convert_failed",
    `The archive could not be read: ${why}.`,
    { converter: "archive" },
    { cause },
  );

const tooMany = (limits: Limits) =>
  refuse(
    "maxZipEntries",
    `The archive has more entries than the limit of ${limits.maxZipEntries}`,
    { converter: "archive" },
  );

/** Whether `at` holds a tar header, by its checksum. */
function isTarHeader(bytes: Uint8Array, at = 0): boolean {
  if (bytes.length < at + 512) return false;
  let sum = 8 * 32;
  for (let i = 0; i < 512; i++) if (i < 148 || i >= 156) sum += bytes[at + i] as number;
  return sum !== 8 * 32 && octal(bytes.subarray(at + 148, at + 156)) === sum;
}

const text = (bytes: Uint8Array): string => {
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
};

/** A number field of a tar header: octal digits, or big-endian binary when its first bit is set. */
function octal(field: Uint8Array): number {
  if (((field[0] ?? 0) & 0x80) !== 0) {
    return field.subarray(1).reduce((n, b) => n * 256 + b, 0);
  }
  const digits = text(field).trim();
  return /^[0-7]+$/.test(digits) ? Number.parseInt(digits, 8) : digits === "" ? 0 : Number.NaN;
}

/** The `path` and `size` that a pax header gives the entry after it. */
function paxFields(bytes: Uint8Array): { path?: string; size?: number } {
  const out: { path?: string; size?: number } = {};
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(32, at);
    const length = space < 0 ? 0 : Number(new TextDecoder().decode(bytes.subarray(at, space)));
    if (!Number.isInteger(length) || length <= space - at) break;
    const record = new TextDecoder().decode(bytes.subarray(space + 1, at + length - 1));
    const equals = record.indexOf("=");
    const key = record.slice(0, equals);
    if (key === "path") out.path = record.slice(equals + 1);
    if (key === "size") out.size = Number(record.slice(equals + 1));
    at += length;
  }
  return out;
}

function tarEntries(bytes: Uint8Array, limits: Limits): Entry[] {
  const out: Entry[] = [];
  let next: { path?: string; size?: number } = {};
  let count = 0;
  for (let at = 0; at + 512 <= bytes.length; ) {
    const header = bytes.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    if (!isTarHeader(bytes, at)) throw damaged("a tar header is not valid");
    if (++count > limits.maxZipEntries) throw tooMany(limits);
    const size = next.size ?? octal(header.subarray(124, 136));
    const start = at + 512;
    if (!Number.isSafeInteger(size) || size < 0 || start + size > bytes.length) {
      throw damaged("it ends early");
    }
    const data = bytes.subarray(start, start + size);
    at = start + Math.ceil(size / 512) * 512;
    const type = String.fromCharCode(header[156] as number);
    if (type === "x") next = { ...next, ...paxFields(data) };
    else if (type === "L") next = { ...next, path: text(data) };
    else {
      const prefix = text(header.subarray(257, 262)) === "ustar" ? header.subarray(345, 500) : [];
      const folder = prefix.length > 0 ? text(prefix as Uint8Array) : "";
      const name = next.path ?? (folder ? `${folder}/` : "") + text(header.subarray(0, 100));
      if (type === "0" || type === "\0" || type === "7") out.push({ name, bytes: data });
      if (type !== "g") next = {};
    }
  }
  return out;
}

function gunzip(bytes: Uint8Array, limits: Limits): Uint8Array {
  try {
    return gunzipSync(bytes, { maxOutputLength: Math.max(1, limits.maxInflatedBytes) });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
      throw refuse(
        "maxInflatedBytes",
        `The archive inflates past the limit of ${limits.maxInflatedBytes} bytes`,
        { converter: "archive" },
      );
    }
    throw damaged("its compressed data is damaged", cause);
  }
}

/** The messages of a mailbox: each starts with a `From ` line at the top or after an empty line. */
function mailboxEntries(bytes: Uint8Array, limits: Limits): Entry[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mail = buffer.toString("latin1", Math.max(0, mboxStart(buffer)));
  const starts: { from: number; body: number }[] = [];
  for (const m of mail.matchAll(/(?<=^|\n\r?\n)From [^\r\n]*\d{4}[^\r\n]*\r?\n/g)) {
    if (starts.length >= limits.maxZipEntries) throw tooMany(limits);
    starts.push({ from: m.index, body: m.index + m[0].length });
  }
  return starts.map(({ body }, i) => ({
    name: `message ${i + 1}.eml`,
    // Mailboxes put `>` before a line of the message that starts with "From ".
    bytes: Buffer.from(
      mail.slice(body, starts[i + 1]?.from ?? mail.length).replace(/^>(>*From )/gm, "$1"),
      "latin1",
    ),
  }));
}

function entriesOf({ bytes, mediaType, name, limits }: ConverterInput): Entry[] {
  if (mediaType === MBOX) return mailboxEntries(mailBytes(bytes), limits);
  if (mediaType === TAR) return tarEntries(bytes, limits);
  if (mediaType === GZIP) {
    const inner = gunzip(bytes, limits);
    if (isTarHeader(inner)) return tarEntries(inner, limits);
    const file = name?.split(/[\\/]/).pop();
    return [{ name: file?.replace(/\.gz$/i, "") || "file", bytes: inner }];
  }
  return Object.entries(unzipSync(bytes)).map(([entry, data]) => ({ name: entry, bytes: data }));
}

/** What macOS and Windows add beside a person's files. */
const clutter = /(?:^|\/)(?:__MACOSX\/|(?:\._[^/]*|\.DS_Store|Thumbs\.db|desktop\.ini)$)/;

/** Zip, tar and gzip archives and mbox mailboxes: a list of the files, each converted as a child. */
export const archiveConverter: Converter = {
  id: "archive",
  revision: "2",
  accepts: [ZIP, TAR, GZIP, MBOX],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return true;
  },
  async estimate({ mediaType, bytes }: ConverterInput): Promise<Estimate> {
    return { mediaType, bytes: bytes.byteLength, pages: 1, pagesExact: false };
  },
  async convert(input: ConverterInput): Promise<ConverterResult> {
    const files: EmbeddedFile[] = entriesOf(input)
      .filter((e) => !e.name.endsWith("/") && !clutter.test(e.name))
      .map((e) => ({
        ...e,
        mediaType: input.mediaType === MBOX ? "message/rfc822" : "application/octet-stream",
      }));
    const book = new AnchorBook();
    const inside = await convertEmbedded(input, files, book, {
      heading: "Files",
      converter: "archive",
    });
    const tree: Root = { type: "root", children: inside.blocks };
    return {
      tree,
      metadata: { properties: { fileCount: files.length } },
      anchors: book.list(),
      warnings: inside.warnings,
      assets: inside.assets,
      ...(inside.children.length > 0 ? { children: inside.children } : {}),
      ...(inside.assetBytes ? { assetBytes: inside.assetBytes } : {}),
    };
  },
};
