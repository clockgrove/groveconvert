import { writeFileSync } from "node:fs";
import { buildCfb } from "../../support/cfb.ts";

const here = (name: string) => new URL(name, import.meta.url);

const utf16 = (text: string) => {
  const out = new Uint8Array((text.length + 1) * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), true);
  return out;
};

const FILETIME_EPOCH_MS = 11644473600000;

function properties(submitted: Date): Uint8Array {
  const out = new Uint8Array(32 + 16);
  const view = new DataView(out.buffer);
  const ticks = BigInt(submitted.getTime() + FILETIME_EPOCH_MS) * 10000n;
  view.setUint32(32, 0x00390040, true);
  view.setUint32(36, 6, true);
  view.setBigUint64(40, ticks, true);
  return out;
}

const html =
  "<html><body><h1>Quarterly note</h1><p>Totals are <b>up</b>.</p><ul><li>North</li><li>South</li></ul></body></html>";

writeFileSync(
  here("note.msg"),
  buildCfb([
    { name: "__substg1.0_0037001F", data: utf16("Quarterly note") },
    { name: "__substg1.0_0C1A001F", data: utf16("Ada Lovelace") },
    { name: "__substg1.0_0C1F001F", data: utf16("ada@example.com") },
    { name: "__substg1.0_1000001F", data: utf16("Quarterly note\r\nTotals are up.") },
    { name: "__substg1.0_10130102", data: new TextEncoder().encode(html) },
    { name: "__properties_version1.0", data: properties(new Date("2024-03-05T09:30:00Z")) },
  ]),
);

const lines = (parts: string[]) => `${parts.join("\n")}\n`;

/** A chain of messages, each carrying the next as an attachment. */
function nested(level: number, last: number): string {
  const head = [
    "From: Chain <chain@example.com>",
    "To: Reader <reader@example.com>",
    `Subject: Level ${level}`,
    "MIME-Version: 1.0",
  ];
  if (level === last) {
    return lines([...head, "Content-Type: text/plain; charset=utf-8", "", `Level ${level} body.`]);
  }
  return lines([
    ...head,
    `Content-Type: multipart/mixed; boundary="b${level}"`,
    "",
    `--b${level}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    `Level ${level} body.`,
    `--b${level}`,
    "Content-Type: message/rfc822",
    `Content-Disposition: attachment; filename="level${level + 1}.eml"`,
    "",
    nested(level + 1, last).trimEnd(),
    `--b${level}--`,
  ]);
}

writeFileSync(here("nested.eml"), nested(1, 6));

const rtfHtml =
  '<html><body><h1>Release notes</h1><p>Read <a href="https://example.com/notes">the notes</a>.</p></body></html>';
const rtfBody = rtfHtml
  .split(/(<[^>]+>)/)
  .map((part) => (part.startsWith("<") ? `{\\*\\htmltag64 ${part}}` : part))
  .join("");
const rtf = `{\\rtf1\\ansi\\ansicpg1252\\fromhtml1 \\deff0{\\fonttbl{\\f0\\fnil\\fcharset0 Calibri;}}\n${rtfBody}}`;

/** PR_RTF_COMPRESSED in its stored (MELA) form. */
function storedRtf(text: string): Uint8Array {
  const raw = new TextEncoder().encode(text);
  const out = new Uint8Array(16 + raw.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, raw.length + 12, true);
  view.setUint32(4, raw.length, true);
  view.setUint32(8, 0x414c454d, true);
  out.set(raw, 16);
  return out;
}

const csv = new TextEncoder().encode("Region,Revenue\nNorth,12\nSouth,9");
const attachmentProperties = new Uint8Array(8);

writeFileSync(
  here("rtf.msg"),
  buildCfb([
    { name: "__substg1.0_0037001F", data: utf16("Release notes") },
    { name: "__substg1.0_0C1A001F", data: utf16("Grace Hopper") },
    { name: "__substg1.0_0C1F001F", data: utf16("grace@example.com") },
    { name: "__substg1.0_10090102", data: storedRtf(rtf) },
    { name: "__properties_version1.0", data: properties(new Date("2024-04-01T12:00:00Z")) },
    {
      name: "__attach_version1.0_#00000000",
      data: new Uint8Array(0),
      children: [
        { name: "__substg1.0_3707001F", data: utf16("regions.csv") },
        { name: "__substg1.0_370E001F", data: utf16("text/csv") },
        { name: "__substg1.0_37010102", data: csv },
        { name: "__properties_version1.0", data: attachmentProperties },
      ],
    },
  ]),
);
