# The command and the MCP server

Both convert with the built-in converters only, so nothing leaves the machine. They read documents, images and captions. They do not take audio or video, which take [a few lines of code](media.md), and do not describe pictures, which takes a [hosted converter](hosted.md). They need Node 26 or later.

## groveconvert

```sh
npm install --global @clockgrove/groveconvert
groveconvert report.pdf > report.md
```

`npx @clockgrove/groveconvert report.pdf` does the same without an install.

The Markdown goes to standard output, and warnings go to standard error, each with its place. With `-` as the file it reads standard input; give `--name` then, since text formats are told apart by extension.

| Option                                   | Effect                                                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--json`                                 | Prints the whole [document](format.md) as JSON, with attachments.                                                   |
| `--outline`                              | Prints one line per heading: offset, heading, place, separated by tabs.                                             |
| `--chunks`, `--max-chars <n>`            | Prints one JSON object per [chunk](api.md#chunks-outlines-and-citations), attachments included, with a `cite` text. |
| `-o`, `--output <file>`                  | Writes to a file.                                                                                                   |
| `--pages <list>`                         | Converts only these pages, slides or sheets, such as `1-3,7,12-`.                                                   |
| `--name <name>`                          | The file name to go by.                                                                                             |
| `--encoding <label>`                     | The encoding of a text file, such as `windows-1252`.                                                                |
| `--article`                              | Prints only the [article](formats.md#the-article-of-a-web-page) of a web page.                                      |
| `--url <address>`                        | The address a web page came from, to write its links in full.                                                       |
| `--tessdata <dir>`, `--language <codes>` | [OCR](api.md#ocr) in other languages, such as `eng+deu`.                                                            |
| `--timeout <seconds>`                    | The time limit. Default 60.                                                                                         |
| `--help`, `--version`                    |                                                                                                                     |

The exit status is 0 when the file was converted, even with warnings; 1 when it could not be, with the [error code](api.md#errors) on standard error; and 2 for wrong usage.

## groveconvert mcp

`groveconvert mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server on standard input and output. Most clients take a configuration like this:

```json
{
  "mcpServers": {
    "groveconvert": {
      "command": "npx",
      "args": ["-y", "@clockgrove/groveconvert", "mcp", "--root", "/path/to/documents"]
    }
  }
}
```

| Tool           | Arguments                                          | Returns                                                                                                                                                                                  |
| -------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `convert_file` | `path`, `pages`, `attachment`, `start`, `maxChars` | A part of the Markdown, at most `maxChars` characters (default 20,000, at most 100,000), then JSON with `length`, `nextStart` when there is more, `pageCount`, warnings and attachments. |
| `outline_file` | `path`, `pages`, `attachment`                      | The headings, each with its offset for `start` and its place.                                                                                                                            |
| `search_file`  | `path`, `query`, `pages`, `maxResults` (default 5) | The passages with the query's words, each with the page, slide, cells or section to cite. It matches words, not meaning.                                                                 |

- It reads only regular files under a `--root` folder. Give `--root` more than once for several; the default is the current folder. A link that leads out of them is refused. It writes nothing.
- It converts one file at a time and keeps the last 8 results in memory, so reading a long file in parts converts it once. A changed file is converted again.
- `--timeout`, `--tessdata` and `--language` apply to every call. The other [limits](api.md#limits) are the defaults.
- A cancelled call stops, and the server exits when its input ends.
