# Fidelity on real-world documents

Written by `pnpm fidelity --update` from `baseline.json`; do not edit. [README.md](README.md) says what each score means and what the set does not cover. These documents were not written for GroveConvert; the scores for the ones that were are in `benchmark/baseline.json`.

## By format

| Format           | Documents | Passages | Values | text             | order          | values         | cites          |
| ---------------- | --------- | -------- | ------ | ---------------- | -------------- | -------------- | -------------- |
| multi-column-pdf | 4         | 34       | 38     | 94.0% (684/728)  | 94.1% (32/34)  | 71.1% (27/38)  | 100.0% (60/60) |
| scan             | 4         | 26       | 18     | 85.8% (411/479)  | 88.5% (23/26)  | 72.2% (13/18)  | 100.0% (36/36) |
| spreadsheet      | 5         | 23       | 45     | 100.0% (275/275) | 100.0% (23/23) | 82.2% (37/45)  | 100.0% (60/60) |
| presentation     | 5         | 37       | 32     | 99.7% (322/323)  | 100.0% (37/37) | 100.0% (32/32) | 100.0% (69/69) |

## By document

| Document                       | Format           | Converter | text             | order        | values         | cites          |
| ------------------------------ | ---------------- | --------- | ---------------- | ------------ | -------------- | -------------- |
| pdf-aviation-handbook          | multi-column-pdf | liteparse | 100.0% (154/154) | 100.0% (8/8) | 100.0% (4/4)   | 100.0% (12/12) |
| pdf-doclaynet-paper            | multi-column-pdf | liteparse | 78.8% (156/198)  | 77.8% (7/9)  | 8.3% (1/12)    | 100.0% (9/9)   |
| pdf-journal-paper              | multi-column-pdf | liteparse | 100.0% (176/176) | 100.0% (8/8) | 100.0% (8/8)   | 100.0% (16/16) |
| pdf-trace-paper                | multi-column-pdf | liteparse | 99.0% (198/200)  | 100.0% (9/9) | 100.0% (14/14) | 100.0% (23/23) |
| image-typewritten-recipe       | scan             | liteparse | 86.2% (56/65)    | 80.0% (4/5)  | 50.0% (2/4)    | 100.0% (6/6)   |
| pdf-image-only-encyclopedia    | scan             | liteparse | 90.2% (110/122)  | 100.0% (6/6) | 50.0% (3/6)    | 100.0% (9/9)   |
| pdf-scanned-brochure           | scan             | liteparse | 81.6% (129/158)  | 77.8% (7/9)  | 100.0% (8/8)   | 100.0% (15/15) |
| pdf-scanned-novel              | scan             | liteparse | 86.6% (116/134)  | 100.0% (6/6) | - (0/0)        | 100.0% (6/6)   |
| csv-large-faa-wildlife-strikes | spreadsheet      | csv       | 100.0% (60/60)   | 100.0% (4/4) | 100.0% (8/8)   | 100.0% (12/12) |
| tsv-county-unemployment        | spreadsheet      | csv       | 100.0% (14/14)   | 100.0% (3/3) | 100.0% (6/6)   | 100.0% (9/9)   |
| xlsx-budget-examples           | spreadsheet      | xlsx      | 100.0% (58/58)   | 100.0% (5/5) | 20.0% (2/10)   | 100.0% (7/7)   |
| xlsx-merged-cells              | spreadsheet      | xlsx      | 100.0% (97/97)   | 100.0% (6/6) | 100.0% (9/9)   | 100.0% (15/15) |
| xlsx-segment-results           | spreadsheet      | xlsx      | 100.0% (46/46)   | 100.0% (5/5) | 100.0% (12/12) | 100.0% (17/17) |
| pptx-award-review              | presentation     | anydoc    | 100.0% (63/63)   | 100.0% (8/8) | 100.0% (7/7)   | 100.0% (15/15) |
| pptx-chart-government          | presentation     | anydoc    | 100.0% (18/18)   | 100.0% (2/2) | 100.0% (2/2)   | 100.0% (4/4)   |
| pptx-college-completion        | presentation     | anydoc    | 98.9% (87/88)    | 100.0% (9/9) | 100.0% (8/8)   | 100.0% (17/17) |
| pptx-identity-federation       | presentation     | anydoc    | 100.0% (98/98)   | 100.0% (9/9) | 100.0% (8/8)   | 100.0% (17/17) |
| pptx-server-tuning             | presentation     | anydoc    | 100.0% (56/56)   | 100.0% (9/9) | 100.0% (7/7)   | 100.0% (16/16) |

## Known gaps

### pdf-doclaynet-paper

- `text: page 1, 10 of 40 words of "Accurate document layout analysis is a key requirement fo..."`
- `text: page 1, 18 of 30 words of "Lastly, we compare models trained on PubLayNet, DocBank a..."`
- `order: 7 of 9 passages found in order`
- `values: page 1, "It contains 80863 manually annotated pages from diverse d..." not found in context`
- `values: page 1, "provide labelled bounding-boxes with a choice of 11 disti..." not found in context`
- `values: page 6, "68.4" (Caption; MRCNN, R50) not found in context`
- `values: page 6, "71.8" (Footnote; MRCNN, R101) not found in context`
- `values: page 6, "63.5" (Formula; FRCNN, R101) not found in context`
- `values: page 6, "87-88" (List-item; human) not found in context`
- `values: page 6, "61.1" (Page-footer; YOLO, v5x6) not found in context`
- `values: page 6, "67.6" (Section-header; MRCNN, R50) not found in context`
- `values: page 6, "82.9" (Table; MRCNN, R101) not found in context`
- `values: page 6, "88.1" (Text; YOLO, v5x6) not found in context`
- `values: page 6, "76.8" (All; YOLO, v5x6) not found in context`

### pdf-trace-paper

- `text: page 1, 25 of 27 words of "Dynamic languages such as JavaScript, Python, and Ruby, a..."`

### image-typewritten-recipe

- `text: page 1, 2 of 4 words of "Linzensoep à la Waterman"`
- `text: page 1, 10 of 13 words of "De linzen wassen en in 1 liter kokend water 1 dag laten w..."`
- `text: page 1, 17 of 19 words of "De helft van de uien bakken met laurier en kruidnagel. Al..."`
- `text: page 1, 23 of 25 words of "Van de bloem met boter en melk een papje maken en verder..."`
- `order: 4 of 5 passages found in order`
- `values: page 1, "4 ons linzen" not found in context`
- `values: page 1, "2 liter water bij de linzen voegen" not found in context`

### pdf-image-only-encyclopedia

- `text: page 1, 21 of 24 words of "He became king of all England on his brother's death. He..."`
- `text: page 1, 30 of 34 words of "A detailed account of Edgar's reign is not possible, beca..."`
- `text: page 1, 16 of 18 words of "Edgar mainly followed the political policies of his prede..."`
- `text: page 1, 14 of 16 words of "He also issued legislative codes which mainly concentrate..."`
- `text: page 1, 14 of 15 words of "Three years later Edward was murdered and succeeded by hi..."`
- `values: page 1, "between the mid-950s and the early 980s" not found in context`
- `values: page 1, "Born 943/944" not found in context`
- `values: page 1, "8 July 975 (aged 31/32)" not found in context`

### pdf-scanned-brochure

- `text: page 1, 12 of 21 words of "To record a sequence, simply press RECORD and PLAY, then..."`
- `text: page 1, 12 of 22 words of "To erase a wrong note, simply hold ERASE and press the no..."`
- `text: page 1, 8 of 13 words of "The INSERT/COPY function allows you to move bars from one..."`
- `text: page 1, 11 of 16 words of "The technology you use should never be so complex that it..."`
- `order: 7 of 9 passages found in order`

### pdf-scanned-novel

- `text: page 1, 35 of 46 words of "I got a good going-over in the morning, from old Miss Wat..."`
- `text: page 1, 21 of 23 words of "She told me to pray every day, and whatever I asked for I..."`
- `text: page 1, 13 of 18 words of "By-and-by, one day, I asked Miss Watson to try for me, bu..."`

### xlsx-budget-examples

- `values: Exp1!B11, "436" (17,500; PRSI Liability, Existing) not found in context`
- `values: Exp1!G13, "720" (30,000; Tax Liability, Proposed) not found in context`
- `values: Exp1!F20, "28,230" (100,000; Tax Liability, Existing) not found in context`
- `values: Exp1!J11, "2.6" (17,500; Gain as % of, Net Income) not found in context`
- `values: Exp2 (2)!I13, "1,160" (30,000; Total, Gain (b)) not found in context`
- `values: Exp2 (2)!G22, "66,920" (200,000; Tax Liability, Proposed) not found in context`
- `values: Exp4!F9, "1,872" (25,000 (b); Tax Liability, Existing) not found in context`
- `values: Exp4!G13, "7,790" (45,000; Tax Liability, Proposed) not found in context`

### pptx-college-completion

- `text: slide 8, 4 of 5 words of "HBCUs within the Current Landscape"`
