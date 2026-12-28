import { readFileSync } from "node:fs";

// Leave the three-page tree and byte offsets intact, but reference a missing object.
export function damagedPdf(page: 2 | 3) {
  const bytes = readFileSync(new URL("../../benchmark/files/deck.pdf", import.meta.url));
  const kids = "/Kids[ 1 0 R 10 0 R 28 0 R ]";
  const start = bytes.indexOf(kids);
  if (start < 0) throw new Error("deck.pdf page tree changed");
  bytes.write("99", start + kids.indexOf(page === 2 ? "10" : "28"));
  return bytes;
}
