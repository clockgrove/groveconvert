import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { zipSync } from "fflate";
import { convert } from "../src/convert.ts";
import { detectMediaType } from "../src/detect.ts";
import { markdownToText } from "../src/plain.ts";
import { textPdf } from "./support/text-pdf.ts";

const declarations = [
  { name: "a.txt", type: "text/plain" },
  { name: "a.md", type: "text/markdown" },
  { hints: { mediaType: "text/plain" }, type: "text/plain" },
  { hints: { mediaType: "text/markdown" }, type: "text/markdown" },
];
const prose = " is on the hinges, and the rest is ordinary text.\n".repeat(3);

test("Reported prefixes survive detection and conversion", async () => {
  for (const prefix of ["%PDF-1.7", "PK\x03\x04", "%!PS", "{\\rtf1"]) {
    const source = prefix + prose;
    const bytes = Buffer.from(source);
    for (const { name, hints, type } of declarations) {
      assert.equal(await detectMediaType(bytes, name, hints), type, prefix);
      const doc = await convert(bytes, { name, hints });
      assert.equal(doc.metadata.mediaType, type);
      assert.equal(markdownToText(doc.markdown), source.replaceAll("\n", ""));
    }
  }
});

test("Other signatures followed by prose respect declared text", async () => {
  for (const prefix of [
    "!<arch>\n",
    "#!AMR\n",
    "#!AMR-WB\n",
    "%!\n",
    "%!PS-Adobe-3.0\n",
    "-----BEGIN PGP MESSAGE-----\n",
    "BZh91AY&SY",
    "REGEDIT4\r\n",
    "Windows Registry Editor Version 5.00\r\n",
    "solid cube\nfacet normal ",
    "solid cube\nendsolid ",
    "%PDF-1.7\n",
  ]) {
    for (const { name, hints, type } of declarations) {
      assert.equal(await detectMediaType(Buffer.from(prefix + prose), name, hints), type, prefix);
    }
  }
});

test("Real formats outweigh text declarations", async () => {
  const cases: [Uint8Array, string][] = [
    [textPdf([["ASCII only"]]), "application/pdf"],
    [readFileSync(new URL("fixtures/pdf/permissions.pdf", import.meta.url)), "application/pdf"],
    [Buffer.from("{\\rtf1\\ansi Hello}"), "application/rtf"],
    [
      readFileSync(new URL("fixtures/office/report.docx", import.meta.url)),
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
    [zipSync({ "note.txt": Buffer.from(prose) }), "application/zip"],
    [Buffer.from("#!AMR\n" + "|".repeat(100)), "audio/amr"],
  ];
  for (const { name, hints } of declarations) {
    for (const [bytes, type] of cases)
      assert.equal(await detectMediaType(bytes, name, hints), type);
    for (const [source, mediaType] of [
      ["%!PS-Adobe-3.0\n72 72 moveto 144 144 lineto stroke\nshowpage\n", "application/postscript"],
      ["%!PS\n(hello) print\n", "application/postscript"],
      ["REGEDIT4\r\n\r\n[HKEY_CURRENT_USER]\r\n", "application/x-ms-regedit"],
      ["solid empty\nendsolid empty\n", "model/stl"],
      [
        "!<arch>\na.txt/          0           0     0     644     2         `\nhi",
        "application/x-unix-archive",
      ],
      ["-----BEGIN PGP MESSAGE-----\n\nhQEMA\n", "application/pgp-encrypted"],
    ] as const) {
      await assert.rejects(detectMediaType(Buffer.from(source), name, hints), {
        code: "unsupported_media",
        details: { mediaType },
      });
    }
  }
});

test("Damaged PDFs still reach the PDF converter", async () => {
  for (const options of [{ name: "a.pdf" }, { hints: { mediaType: "application/pdf" } }]) {
    for (const bytes of [Buffer.from("%PDF-1.7" + prose), textPdf([["cut"]]).slice(0, 24)]) {
      assert.equal(await detectMediaType(bytes, options.name, options.hints), "application/pdf");
      await assert.rejects(convert(bytes, options), {
        code: "convert_failed",
      });
    }
  }
});
