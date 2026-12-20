# groveconvert

Turn any file into canonical markdown and metadata for search and agents: local converters first, tools on your PATH and hosted OCR only when you name them.

## Canonical document

The package exports the TypeScript types (`CanonicalDocument`, `Anchor`, ...) and `canonicalDocumentSchema`, a JSON Schema (draft 2020-12).

```ts
import { canonicalDocumentSchema, type CanonicalDocument } from "@clockgrove/groveconvert";
```

| Field        | Contents                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `markdown`   | CommonMark + GFM string                                                                                                          |
| `metadata`   | `mediaType` (required); optional `title`, `authors`, `language` (BCP 47), `created`/`modified` (RFC 3339 date-time), `pageCount` |
| `anchors[]`  | Locations in the source, see below                                                                                               |
| `segments[]` | `start`, `end`: UTF-16 code-unit offsets into `markdown`, end exclusive; `anchors`: anchor ids                                   |
| `assets[]`   | `id`, `name`, `mediaType`, optional `byteLength`, `sha256` (lowercase hex)                                                       |
| `warnings[]` | `code`, `message`, optional `anchor` (anchor id)                                                                                 |
| `producer`   | `name`, `version`, `converter`                                                                                                   |

Every anchor has an `id` plus exactly one of:

- `{ page, bbox? }`: `page` is at least 1, `bbox` is `[x0, y0, x1, y1]`
- `{ section }`
- `{ startS, endS }`: seconds
- `{ sheet, range }`: `range` in A1 notation
- `{ slide }`: at least 1
- `{ fragment }`

Every object is closed (no extra keys). The schema does not check cross-references: anchor ids, offsets within `markdown`, and `endS >= startS`.

## License

MIT. See [LICENSE](LICENSE).
