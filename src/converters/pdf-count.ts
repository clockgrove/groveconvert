import type { LiteParseModule } from "../liteparse-types.ts";

/** Complexity and rendered pages omit unreadable objects. Only totalPages counts the source tree. */
export async function pdfPageCount(mod: LiteParseModule, bytes: Uint8Array): Promise<number> {
  const probe = new mod.LiteParse({
    // Request a page beyond PDFium's signed page count so no page content is extracted.
    targetPages: "4294967295",
    maxPages: 1,
    ocrEnabled: false,
    imageMode: "off",
    quiet: true,
    continueOnPageError: true,
  });
  return (await probe.parse(bytes)).totalPages;
}
