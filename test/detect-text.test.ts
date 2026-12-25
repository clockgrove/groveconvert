import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileTypeFromBuffer } from "file-type";
import { convert } from "../src/convert.ts";
import { detectMediaType } from "../src/detect.ts";
import { mediaFolder, skip } from "./support/media.ts";

const { make } = mediaFolder();
const prose = "a plain sentence. ".repeat(30);

/** A text with these letters at these places. */
function textWith(...parts: [at: number, letters: string][]): string {
  let s = prose;
  for (const [at, letters] of parts) s = s.slice(0, at) + letters + s.slice(at + letters.length);
  return s;
}

const issueText = `G${prose}`.slice(0, 188) + "G" + `G${prose}`.slice(189);

test("the issue bytes are text/plain with a hint, with a name and with neither", async () => {
  const bytes = Buffer.from(issueText);
  assert.equal(await detectMediaType(bytes, undefined, { mediaType: "text/plain" }), "text/plain");
  assert.equal(await detectMediaType(bytes, "a.txt"), "text/plain");
  assert.equal(await detectMediaType(bytes), "text/plain");
});

test("convert reads a text with a G at bytes 0 and 188", async () => {
  const doc = await convert(Buffer.from(issueText), { hints: { mediaType: "text/plain" } });
  assert.equal(doc.markdown.trim(), issueText.trim());
});

test("a real MPEG transport stream is video/mp2t with and without a name", { skip }, async () => {
  const picture = ["-f", "lavfi", "-i", "testsrc=size=64x48:duration=2:rate=25"];
  for (const [file, ...args] of [["a.ts"], ["b.m2ts", "-mpegts_m2ts_mode", "1"]] as const) {
    const bytes = new Uint8Array(
      readFileSync(make(file, ...picture, "-c:v", "mpeg2video", ...args, "-f", "mpegts")),
    );
    // From a later packet too, as in a recording that was cut.
    const packet = file === "a.ts" ? 188 : 192;
    for (const stream of [bytes, bytes.subarray(packet * 5)]) {
      for (const name of [undefined, file, "a.txt"]) {
        assert.equal(await detectMediaType(stream, name), "video/mp2t", `${file} as ${name}`);
      }
      assert.equal(
        await detectMediaType(stream, undefined, { mediaType: "text/plain" }),
        "video/mp2t",
      );
    }
  }
});

/** Every signature in file-type 22.4.0 that is made of characters a text can hold, by the type it gives. */
const signatures: [type: string, ...parts: [at: number, letters: string][]][] = [
  ["application/dicom", [128, "DICM"]],
  ["application/lzip", [0, "LZIP"]],
  ["application/ogg", [0, "OggS"]],
  ["application/pdf", [0, "%PDF"]],
  ["application/postscript", [0, "%!"]],
  ["application/vnd.apache.parquet", [0, "PAR1"]],
  ["application/vnd.apache.parquet", [0, "PARE"]],
  ["application/vnd.iccprofile", [36, "acsp"]],
  ["application/vnd.ms-cab-compressed", [0, "MSCF"]],
  ["application/vnd.ms-cab-compressed", [0, "ISc("]],
  ["application/vnd.ms-htmlhelp", [0, "ITSF"]],
  ["application/vnd.ms-outlook", [0, "!BDN"]],
  ["application/vnd.rn-realmedia", [0, ".RMF"]],
  ["application/x-ace-compressed", [7, "**ACE**"]],
  ["application/x-blender", [0, "BLENDER"]],
  ["application/x-bzip2", [0, "BZh"]],
  ["application/x-cpio", [0, "070701"]],
  ["application/x-cpio", [0, "070702"]],
  ["application/x-cpio", [0, "070707"]],
  ["application/x-ft-draco", [0, "DRACO"]],
  ["application/x-ft-windows-registry-hive", [0, "regf"]],
  ["application/x-google-chrome-extension", [0, "Cr24"]],
  ["application/x-iso9660-image", [32769, "CD001"]],
  ...["lh0", "lh1", "lh2", "lh3", "lh4", "lh5", "lh6", "lh7", "lzs", "lz4", "lz5", "lhd"].map(
    (method): [string, [number, string]] => ["application/x-lzh-compressed", [2, `-${method}-`]],
  ),
  ["application/x-mobipocket-ebook", [60, "BOOKMOBI"]],
  ["application/x-msdownload", [0, "MZ"]],
  ["application/x-shockwave-flash", [0, "CWS"]],
  ["application/x-shockwave-flash", [0, "FWS"]],
  ["application/x-spss-sav", [0, "$FL2"]],
  ["application/x-spss-sav", [0, "$FL3"]],
  ["application/x-sqlite3", [0, "SQLi"]],
  ["application/x-tar", [257, "ustar "]],
  ["application/x-unix-archive", [0, "!<arch>"]],
  ["audio/aiff", [0, "FORM"], [8, "AIFF"]],
  ["audio/aiff", [0, "FORM"], [8, "AIFC"]],
  ["audio/amr", [0, "#!AMR"]],
  ["audio/ape", [0, "MAC "]],
  ["audio/flac", [0, "fLaC"]],
  ["audio/midi", [0, "MThd"]],
  ["audio/mp4", [4, "ftypM4B "]],
  ["audio/mpeg", [0, "ID3"]],
  ["audio/ogg", [0, "OggS"], [28, "Speex  "]],
  ["audio/ogg; codecs=opus", [0, "OggS"], [28, "OpusHead"]],
  ["audio/qcelp", [0, "RIFF"], [8, "QLCM"]],
  ["audio/wav", [0, "RIFF"], [8, "WAVE"]],
  ["audio/wavpack", [0, "wvpk"]],
  ["audio/x-dff", [0, "FRM8"], [12, "DSD "]],
  ["audio/x-dsf", [0, "DSD "]],
  ["audio/x-it", [0, "IMPM"]],
  ["audio/x-m4a", [4, "ftypM4A "]],
  ["audio/x-musepack", [0, "MP+"]],
  ["audio/x-musepack", [0, "MPCK"]],
  ["audio/x-s3m", [44, "SCRM"]],
  ["audio/x-voc", [0, "Creative Voice File"]],
  ["audio/x-xm", [0, "Extended Module:"]],
  ["font/collection", [0, "ttcf"]],
  ["font/woff", [0, "wOFFOTTO"]],
  ["font/woff2", [0, "wOF2OTTO"]],
  ["image/avif", [4, "ftypavif"]],
  ["image/bmp", [0, "BM"]],
  ["image/flif", [0, "FLIF"]],
  ["image/gif", [0, "GIF"]],
  ["image/heic", [4, "ftypheic"]],
  ["image/heic-sequence", [4, "ftyphevc"]],
  ["image/heif", [4, "ftypmif1"]],
  ["image/heif-sequence", [4, "ftypmsf1"]],
  ["image/icns", [0, "icns"]],
  ["image/vnd.adobe.photoshop", [0, "8BPS"]],
  ["image/vnd.dwg", [0, "AC1015"]],
  ["image/webp", [0, "RIFF"], [8, "WEBP"]],
  ["image/x-canon-cr3", [4, "ftypcrx "]],
  ["image/x-fujifilm-raf", [0, "FUJIFILMCCD-RAW"]],
  ["image/x-xcf", [0, "gimp xcf "]],
  ["model/stl", [0, "solid "]],
  ["video/3gpp", [4, "ftyp3gp4"]],
  ["video/3gpp2", [4, "ftyp3g2a"]],
  ["video/mp2t", [0, "G"], [188, "G"]],
  ["video/mp2t", [4, "G"], [196, "G"]],
  ["video/mp4", [4, "ftypisom"]],
  ["video/quicktime", [4, "ftypqt  "]],
  ["video/quicktime", [4, "free"]],
  ["video/quicktime", [4, "mdat"]],
  ["video/quicktime", [4, "moov"]],
  ["video/quicktime", [4, "wide"]],
  ["video/vnd.avi", [0, "RIFF"], [8, "AVI"]],
  ["video/x-m4v", [4, "ftypM4V "]],
];

test("no text is taken for a binary format by a few signature letters in it", async () => {
  const types = signatures.map(([type]) => type);
  assert.deepEqual(types, [...types].sort(), "the list is sorted by type");
  for (const [type, ...parts] of signatures) {
    let text = textWith(...parts);
    const last = parts.at(-1)?.[0] ?? 0;
    if (last > prose.length) text = prose.repeat(100).slice(0, last) + parts[0]?.[1] + prose;
    const label = `${type}: ${JSON.stringify(parts)}`;
    // The case is a real one: file-type alone takes this text for the binary format.
    assert.equal((await fileTypeFromBuffer(Buffer.from(text)))?.mime, type, label);
    for (const bytes of [
      Buffer.from(text),
      Buffer.from(`\uFEFF${text}`),
      Buffer.from(`${text}Café in Zürich, 東京.`),
      Buffer.from(`${text}Un café à Zürich, déjà.`, "latin1"),
    ]) {
      assert.equal(await detectMediaType(bytes), "text/plain", label);
      assert.equal(await detectMediaType(bytes, "a.txt"), "text/plain", label);
      const hints = { mediaType: "text/plain" };
      assert.equal(await detectMediaType(bytes, undefined, hints), "text/plain", label);
    }
  }
});

test("signature letters in UTF-16 text, in text of other encodings and in short or cut text stay text", async () => {
  const utf16 = (s: string) => Buffer.from(s, "utf16le");
  const at = (i: number, s = prose) => `${s.slice(0, i)}G${s.slice(i + 1)}`;
  // `G` at bytes 0 and 188, and after a byte order mark at bytes 4 and 196.
  const cases: [string, Uint8Array][] = [
    ["UTF-16LE", utf16(at(94, at(0)))],
    ["UTF-16LE with a BOM", utf16(`\uFEFF${at(97, at(1))}`)],
    ["UTF-16LE with a no-break space at byte 8192", utf16(at(94, at(0, "\u00A0".repeat(5000))))],
    ["Shift-JIS", Buffer.from([0x42, 0x4d, ...Array(20).fill([0x82, 0xa0, 0x82, 0xc6]).flat()])],
    ["Latin-1, as ARJ", Buffer.from("`êtes-vous là` demande le café", "latin1")],
    ["Latin-1, as cpio", Buffer.from("Çq est une faute de frappe, déjà vue", "latin1")],
    ["Latin-1, as MP3", Buffer.from("ÿûa sont des lettres très rares", "latin1")],
    ["short", Buffer.from("BMW")],
    ["a character over the 8 KB that are read", Buffer.from(`BM${"é".repeat(8000)}`)],
    ["the same, one byte on", Buffer.from(`BMW${"東京".repeat(4000)}`)],
    ["short Latin-1, a guess for any detector", Buffer.from("GIF résumé", "latin1")],
    ["short Cyrillic in code page 866", Buffer.from([0x42, 0x4d, 0x20, 0x90, 0x80, 0x87])],
    ["a stray control character", Buffer.from(`${issueText}\x07${issueText}`)],
  ];
  for (const [label, bytes] of cases) {
    assert.ok(await fileTypeFromBuffer(bytes), label);
    assert.equal(await detectMediaType(bytes), "text/plain", label);
    assert.equal(await detectMediaType(bytes, "a.txt"), "text/plain", label);
  }
  assert.equal(await detectMediaType(Buffer.from("GIF,name\n1,a\n"), "a.csv"), "text/csv");
  assert.equal(await detectMediaType(Buffer.from("%!TEX root = a.tex\n")), "text/plain");
});

test("a format that is itself written as text keeps its type", async () => {
  for (const [text, type] of [
    ["%!PS-Adobe-3.0\n%%Pages: 1\n", "application/postscript"],
    ["%!\n72 72 moveto 144 144 lineto stroke\nshowpage\n", "application/postscript"],
    ["%! A line\n72 72 moveto 144 144 lineto stroke\nshowpage\n", "application/postscript"],
    ["%!FontType1-1.0: Name 001.000\n", "application/postscript"],
    ["-----BEGIN PGP MESSAGE-----\n\nhQEMA\n", "application/pgp-encrypted"],
    ["REGEDIT4\r\n\r\n[HKEY_CURRENT_USER]\r\n", "application/x-ms-regedit"],
    ["solid cube\n  facet normal 0 0 1\n    outer loop\n", "model/stl"],
    ["solid cube\r\n\tfacet  normal 0 0 1\r\n", "model/stl"],
    ["solid empty\nendsolid empty\n", "model/stl"],
    [
      "!<arch>\na.txt/          0           0     0     644     2         `\nhi",
      "application/x-unix-archive",
    ],
  ] as const) {
    await assert.rejects(detectMediaType(Buffer.from(text)), { details: { mediaType: type } });
  }
  assert.equal(await detectMediaType(Buffer.from("%PDF-1.7\n%%EOF\n"), "a.txt"), "application/pdf");
});

test("an AMR stream of no-data frames is audio/amr", async () => {
  // Only no-data frames, each the character `|`.
  for (const header of ["#!AMR\n", "#!AMR-WB\n"]) {
    const stream = Buffer.from(header + "|".repeat(100));
    assert.equal(await detectMediaType(stream), "audio/amr");
    assert.equal(await detectMediaType(stream, "a.amr"), "audio/amr");
  }
});

test("a progress log that opens with signature letters stays text", async () => {
  const progress =
    "GIF conversion 10%\b\b\b20%, then on to the next of the files that are left to read\n";
  for (const bytes of [Buffer.from(progress), Buffer.from(`${progress}déjà lu\n`, "latin1")]) {
    assert.equal(await detectMediaType(bytes), "text/plain");
    assert.equal(
      await detectMediaType(bytes, undefined, { mediaType: "text/plain" }),
      "text/plain",
    );
  }
});
