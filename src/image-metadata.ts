import exifr from "exifr";
import type { DocumentMetadata } from "./document.ts";
import { heifMetadataBlocks } from "./heif.ts";
import { rfc3339 } from "./ooxml-metadata.ts";
import { unescapeXml } from "./xml.ts";

type Block = Record<string, unknown> | undefined;

/** Longest text kept from one tag; a file can hold megabytes in one. */
const MAX_TEXT = 2000;
const MAX_KEYWORDS = 100;

const readable = new Set([
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/webp",
  "image/heic",
  "image/heif",
]);

/** The Exif block of a WebP, which is a TIFF file of its own; exifr does not open WebP. */
function webpExif(bytes: Uint8Array): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    if (String.fromCharCode(...bytes.subarray(at, at + 4)) === "EXIF") {
      const block = bytes.subarray(at + 8, at + 8 + size);
      const prefixed = String.fromCharCode(...block.subarray(0, 4)) === "Exif";
      return prefixed ? block.subarray(6) : block;
    }
    at += 8 + size + (size % 2);
  }
  return undefined;
}

/** A tag's text. exifr reads UTF-8 as Latin-1 and leaves XML's references in XMP. */
function text(value: unknown): string | undefined {
  if (Array.isArray(value)) return text(value[0]);
  if (typeof value === "object" && value !== null && "value" in value) return text(value.value);
  if (typeof value !== "string") return undefined;
  let out = value.slice(0, MAX_TEXT);
  if (/[\x80-\xff]/.test(out) && !/[\u0100-\uffff]/.test(out)) {
    try {
      out = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(out, "latin1"));
    } catch {
      // It was Latin-1.
    }
  }
  out = unescapeXml(out)
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  return out === "" ? undefined : out;
}

const list = (value: unknown): string[] =>
  (Array.isArray(value) ? value.slice(0, MAX_KEYWORDS) : [value]).flatMap((v) => text(v) ?? []);

/** An Exif (`2024:03:14 09:30:00`) or XMP date; one without an offset is taken as UTC. */
function date(value: unknown, offset?: unknown): string | undefined {
  const m =
    /^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d:\d\d)(:\d\d(?:\.\d+)?)?(?:GMT|UTC)?(Z|[+-]\d\d:\d\d)?/.exec(
      text(value) ?? "",
    );
  if (!m) return undefined;
  const own = /^(?:Z|[+-]\d\d:\d\d)$/.exec(text(offset) ?? "")?.[0];
  return rfc3339(`${m[1]}-${m[2]}-${m[3]}T${m[4]}${m[5] ?? ":00"}${m[6] ?? own ?? ""}`);
}

/**
 * What a photo's Exif, IPTC and XMP blocks say of it. The place it was taken is not given, only that
 * the file holds one, because it can show where a person lives. A damaged block gives nothing.
 */
export async function imageMetadata(
  bytes: Uint8Array,
  mediaType: string,
): Promise<Omit<DocumentMetadata, "mediaType">> {
  if (!readable.has(mediaType)) return {};
  const options = {
    tiff: true,
    exif: true,
    gps: true,
    xmp: true,
    iptc: true,
    mergeOutput: false,
    reviveValues: false,
    translateValues: false,
  };
  const read = async (parse: () => Promise<unknown>): Promise<Record<string, Block>> => {
    try {
      return ((await parse()) ?? {}) as Record<string, Block>;
    } catch {
      return {};
    }
  };
  let tags: Record<string, Block>;
  if (mediaType === "image/heic" || mediaType === "image/heif") {
    // Each block is read whole: a HEIF item has no 64 KB segment limit as a JPEG's has.
    const blocks = heifMetadataBlocks(bytes);
    const { exif, xmp } = blocks ?? {};
    tags = xmp ? await read(() => exifr.sidecar(xmp, options, "xmp")) : {};
    // XMP can repeat some Exif tags in a block of the same name; the camera's own win, as they do in a JPEG.
    for (const [name, own] of Object.entries(
      exif ? await read(() => exifr.parse(exif, options)) : {},
    )) {
      tags[name] = { ...tags[name], ...own };
    }
  } else {
    const data = mediaType === "image/webp" ? webpExif(bytes) : bytes;
    if (!data) return {};
    tags = await read(() => exifr.parse(data, options));
  }
  const { ifd0, exif, gps, xmp, iptc, dc } = tags;
  const first = (...values: unknown[]) => values.map(text).find((v) => v !== undefined);

  const title = first(dc?.title, iptc?.ObjectName);
  const authors = [dc?.creator, ifd0?.Artist, iptc?.Byline].map(list).find((a) => a.length > 0);
  const created =
    date(exif?.DateTimeOriginal, exif?.OffsetTimeOriginal) ??
    date(exif?.CreateDate, exif?.OffsetTimeDigitized) ??
    date(xmp?.CreateDate, exif?.OffsetTimeDigitized);
  const modified =
    date(xmp?.ModifyDate, exif?.OffsetTime) ?? date(ifd0?.ModifyDate, exif?.OffsetTime);

  const properties: NonNullable<DocumentMetadata["properties"]> = {};
  const description = first(dc?.description, ifd0?.ImageDescription, iptc?.Caption);
  if (description) properties.description = description;
  const keywords = [dc?.subject, iptc?.Keywords].map(list).find((k) => k.length > 0);
  if (keywords) properties.keywords = keywords;
  const make = first(ifd0?.Make);
  const model = first(ifd0?.Model);
  // Many makers repeat their name in the model.
  const camera =
    make && model && !model.toLowerCase().startsWith(make.toLowerCase())
      ? `${make} ${model}`
      : (model ?? make);
  if (camera) properties.camera = camera;
  const copyright = first(dc?.rights, ifd0?.Copyright, iptc?.CopyrightNotice);
  if (copyright) properties.copyright = copyright;
  if (gps?.GPSLatitude !== undefined || exif?.GPSLatitude !== undefined) {
    properties.hasLocation = true;
  }
  return {
    ...(title ? { title } : {}),
    ...(authors ? { authors } : {}),
    ...(created ? { created } : {}),
    ...(modified ? { modified } : {}),
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
  };
}
