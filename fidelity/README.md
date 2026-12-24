# Fidelity on real-world documents

`corepack pnpm fidelity` measures how faithfully the local converters read documents that were not written for GroveConvert. It is separate from the two other measures:

- `benchmark/` scores files generated from known text, so it can check every word, but only of our own layouts.
- `corpus/` checks that each real file converts, with a few phrases and valid structure.

The latest results, with the number of documents and items behind each score, are in [RESULTS.md](RESULTS.md).

## The set

Each file in `references/` holds the checked answers for one document, named by its id in `corpus/manifest.json`. The manifest pins the document's URL to a commit and records its source, licence, sha256 and size. The documents are not in this repository.

A reference has representative passages in reading order, and values with what gives them meaning: the labels of their row and column, or the words around them. Each item has its page, slide or sheet and cell. `checked` says how the answers were read: from page images, from the XML of an Office file, or from the rows of a CSV or TSV. They are never copied from a conversion.

## Scores

| Score    | What it is                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`   | Words of the passages that are in the output, each passage as one run.                                                                                                     |
| `order`  | Passages that follow each other as in the source. A passage counts as found when 60% of its words are right.                                                               |
| `values` | Values found exactly as the source shows them, once, under the right row and column labels or in the right sentence.                                                       |
| `cites`  | Of the passages and values found, those whose segments are anchored to the right page or slide, or to a range that holds the cell and stays within the sheet's used range. |

A score pools the items of its format, so a document with more items weighs more.

## Run it

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm fidelity
```

The first run downloads the documents into the corpus cache (`GROVECONVERT_CORPUS_CACHE`, see `CONTRIBUTING.md`) and verifies each sha256. No document leaves the machine. `--only <id>` (repeatable) runs chosen documents and `--json` prints the results as JSON. Exit code 0 means no score is more than 0.02 below `baseline.json`, 1 that one is or that a document failed, 2 a bad argument, reference or manifest.

`corepack pnpm test` downloads nothing: it tests the scoring, and that the references, `baseline.json` and `RESULTS.md` agree. Run `corepack pnpm fidelity` yourself after changing a converter.

## Review a baseline change

`corepack pnpm fidelity --update` writes `baseline.json` and `RESULTS.md`. Commit both, and in review read the diff of `RESULTS.md`:

- Every line added under "Known gaps" is an item that was right before. The pull request says why it is acceptable, or fixes it.
- When a total changes (the second number of a pair), the references changed. Check each edited answer against the source, not against the new output.
- Scans are read by OCR, which can differ by a word or two between machines. A changed scan with no related code change is not a reason to update.

## Add a document

1. Add it to `corpus/manifest.json` as `CONTRIBUTING.md` describes. Record the licence the pinned repository distributes the file under, or `LicenseRef-Public-Domain` for a public-domain work. For a third party's file in a project's test data, that is the project's licence, not a grant traced to the author.
2. Read the source itself and write `references/<id>.json`. Copy what a reader sees: rejoin words hyphenated at a line end, and give spreadsheet values as their number format shows them. Pick values that occur once with their labels; add a row label when two rows look alike.
3. Run with `--update`, and check every miss against the source before accepting it as a gap.

## What the set does not cover

- It is small. A few items decide a score, so read the counts, and do not compare formats by a point or two.
- It checks chosen passages and values, not whole documents, and does not count invented text.
- Every scan is one page, so its page citations cannot be wrong in an interesting way. There are no handwritten, photographed or multi-page scans.
- A sheet citation is the sheet's whole used range, so `cites` shows the right sheet and extent, not the right cell.
- Text is English except one Dutch recipe. Values drawn only as a chart are not checked.
- There are no legacy XLS or PPT files, and no hosted converters.
