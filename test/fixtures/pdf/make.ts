// Writes the PDF fixtures next to this file: `node test/fixtures/pdf/make.ts`.
import { writeFileSync } from "node:fs";

interface Options {
  /** Extra entries in the catalog dictionary. */
  catalog?: string;
  /** Extra entries in the trailer dictionary. */
  trailer?: string;
  info?: string;
}

/** One content stream per page; `null` leaves the page without a text layer. */
function build(pages: (string[] | null)[], options: Options = {}): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  add(""); // 1: catalog, filled below
  add(""); // 2: page tree, filled below
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"); // 3
  const kids: number[] = [];
  for (const lines of pages) {
    const pageId = objects.length + 1;
    kids.push(pageId);
    const resources = "/Resources << /Font << /F1 3 0 R >> >>";
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${resources} /Contents ${pageId + 1} 0 R >>`,
    );
    const content = lines
      ? `BT\n/F1 12 Tf\n${lines
          .map((l, i) => `1 0 0 1 72 ${720 - i * 24} Tm\n(${l}) Tj`)
          .join("\n")}\nET`
      : "q\n0.9 g\n72 72 468 648 re\nf\nQ";
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  objects[0] = `<< /Type /Catalog /Pages 2 0 R ${options.catalog ?? ""} >>`;
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let infoRef = "";
  if (options.info) infoRef = `/Info ${add(options.info)} 0 R`;

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${infoRef} ${options.trailer ?? ""} >>\n`;
  out += `startxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const dir = new URL("./", import.meta.url);
const write = (name: string, pdf: Buffer) => writeFileSync(new URL(name, dir), pdf);

write(
  "report.pdf",
  build(
    [
      ["Quarterly report", "Revenue grew steadily across all regions."],
      ["Costs stayed flat while headcount held steady."],
    ],
    {
      info: "<< /Title (Quarterly report) /Author (Ada Lovelace) /Subject (Finance) /Creator (make.ts) /CreationDate (D:20240115103000+01'00') /ModDate (D:20240201080000Z) >>",
    },
  ),
);
write("scanned.pdf", build([null]));
write(
  "js.pdf",
  build([["Hello from a page with a script."]], {
    catalog: "/OpenAction << /S /JavaScript /JS (app.alert\\('hi'\\)) >>",
  }),
);
write(
  "encrypted.pdf",
  build([["Secret text."]], {
    trailer:
      "/Encrypt << /Filter /Standard /V 1 /R 2 /O (0123456789abcdef0123456789abcdef) /U (0123456789abcdef0123456789abcdef) /P -4 >> /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>]",
  }),
);
