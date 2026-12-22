import { createRequire } from "node:module";
import { crc32, deflateSync } from "node:zlib";
import { heifPeer, loadPeer } from "./peers.ts";

interface HeifImage {
  handle: unknown;
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  free(): void;
}

interface HeifChannel {
  id: unknown;
  width: number;
  height: number;
  stride: number;
  data: Uint8Array;
}

/** The parts of libheif-js's Emscripten module this file uses; the version is pinned in `src/peers.ts`. */
export interface HeifDecoderModule {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  heif_js_decode_image2(
    handle: unknown,
    colorspace: unknown,
    chroma: unknown,
  ): Promise<{ code?: unknown; image: unknown; channels: HeifChannel[] } | null | undefined>;
  heif_image_release(image: unknown): void;
  heif_colorspace: { heif_colorspace_RGB: unknown };
  heif_chroma: { heif_chroma_interleaved_RGBA: unknown };
  heif_channel: { heif_channel_interleaved: unknown };
}

type HeifFactory = (options: { print(): void; printErr(): void }) => HeifDecoderModule;

const require = createRequire(import.meta.url);

/** Loads the optional decoder once; undefined when it is not installed or fails to load. */
export function loadHeifDecoder(): Promise<HeifDecoderModule | undefined> {
  return loadPeer(heifPeer, async () => {
    // The module's own output goes nowhere: standard output carries only the document (and the MCP server's JSON-RPC).
    const factory = require("libheif-js/libheif-wasm/libheif-bundle.js") as HeifFactory;
    return factory({ print: () => {}, printErr: () => {} });
  });
}

const chunk = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])));
  return Buffer.concat([head, body, crc]);
};

/** An 8-bit RGB PNG; the alpha channel is dropped, not blended. */
function encodePng(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0, out = 0; y < height; y++) {
    out++;
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      rows[out++] = rgba[at] ?? 0;
      rows[out++] = rgba[at + 1] ?? 0;
      rows[out++] = rgba[at + 2] ?? 0;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(rows)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

/** The main picture of a HEIC or HEIF file as a PNG, turned and mirrored as the file says. Throws when there is none or it cannot be shown. */
export async function heifToPng(
  decoder: HeifDecoderModule,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const images = quietly(() => new decoder.HeifDecoder().decode(bytes));
  try {
    const image = images.find((i) => i.is_primary()) ?? images[0];
    if (!image) throw new Error("the file holds no picture");
    const width = image.get_width();
    const height = image.get_height();
    // As libheif-js's `display` does, without its `console.log` on failure.
    const decoded = await decoder.heif_js_decode_image2(
      image.handle,
      decoder.heif_colorspace.heif_colorspace_RGB,
      decoder.heif_chroma.heif_chroma_interleaved_RGBA,
    );
    if (!decoded || decoded.code) throw new Error("the picture could not be decoded");
    try {
      const channel = decoded.channels.find(
        (c) => c.id === decoder.heif_channel.heif_channel_interleaved,
      );
      if (!channel || channel.width !== width || channel.height !== height) {
        throw new Error("the picture could not be decoded");
      }
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let y = 0; y < height; y++) {
        const from = y * channel.stride;
        rgba.set(channel.data.subarray(from, from + width * 4), y * width * 4);
      }
      return encodePng(rgba, width, height);
    } finally {
      decoder.heif_image_release(decoded.image);
    }
  } finally {
    for (const image of images) image.free();
  }
}

/** Runs `parse` with `console.log` silenced: libheif-js's decoder reports a file it cannot read there, on standard output. */
function quietly<T>(parse: () => T): T {
  const log = console.log;
  console.log = () => {};
  try {
    return parse();
  } finally {
    console.log = log;
  }
}
