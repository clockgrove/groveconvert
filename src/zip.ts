import { Inflate } from "fflate";
import { ConvertError, refuse } from "./errors.ts";
import type { Limits } from "./limits.ts";

export interface ZipEntryInfo {
  name: string;
  size: number;
  compressedSize: number;
  encrypted: boolean;
}

interface RawEntry extends ZipEntryInfo {
  method: number;
  offset: number;
}

const malformed = (why: string, cause?: unknown) =>
  new ConvertError(
    "convert_failed",
    `Malformed zip container: ${why}`,
    { converter: "zip" },
    { cause },
  );

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function readDirectory(bytes: Uint8Array, maxEntries: number): RawEntry[] {
  const dv = view(bytes);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw malformed("no end of central directory");
  let count = dv.getUint16(eocd + 10, true);
  let dirOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || dirOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || dv.getUint32(loc, true) !== 0x07064b50) throw malformed("bad zip64 locator");
    const z = Number(dv.getBigUint64(loc + 8, true));
    if (z < 0 || z + 56 > bytes.length || dv.getUint32(z, true) !== 0x06064b50) {
      throw malformed("bad zip64 end record");
    }
    count = Number(dv.getBigUint64(z + 32, true));
    dirOffset = Number(dv.getBigUint64(z + 48, true));
  }
  if (count > maxEntries) {
    throw refuse(
      "maxZipEntries",
      `Zip container has ${count} entries, over the limit of ${maxEntries}`,
      {
        entries: count,
      },
    );
  }
  const entries: RawEntry[] = [];
  let p = dirOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) {
      throw malformed("bad central directory entry");
    }
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    let compressedSize = dv.getUint32(p + 20, true);
    let size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    let offset = dv.getUint32(p + 42, true);
    const end = p + 46 + nameLen + extraLen + commentLen;
    if (end > bytes.length) throw malformed("truncated central directory");
    const utf8 = (flags & 0x800) !== 0;
    const raw = bytes.subarray(p + 46, p + 46 + nameLen);
    const name = new TextDecoder(utf8 ? "utf-8" : "latin1").decode(raw);
    if (size === 0xffffffff || compressedSize === 0xffffffff || offset === 0xffffffff) {
      let q = p + 46 + nameLen;
      const extraEnd = q + extraLen;
      while (q + 4 <= extraEnd) {
        const id = dv.getUint16(q, true);
        const len = dv.getUint16(q + 2, true);
        if (id === 1) {
          let r = q + 4;
          if (size === 0xffffffff) {
            size = Number(dv.getBigUint64(r, true));
            r += 8;
          }
          if (compressedSize === 0xffffffff) {
            compressedSize = Number(dv.getBigUint64(r, true));
            r += 8;
          }
          if (offset === 0xffffffff) offset = Number(dv.getBigUint64(r, true));
          break;
        }
        q += 4 + len;
      }
    }
    entries.push({ name, size, compressedSize, encrypted: (flags & 1) !== 0, method, offset });
    p = end;
  }
  return entries;
}

function unsafeName(name: string): boolean {
  return (
    name.includes("\0") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    /^[A-Za-z]:/.test(name) ||
    name.split("/").includes("..")
  );
}

/** Names of the entries from the central directory, without inflating anything. */
export function zipEntryNames(bytes: Uint8Array): string[] {
  return readDirectory(bytes, Number.POSITIVE_INFINITY).map((e) => e.name);
}

/** Validates a zip container and inflates every entry to count the real bytes; throws on any limit or hostile entry. */
export function scanZip(
  bytes: Uint8Array,
  limits: Pick<Limits, "maxZipEntries" | "maxInflatedBytes">,
): ZipEntryInfo[] {
  const entries = readDirectory(bytes, limits.maxZipEntries);
  for (const e of entries) {
    if (e.encrypted) {
      throw new ConvertError("input_refused", `Zip entry ${JSON.stringify(e.name)} is encrypted`, {
        reason: "encrypted",
      });
    }
    if (unsafeName(e.name)) {
      throw new ConvertError(
        "input_refused",
        `Zip entry ${JSON.stringify(e.name)} has an unsafe path`,
        {
          reason: "path_traversal",
          entry: e.name,
        },
      );
    }
  }
  const dv = view(bytes);
  let total = 0;
  const over = () =>
    refuse(
      "maxInflatedBytes",
      `Zip container inflates past the limit of ${limits.maxInflatedBytes} bytes`,
    );
  for (const e of entries) {
    if (e.name.endsWith("/")) continue;
    if (e.offset + 30 > bytes.length || dv.getUint32(e.offset, true) !== 0x04034b50) {
      throw malformed(`bad local header for ${JSON.stringify(e.name)}`);
    }
    const start =
      e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    const end = Math.min(bytes.length, start + e.compressedSize);
    if (start > bytes.length) throw malformed(`truncated data for ${JSON.stringify(e.name)}`);
    if (e.method === 0) {
      total += end - start;
      if (total > limits.maxInflatedBytes) throw over();
    } else if (e.method === 8) {
      const inflate = new Inflate((chunk) => {
        total += chunk.length;
        if (total > limits.maxInflatedBytes) throw over();
      });
      try {
        for (let q = start; q < end; q += 4096)
          inflate.push(bytes.subarray(q, Math.min(end, q + 4096)), q + 4096 >= end);
      } catch (cause) {
        if (cause instanceof ConvertError) throw cause;
        throw malformed(`cannot inflate ${JSON.stringify(e.name)}`, cause);
      }
    } else {
      throw malformed(`unsupported compression method ${e.method} for ${JSON.stringify(e.name)}`);
    }
  }
  return entries.map(({ name, size, compressedSize, encrypted }) => ({
    name,
    size,
    compressedSize,
    encrypted,
  }));
}
