import { deflateSync } from "node:zlib";

/** A PDF with the given lines of Helvetica text on each page; ASCII only. */
export function textPdf(
  pages: readonly (readonly string[])[],
  { compress = false, padding = 0 } = {},
): Uint8Array {
  const objects = [
    `<</Type/Catalog/Pages 2 0 R>>${" ".repeat(padding)}`,
    `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}]>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  ];
  pages.forEach((lines, i) => {
    const escaped = lines.map((l) => `(${l.replace(/[\\()]/g, "\\$&")}) Tj 0 -24 Td`);
    const content = `BT /F1 11 Tf 72 720 Td ${escaped.join(" ")} ET`;
    const stream = compress ? deflateSync(content).toString("latin1") : content;
    const filter = compress ? "/Filter/FlateDecode" : "";
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`,
      `<</Length ${stream.length}${filter}>>stream\n${stream}\nendstream`,
    );
  });
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
