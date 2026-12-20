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

const lines = (parts: string[]) => `${parts.join("\r\n")}\r\n`;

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
