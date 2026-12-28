# Wrap an API

`hostedService` makes the requests. It reads the key from a named variable, keeps it out of errors, stops at the deadline, asks a busy service again and throws a `ConvertError` that says what went wrong. Do not write that part yourself.

```js
// my-parser.mjs
import { AnchorBook, hostedService } from "@clockgrove/groveconvert";

const service = hostedService({ id: "my-parser", keyEnv: "MY_PARSER_KEY" });

/** Sends a PDF to a service that answers `{ pages: [{ number, paragraphs: ["..."] }] }`. */
export const myParser = {
  id: "my-parser",
  revision: "1",
  accepts: ["application/pdf"],
  leavesMachine: true, // so it runs only when it is named
  paid: true,
  deterministic: false,
  retention: "provider-terms",
  available: async () => service.available(), // whether the key is set
  estimate: async (input) => ({
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    pages: 1,
    pagesExact: false,
    calls: 1,
    price: "unknown",
  }),
  async convert(input) {
    const reply = await service.request("https://parser.example.com/v1/parse", {
      headers: { "content-type": input.mediaType },
      body: input.bytes,
      timeoutMs: input.limits.timeoutMs,
      signal: input.signal,
    });
    const book = new AnchorBook();
    const children = reply.pages.flatMap(({ number, paragraphs }) =>
      paragraphs.map((value) => ({
        type: "paragraph",
        data: { anchors: [book.add({ page: number })] },
        children: [{ type: "text", value }],
      })),
    );
    return { tree: { type: "root", children }, anchors: book.list(), warnings: [], assets: [] };
  },
};
```

A speech service is a transcriber, not a converter. Write `send`, and `serviceTranscriber` does the rest:

```js
// my-scribe.mjs
import { hostedService } from "@clockgrove/groveconvert";
import { serviceTranscriber, speechSegments } from "@clockgrove/groveconvert/media";

const service = hostedService({
  id: "my-scribe", // names the service in errors
  keyEnv: "ELEVENLABS_API_KEY",
  auth: (key) => ({ "xi-api-key": key }), // default: Authorization: Bearer <key>
  explain: ({ body }) => ({ message: body?.detail?.message }), // the service's words for a failure
});

export const myScribe = serviceTranscriber({
  id: "my-scribe",
  revision: "1-scribe_v3", // change it when the model or a setting changes
  retention: "provider-terms",
  maxFileBytes: 4_999_999_999, // a larger file is refused before it is sent
  price: { usdPerHour: 0.2, source: "https://elevenlabs.io/pricing/api", read: "2026-12-22" },
  async send(file, { language, signal, timeoutMs }) {
    const body = new FormData();
    body.set("model_id", "scribe_v3");
    body.set("tag_audio_events", "false");
    if (language) body.set("language_code", language);
    body.set("file", file, "recording");
    const url = "https://api.elevenlabs.io/v1/speech-to-text";
    const reply = await service.request(url, { body, signal, timeoutMs });
    // Each word with its times. The reply gives the spaces too, so the texts join as they are.
    const words = reply.words.map((w) => ({ text: w.text, startS: w.start, endS: w.end }));
    return {
      segments: speechSegments(words), // one for each sentence
      language: new Intl.Locale(reply.language_code).language,
      audioS: reply.audio_duration_secs,
      warnings: [],
    };
  },
});
```

Use it with `transcriptionConverter({ transcriber: myScribe })`, whose id is `transcription`, or with `transcribe({ path }, { transcriber: myScribe })`.

- **Read the API's own reference** for the address, the fields, the size limit and the price. Do not write them from memory.
- **Times are seconds.** Divide when the reply has milliseconds.
- **`speechSegments` joins texts as they are.** For words without spaces, put one before each: `` text: ` ${w.word}` ``. If the words also lack the text's punctuation, as Whisper's do, return the service's own segments instead. Add `speaker` to a word when the service names one.
- **Check the reply** before you use a field that may be missing, such as `words` for a silent file.
- **`explain`** turns the service's own error into `message`, and changes `code` or `reason` when its statuses mean something else.
- **A failure inside a successful reply** is yours to throw. Pass the service's words through `service.redact(text)` first, which takes the key out.
- **Test with a saved reply**: `hostedService` takes a `fetch`.

| `code`: `details.reason`              | From                                                 |
| ------------------------------------- | ---------------------------------------------------- |
| `credential_missing`                  | The variable is not set; nothing was sent            |
| `service_failed`: `credential_rejected` | 401, 403                                           |
| `service_failed`: `over_quota`        | 402, 429; `details.retryAfterS` when the service says |
| `service_failed`: `timeout`           | 408, 504, or no reply in `timeoutMs`                 |
| `service_failed`: `reply_too_large`   | More than `maxReplyBytes`                            |
| `service_failed`: `unavailable`       | Anything else, or no connection                      |
| `input_refused`: `too_large`          | 413, or over `maxFileBytes`                          |
| `convert_failed`: `request_refused`   | 400, 415, 422                                        |
