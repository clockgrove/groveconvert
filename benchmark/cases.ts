/**
 * The benchmark's documents and what they say. `generate.ts` writes the files from these, so the
 * correct text, tables and positions are known without asking any converter.
 *
 * Text may hold `<b>`, `<i>` and `<sup>`; the correct text is the text without the tags, in which
 * `score.ts` keeps a superscript apart from the word before it.
 */
export type Block =
  | { h: 1 | 2 | 3; text: string }
  | { p: string }
  | { list: string[] }
  | { table: string[][]; ruled?: boolean };

/** What an anchor calls the part's place: a page, a slide or a sheet. */
export type Place = "page" | "slide" | "sheet";

export interface Part {
  /** The sheet's name; pages and slides are numbered. */
  name?: string;
  blocks: Block[];
}

export interface BenchmarkFile {
  file: string;
  /** Unset when the format has no pages, slides or sheets: anchors then name the section. */
  place?: Place;
}

export interface Case {
  id: string;
  /** What a converter must get right here. */
  tests: string;
  parts: Part[];
  /** Lines printed on every page; they count as text but not towards the order. */
  running?: string[];
  files: BenchmarkFile[];
}

const invoice = (n: number, customer: string, rows: [string, string, string][], total: string) => ({
  blocks: [
    { h: 1, text: `Invoice INV-20${n}` },
    { p: `Bill to: ${customer}` },
    { p: `Issued 2026-03-${n}. Payment is due within thirty days.` },
    { table: [["Description", "Hours", "Amount"], ...rows], ruled: true },
    { p: `Total due: ${total}` },
  ] satisfies Block[],
});

const invoices: Part[] = [
  invoice(
    14,
    "Harbour Lights Bakery",
    [
      ["Oven inspection", "3.5", "$437.50"],
      ["Replacement thermostat", "1", "$189.95"],
    ],
    "$627.45",
  ),
  invoice(
    15,
    "Cedar Street Clinic",
    [
      ["Air filter service", "2", "$250.00"],
      ["Duct cleaning", "6.25", "$781.25"],
    ],
    "$1,031.25",
  ),
];

const policy: Part[] = [
  {
    blocks: [
      { h: 1, text: "Travel Policy" },
      { p: "This policy applies to every employee who travels for work, including contractors." },
      { h: 2, text: "Booking" },
      { p: "Book flights at least <b>fourteen days</b> ahead and choose the lowest logical fare." },
      {
        list: [
          "Economy class for flights under six hours",
          "Premium economy for longer flights",
          "Business class only with written approval",
        ],
      },
      { h: 2, text: "Daily allowance" },
      { p: "The allowance covers meals and small costs. It depends on the city." },
      {
        table: [
          ["City", "Meals", "Lodging"],
          ["Lisbon", "62.00", "145.00"],
          ["Toronto", "78.50", "210.00"],
          ["Osaka", "71.25", "188.00"],
        ],
        ruled: true,
      },
    ],
  },
  {
    blocks: [
      { h: 2, text: "Expenses" },
      {
        p: "Submit receipts within ten days of returning. Late claims need a director's signature.",
      },
      { h: 3, text: "Receipts" },
      { p: "Photograph each receipt so that the <i>date</i>, vendor and total are readable." },
      { h: 3, text: "Exceptions" },
      { p: "Lost receipts are accepted twice a year for amounts below 25.00." },
      { h: 2, text: "Contact" },
      { p: "Questions go to the travel desk, which answers within one working day." },
    ],
  },
];

const paper: Part[] = [
  {
    blocks: [
      { h: 1, text: "Tidal Mixing in Narrow Straits" },
      {
        p: "We measured currents at eleven moorings over two spring tides. Mixing was strongest near the sill, where the flow separates from the bed and forms a turbulent wake that persists for most of the ebb.",
      },
      { h: 2, text: "Methods" },
      {
        p: "Each mooring carried a current meter and four thermistors. Data were averaged over ten minutes. Dissipation was estimated from the vertical shear, with an uncertainty near twenty percent in calm conditions.",
      },
      {
        p: "Calibration followed the usual laboratory procedure before and after the cruise. No sensor drifted by more than two millikelvin during the forty days of deployment.",
      },
      { h: 2, text: "Results" },
      {
        p: "Peak dissipation reached 3.1 microwatts per kilogram during the strongest ebb. The wake extended <b>four kilometres</b> downstream and carried a volume of 10<sup>6</sup> cubic metres each cycle.",
      },
      {
        p: "Stratification returned within three hours of slack water. This recovery was faster than models predict, which suggests that lateral exchange feeds dense water back into the channel.",
      },
      { h: 2, text: "Discussion" },
      {
        p: "Our estimate exceeds earlier values because those surveys missed the ebb maximum. Longer records will show whether neap tides produce any lasting change in the deep basin.",
      },
    ],
  },
];

const statement: Part[] = [
  {
    blocks: [
      { h: 1, text: "Consolidated Balance Sheet" },
      { p: "In thousands of dollars, at 31 December." },
      {
        table: [
          ["", "Note", "2025", "2024"],
          ["Cash and equivalents", "4", "18,204", "15,977"],
          ["Trade receivables", "5", "9,310", "8,846"],
          ["Inventories", "", "4,125", "4,602"],
          ["Total current assets", "", "31,639", "29,425"],
          ["Property and equipment", "7", "52,870", "49,318"],
          ["Goodwill", "8", "12,400", "12,400"],
          ["Accumulated losses", "", "(3,815)", "(6,092)"],
          ["Total assets", "", "93,094", "85,051"],
        ],
      },
      { p: "The notes on pages 14 to 39 form part of these statements." },
    ],
  },
];

const ledgerRows = Array.from({ length: 24 }, (_, i): string[] => [
  `2026-0${1 + (i % 9)}-${String(1 + ((i * 7) % 28)).padStart(2, "0")}`,
  `TX${4100 + i * 13}`,
  ["Rent", "Payroll", "Supplies", "Utilities", "Insurance"][i % 5] as string,
  i % 3 === 0 ? "" : (120.35 + i * 41.7).toFixed(2),
  i % 3 === 0 ? (980.1 + i * 57.3).toFixed(2) : "",
  (10250.5 + i * 133.25).toFixed(2),
]);
const ledger: Part[] = [
  {
    blocks: [
      { h: 1, text: "General Ledger" },
      {
        table: [["Date", "Reference", "Account", "Debit", "Credit", "Balance"], ...ledgerRows],
        ruled: true,
      },
    ],
  },
];

const letter: Part[] = [
  {
    blocks: [
      { h: 1, text: "Lease Renewal" },
      { p: "Dear Ms Okafor," },
      {
        p: "Thank you for your letter of 9 February. We are pleased to renew the lease of the workshop at 27 Quay Road for a further three years from 1 June 2026.",
      },
      {
        p: "The monthly rent will be $2,340.00, payable on the first working day. The deposit of $4,680.00 that we already hold will carry over.",
      },
      { p: "Please sign both copies and return one of them to this office before 15 April." },
      { p: "Yours sincerely," },
      { p: "Martin Vale, Estate Manager" },
    ],
  },
];

const workbook: Part[] = [
  {
    name: "Sales",
    blocks: [
      {
        table: [
          ["Region", "Units", "Revenue", "Share", "Closed"],
          ["North", "1,204", "$48,160.00", "41.3%", "2026-03-14"],
          ["South", "877", "$35,080.50", "30.1%", "2026-03-19"],
          ["West", "834", "$33,360.25", "28.6%", "2026-04-02"],
        ],
      },
    ],
  },
  {
    name: "Offices",
    blocks: [
      {
        table: [
          ["Office", "Postcode", "Opens"],
          ["Boston", "02134", "08:30:00"],
          ["Leeds", "00917", "09:15:00"],
        ],
      },
    ],
  },
];

const deck: Part[] = [
  {
    blocks: [
      { h: 1, text: "Warehouse Move" },
      { p: "Steering group update for the second quarter" },
    ],
  },
  {
    blocks: [
      { h: 1, text: "What changed" },
      { list: ["New site signed in April", "Racking arrives in May", "Old site closes in July"] },
    ],
  },
  {
    blocks: [
      { h: 1, text: "Costs" },
      {
        table: [
          ["Item", "Budget", "Forecast"],
          ["Racking", "64,000", "61,250"],
          ["Movers", "18,500", "21,900"],
        ],
      },
    ],
  },
];

const newsletter: Part[] = [
  {
    blocks: [
      { h: 1, text: "Your order has shipped" },
      { p: "Hello Priya, two parcels left our depot this morning." },
      {
        table: [
          ["Product", "Quantity", "Price"],
          ["Walnut shelf", "2", "$84.00"],
          ["Steel bracket", "8", "$3.75"],
        ],
      },
      { p: "Reply to this message if anything is missing." },
    ],
  },
];

export const cases: Case[] = [
  {
    id: "invoices",
    tests: "pages with the same layout: no line may be dropped as a repeated header",
    parts: invoices,
    files: [
      { file: "invoices.pdf", place: "page" },
      { file: "invoices-scan.tif", place: "page" },
      { file: "invoices.docx" },
    ],
  },
  {
    id: "policy",
    tests: "headings, a list, a table, and running headers and footers",
    parts: policy,
    running: ["Northwind Handbook", "Internal use only"],
    files: [
      { file: "policy.pdf", place: "page" },
      { file: "policy.docx" },
      { file: "policy.doc" },
      { file: "policy.odt" },
      { file: "policy.rtf" },
      { file: "policy.html" },
    ],
  },
  {
    id: "paper",
    tests: "the reading order of two columns, on a page and in a scan",
    parts: paper,
    files: [
      { file: "paper.pdf", place: "page" },
      { file: "paper-scan.jpg", place: "page" },
    ],
  },
  {
    id: "statement",
    tests: "a table without rules, with blank cells and negative amounts",
    parts: statement,
    files: [
      { file: "statement.pdf", place: "page" },
      { file: "statement-scan.jpg", place: "page" },
    ],
  },
  {
    id: "ledger",
    tests: "a long ruled table of numbers with many blank cells",
    parts: ledger,
    files: [{ file: "ledger.pdf", place: "page" }],
  },
  {
    id: "letter",
    tests: "scans: clean, on its side, and crooked with noise",
    parts: letter,
    files: [
      { file: "letter-scan.jpg", place: "page" },
      { file: "letter-sideways.jpg", place: "page" },
      { file: "letter-crooked.jpg", place: "page" },
    ],
  },
  {
    id: "workbook",
    tests: "cells as shown: currency, percentages, dates, times and leading zeros",
    parts: workbook,
    files: [
      { file: "workbook.xlsx", place: "sheet" },
      { file: "workbook.xls", place: "sheet" },
      { file: "workbook.ods", place: "sheet" },
    ],
  },
  {
    id: "deck",
    tests: "slide titles, bullets and a table",
    parts: deck,
    files: [
      { file: "deck.pptx", place: "slide" },
      { file: "deck.ppt", place: "slide" },
      { file: "deck.odp", place: "slide" },
      { file: "deck.pdf", place: "page" },
    ],
  },
  {
    id: "newsletter",
    tests: "HTML that places its content with nested tables",
    parts: newsletter,
    files: [{ file: "newsletter.html" }, { file: "newsletter.eml" }],
  },
];
