# Azure

Set the endpoint and key variables below to the HTTPS resource origins and keys for your Azure services. Install the Document Intelligence SDK for the PDF example.

```sh
npm install @azure-rest/ai-document-intelligence@1.1.0   # for azureDocumentIntelligenceConverter
```

```js
import { readFile } from "node:fs/promises";
import {
  azureContentUnderstandingConverter,
  azureDocumentIntelligenceConverter,
  convert,
} from "@clockgrove/groveconvert";

const layout = azureDocumentIntelligenceConverter({
  endpointEnv: "AZURE_DI_ENDPOINT",
  keyEnv: "AZURE_DI_KEY",
  retention: "provider-terms",
});
const scan = await convert(await readFile("scan.pdf"), {
  converters: [layout],
  converter: layout.id,
  assets: true,
});
console.log(scan.document.markdown, scan.assets.size);

const video = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
  onOperationId: (id) => console.log("Video operation", id),
});
const doc = await convert(await readFile("clip.mp4"), {
  converters: [video],
  converter: video.id,
});
console.log(doc.markdown, doc.segments, doc.anchors);
```

If conversion times out after submission, pass the saved id as `operationId` in the factory options and run the same example again for that file. Azure can return the result while the operation is still available.

Both Azure converters take `AzureOptions`, which extends `HostedOptions`. Set `retention: "provider-terms"` explicitly. Each request uses the key in `keyEnv` and the HTTPS resource origin in `endpointEnv`. Supply variable names only. The origin can end in a slash and must have no credentials, resource path, query or fragment.

- `azureDocumentIntelligenceConverter(options: AzureDocumentIntelligenceOptions)` has id `azure-document-intelligence`. The SDK sends the file to `prebuilt-layout` for Markdown and figures. Pass `assets: true` to `convert` to download figure bytes.
- `azureContentUnderstandingConverter(options: AzureContentUnderstandingOptions)` has id `azure-content-understanding` and uses REST with no optional peer. [Audio and video](#audio-and-video) says which analyzers it picks, the models they need and what it returns. `analyzerId` names another analyzer and `keyFrames` is `"scenes"` or `"all"`. For `analyzerId`, use 1–64 ASCII letters, digits, periods, underscores or hyphens. Audio and video transcripts have time anchors for individual WebVTT cues. Missing phrases appear in chronological order.

Use the optional `onOperationId(id)` callback to save the id after submission. To resume, construct the same converter with `operationId` and pass the original input. This polls the existing operation without uploading or invoking the callback again. Polling honors `Retry-After`, defaults to two seconds and stops at `limits.timeoutMs`. A cache hit skips submission, polling and the callback. Use `force: true` to bypass it. Cache keys include the environment variable names, analyzer or model and any operation id. Use a separate cache or force conversion if you change resources under the same variable names.

For Azure, `estimate` reports the minimum request count in `calls`. A new analysis takes two requests (submission and the first poll). Resuming takes one poll. Further polls and figure downloads can increase the total. TIFF, audio and video return `pages: 1` with `pagesExact: false`. A multipage TIFF can therefore be submitted before the converter checks `maxPages` against the result.

- Document Intelligence matches Markdown blocks to layout spans. Page anchors identify pages, and bounding boxes locate tables and figures in PDF points or image pixels. Figures are PNG assets. With `assets: true`, a figure over the byte limits stays listed without its bytes. The `asset` field of the `asset_over_limit` warning gives its figure id.
- Content Understanding maps document Markdown to page anchors and records `pageCount`. For audio and video it links Markdown and transcript blocks to time anchors in seconds. A block can overlap several segments or phrases.

## Audio and video

`azureContentUnderstandingConverter` needs no extra package. It needs a Microsoft Foundry resource in a [region that has Content Understanding](https://learn.microsoft.com/en-us/azure/ai-services/content-understanding/language-region-support), with a small completion model such as `gpt-4.1-mini` deployed on it, and an embedding model for documents. Name them once in the resource's [defaults](https://learn.microsoft.com/en-us/azure/ai-services/content-understanding/concepts/models-deployments), as `prebuilt-analyzer-completion-mini` and `prebuilt-analyzer-embedding`; the error says so when one is missing. A new subscription may have no quota for a model in one region and some in another.

It picks the analyzer by type: `prebuilt-audioSearch` for audio, `prebuilt-videoSearch` for video and `prebuilt-documentSearch` for PDFs and images. Set `analyzerId` to use another, such as your own. `prebuilt-audio`, `prebuilt-video` and `prebuilt-layout` need no model and write no summary.

An analysis can take longer than the recording, so raise `limits.timeoutMs`.

Set `AZURE_CU_ENDPOINT` to the resource's HTTPS origin and `AZURE_CU_KEY` to its key. Save this as `video.mjs`:

```js
import { readFile } from "node:fs/promises";
import { azureContentUnderstandingConverter, convert } from "@clockgrove/groveconvert";

const azure = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
});
const name = process.argv[2];
const doc = await convert(await readFile(name), { name, converters: [azure], converter: azure.id });
console.log(doc.markdown);
console.log(doc.anchors);
```

This is what it gives for a video of 22 seconds with three slides and one voice:

```console
$ node video.mjs clip.mp4
*The video begins with a quarterly review presentation showing key metrics: revenue of \$4.2 million and 318 customers. This segment includes multiple frames displaying the same slide with these figures.*

*The video transitions to a new slide titled 'Sales by region' showing a bar chart with three colored bars representing sales in North (blue), South (red), and East (green) regions. The bars vary in height, indicating different sales volumes across these regions.*

Speaker 1: I don't wish to see it anymore, observed Phoebe, turning away her eyes.

Speaker 1: It is certainly very like the old portrait.

*The video shifts to a slide titled 'Next steps' with a dark blue background and white text listing two action items: hiring two engineers and opening a Lisbon office. This segment focuses on future plans or strategic initiatives following the review and sales data presentation.*

[
  { id: 'a1', startS: 0.8, endS: 5.6 },
  { id: 'a2', startS: 7.9, endS: 14.2 },
  { id: 'a3', startS: 8.78, endS: 12.54 },
  { id: 'a4', startS: 13.1, endS: 15.18 },
  { id: 'a5', startS: 15.8, endS: 20.6 }
]
```

What it returns:

- **Speech:** one paragraph for each cue of the transcript, with the speaker in front and its own `{ startS, endS }` anchor, in seconds. The [transcript recipe](../recipes.md#transcribe-a-recording-with-timestamps) shows one.
- **Summary:** a paragraph in italics at the start of what it is about: a whole audio file or document, or one part of a video. A video's summaries say what its pictures and slides show. The anchor covers the whole range.
- **Fields of your own analyzer:** a `Name: value` paragraph for each. When they are about the whole file they are also in `metadata.properties` with their types, to filter on: a list as an array of strings, an object only as text.
- **What a model wrote:** the segment of a summary or a field has `source: "generated"`, so you can tell it from what was said or printed.
- **Key frames:** with `assets: true`, JPEG assets named by their time in milliseconds, such as `keyFrame.7900.jpg`, each with a time anchor. You get one after each cut, one at the start of each part and one every 10 seconds between. For the cuts, an analyzer of your own needs `returnDetails: true`. `keyFrames: "all"` gives every one, about one a second. Without `assets: true` none is listed. `image_missing` says when one could not be fetched.
- **Metadata:** `language` when every phrase of the transcript is in the same one, and `width` and `height` of a video in `properties`. `estimate()` reports `pages: 1` with `pagesExact: false` and an unknown price.

A recording takes longer than a page, so raise `limits: { timeoutMs }` above the default 60 seconds, and save the operation id so a timeout does not cost a second upload: see [Azure](#azure) and the [transcript recipe](../recipes.md#transcribe-a-recording-with-timestamps). To search a transcript, pass the document to `chunk` like any other; `cite` writes a chunk's place as `00:01:05–00:02:10`. Other types, such as M4A and MOV, need the [local converter](../media.md#transcribe).

## Document Intelligence at a glance

`azureDocumentIntelligenceConverter`, id `azure-document-intelligence`.

- **Media types:** `application/pdf`, `image/png`, `image/jpeg`, `image/bmp`, `image/tiff`.
- **Sends:** The file (PDF, PNG, JPEG, BMP, TIFF). To: Your Azure resource, using `prebuilt-layout`.
- **Retention:** Pass `retention: "provider-terms"` to accept your Azure terms.
- **Package:** `@azure-rest/ai-document-intelligence@1.1.0`, MIT. Install size: unmeasured.
- **Price:** `"unknown"` for the layout model.

## Content Understanding at a glance

`azureContentUnderstandingConverter`, id `azure-content-understanding`.

- **Media types:** `application/pdf`, `image/png`, `image/jpeg`, `image/tiff`, `audio/wav`, `audio/mpeg`, `video/mp4`.
- **Sends:** The file (PDF, PNG, JPEG, TIFF, WAV, MP3, MP4). To: An analyzer on your Azure resource.
- **Retention:** Pass `retention: "provider-terms"` to accept your Azure terms.
- **Package:** Built-in `fetch`, —. Install size: no additional package.
- **Price:** `"unknown"` for every analyzer.

## Public declarations

```ts
export interface AzureOptions extends HostedOptions {
  endpointEnv: string;
  operationId?: string;
  onOperationId?: (id: string) => void;
}

export type AzureDocumentIntelligenceOptions = AzureOptions;

export declare function azureDocumentIntelligenceConverter(
  options: AzureDocumentIntelligenceOptions,
): Converter;

export interface AzureContentUnderstandingOptions extends AzureOptions {
  analyzerId?: string;
  keyFrames?: "scenes" | "all";
}

export declare function azureContentUnderstandingConverter(
  options: AzureContentUnderstandingOptions,
): Converter;
```
