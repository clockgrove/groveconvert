import { createRequire } from "node:module";
import { crc32, deflateSync } from "node:zlib";
import { heifPeer, loadPeer } from "./peers.ts";

interface HeifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (shown: { data: Uint8ClampedArray; width: number; height: number } | null) => void,
  ): void;
  free(): void;
}

export interface HeifDecoderModule {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
}

const require = createRequire(import.meta.url);

/** Loads the optional decoder once; undefined when it is not installed or fails to load. */
export function loadHeifDecoder(): Promise<HeifDecoderModule | undefined> {
  return loadPeer(heifPeer, async () => require("libheif-js/wasm-bundle") as HeifDecoderModule);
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
  const images = new decoder.HeifDecoder().decode(bytes);
  try {
    const image = images.find((i) => i.is_primary()) ?? images[0];
    if (!image) throw new Error("the file holds no picture");
    const width = image.get_width();
    const height = image.get_height();
    const shown = await new Promise<{
      data: Uint8ClampedArray;
      width: number;
      height: number;
    } | null>((resolve) =>
      image.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, resolve),
    );
    if (!shown) throw new Error("the picture could not be decoded");
    return encodePng(shown.data, shown.width, shown.height);
  } finally {
    for (const image of images) image.free();
  }
}
