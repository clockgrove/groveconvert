# Describe a video

A transcript holds what is said. `videoConverter` sends the video to a model that watches it, and returns what each scene shows, the text on screen and what is said, so that search finds a slide or a scene that nobody describes aloud. It needs a key and no extra package. Save this as `watch.mjs`:

```js
import { readFile } from "node:fs/promises";
import { cite, convert } from "@clockgrove/groveconvert";
import { videoConverter } from "@clockgrove/groveconvert/media";

const video = videoConverter({
  route: "openrouter", // or "vercel-ai-gateway", or "cloudflare-ai-gateway" with an accountId
  model: "google/gemini-3.5-flash",
  keyEnv: "OPENROUTER_API_KEY",
  ffmpeg: process.env.FFMPEG, // cuts a long video; a short MP4 needs none
});
const doc = await convert(await readFile(process.argv[2]), {
  converters: [video],
  converter: "video",
  limits: { timeoutMs: 600_000 },
});
for (const { start, end, anchors } of doc.segments) {
  console.log(cite(doc.anchors.filter((a) => anchors.includes(a.id))));
  console.log(doc.markdown.slice(start, end));
}
```

For a video of 22 seconds that shows three slides:

```console
$ node watch.mjs review.mp4
00:00:00–00:00:07
*A slide with a white background shows the title "Quarterly review" and two bullet points: "Revenue: \$4.2M" and "Customers: 318".*
00:00:00–00:00:07
> Quarterly review\
> Revenue: \$4.2M\
> Customers: 318
00:00:07–00:00:15
*A slide with a white background shows a bar chart titled "Sales by region". The chart has three bars: a blue bar for "North", a red bar for "South", and a green bar for "East".*
00:00:07–00:00:15
> Sales by region\
> North\
> South\
> East
00:00:08–00:00:15
Well, I don't wish to see it anymore, observed Phoebe, turning away her eyes. It is certainly very like the old portrait.
00:00:15–00:00:22
*A slide with a dark blue background shows the title "Next steps" and a numbered list: "1. Hire two engineers" and "2. Open the Lisbon office".*
00:00:15–00:00:22
> Next steps\
> 1\. Hire two engineers\
> 2\. Open the Lisbon office
```

What is seen is in italics, with `source: "generated"` on its segment, text on screen is a quote, and speech is a plain paragraph, with the speaker in front when the video names one. Each has a `{ startS, endS }` anchor.

| Option                                     | Meaning                                                                                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `route`, `model`, `accountId`, `retention` | As for [`visionConverter`](vision.md). The model must take video.                                                                                                |
| `keyEnv`, `fetch`                          | [As for every hosted converter](../hosted.md#keys-retention-and-failures).                                                                                       |
| `ffmpeg`                                   | FFmpeg's path. Needed for a video that is longer than `partS`, over 15 MB, or not MP4.                                                                           |
| `partS`                                    | The longest piece sent in one request, in seconds: 300 by default, and 60 through Cloudflare, which ends a request after 2 minutes.                              |
| `transcriber`                              | Any [transcriber](../media.md#transcribe), local or hosted. It writes down the speech in place of the model: for a model that does not hear, or for exact times. |
| `id`                                       | Converter id; default `"video"`.                                                                                                                                 |

**Models we tried**, on the same 22 seconds:

| Route      | Model                           | Speech | Scene times | Cost reported |
| ---------- | ------------------------------- | ------ | ----------- | ------------- |
| Vercel     | `google/gemini-3.5-flash`       | Yes    | Right       | $0.017        |
| OpenRouter | `google/gemini-3.5-flash`       | Yes    | Right       | $0.018        |
| Vercel     | `alibaba/qwen3.8-omni-flash`    | Yes    | Right       | $0.0008       |
| Cloudflare | `google/gemini-3.5-flash`       | Yes    | Within 1 s  | None          |
| Cloudflare | `@cf/qwen/qwen3.8-27b`          | No     | Right       | None          |
| Cloudflare | `@cf/google/gemma-4-26b-a4b-it` | No     | Often wrong | None          |

- **Cost.** 11 minutes through `google/gemini-3.5-flash` on Vercel cost $0.30, about $1.65 for each hour. `estimate` gives the length and the number of requests before anything is sent, and `price: "unknown"`, because the price is per token. `metadata.properties.costUsd` has the cost afterwards, when the gateway reports it and no paid `transcriber` ran.
- **Cloudflare.** Its own models do not hear, so pass a `transcriber`, such as `cloudflareAiGatewayTranscriber`. `google/gemini-3.5-flash` hears, and needs prepaid credit there and `retention: "provider-terms"`.
- **Times are the model's.** Take them as near, not exact. The warning `times_uncertain` marks a part whose times end before half of it.
- **Long videos** are cut into equal parts at two frames a second and at most 1280 pixels wide, four sent at a time. Times stay those of the whole video. A scene that a cut goes through appears in both parts.
- **Failures.** A part that could not be read gives the warning `part_failed` with its times, and the rest is returned and not cached. After two failures with nothing read, it stops. `reply_unreadable` means that the answer was not in the form asked for: try another model, or a smaller `partS`.
- **Limits.** `convert` stops after 60 seconds and takes 100 MiB unless you raise `timeoutMs` and `maxBytes`.

## At a glance

`videoConverter`, id `video`.

- **Sends:** The video, or parts of it as smaller MP4s. To: The model you choose, through the Vercel AI Gateway, OpenRouter or Cloudflare AI Gateway.
- **Retention:** As `visionConverter`. A `transcriber` that sends the file away under `"provider-terms"` makes the whole `"provider-terms"`.
- **Price, `video:vercel-ai-gateway`:** `"unknown"`: priced per token; the cost depends on the length of the video and the reply.
- **Price, `video:openrouter`:** `"unknown"`: priced per token; the cost depends on the length of the video and the reply.
- **Price, `video:cloudflare-ai-gateway`:** `"unknown"`: priced per token; the cost depends on the length of the video and the reply. See https://developers.cloudflare.com/ai/models/.
