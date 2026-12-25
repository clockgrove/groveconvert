# Transcribe in the cloud

Each service below has a transcriber in `@clockgrove/groveconvert/media`; pass it to `transcriptionConverter`. The result has a paragraph for each sentence, with its speaker when there are several, and `{ startS, endS }` anchors. Which types a service takes is for the service or the model to say, where its entry does not. All have been tried against the live service. To do it on your own machine, see [media.md](../media.md). On Azure, use [Content Understanding](azure.md#audio-and-video).

[media.md](../media.md#transcribe-with-a-hosted-service) has the script and the options for each. For another speech service, [wrap it](../media.md#use-your-own-transcriber): that takes about 40 lines.

## ElevenLabs

`elevenLabsTranscriber`.

- **Sends:** the audio or video file, as it is, in every audio and video type that GroveConvert detects. To: ElevenLabs Speech to Text; model `scribe_v3` by default.
- **Needs:** a key. The examples read the key from `ELEVENLABS_API_KEY`.
- **Size limit:** 5 GB.
- **Retention:** Defaults to `"provider-terms"`. `"zero"` works only for an enterprise account; another gets `unavailable` with `no_zero_retention`.
- **Price:** $0.20 for each hour of a recording, for `scribe_v3` and `scribe_v2`; from https://elevenlabs.io/pricing/api, read 2026-12-22. Any other model is `"unknown"`.

## AssemblyAI

`assemblyAiTranscriber`.

- **Sends:** the audio or video file, as it is, by upload. To: AssemblyAI upload and transcript; model `assemblyai-stt-3-7`.
- **Needs:** a key. The examples read the key from `ASSEMBLYAI_API_KEY`.
- **Size limit:** 2.2 GB.
- **Retention:** Only `"provider-terms"`. AssemblyAI has no per-request way to keep nothing, so `"zero"` is `invalid_input`.
- **Price:** $0.21 for each hour of a recording for `assemblyai-stt-3-7`, and $0.23 with speaker labels; from https://www.assemblyai.com/pricing, read 2026-12-22. Any other model is `"unknown"`.

## Deepgram

`deepgramTranscriber`.

- **Sends:** the audio or video file, as it is, in one `POST https://api.deepgram.com/v1/listen`. To: Deepgram pre-recorded speech to text; model `nova-3` by default.
- **Needs:** a key. The examples read the key from `DEEPGRAM_API_KEY`.
- **Size limit:** 2 GB.
- **Retention:** Defaults to `"provider-terms"`: Deepgram may keep requests for its Model Improvement Program. `"zero"` sends `mip_opt_out=true`.
- **Price:** $0.258 for each hour of a recording ($0.0043 a minute, Nova-3 Monolingual, pre-recorded, pay as you go; speaker diarization and smart formatting included), for `nova-3` and `nova-3-general`; from https://deepgram.com/pricing, read 2026-12-22. Any other model, and `retention: "zero"`, is `"unknown"`.

## OpenRouter

`openRouterTranscriber`.

- **Sends:** the audio or video file, as a multipart form. To: The model you choose, through OpenRouter.
- **Needs:** a key, and a model you choose. The examples read the key from `OPENROUTER_API_KEY`.
- **Size limit:** 25 MB.
- **Retention:** Defaults to `"provider-terms"`. `"zero"` sends `provider.zdr: true`; a model with no such endpoint fails.
- **Price:** `"unknown"`: OpenRouter gives prices per token, not per hour.

## Vercel AI Gateway

`vercelAiGatewayTranscriber`.

- **Sends:** the audio or video file, as base64 in a JSON body to `POST https://ai-gateway.vercel.sh/v4/ai/transcription-model`. To: The model you choose, through the Vercel AI Gateway.
- **Needs:** a key, and a model you choose. The examples read the key from `AI_GATEWAY_API_KEY`.
- **Size limit:** 400,000,000 bytes, set by this package.
- **Retention:** Defaults to `"provider-terms"`. `"zero"` sends `providerOptions.gateway.zeroDataRetention: true`; a model with no such provider fails.
- **Price:** `"unknown"`: the gateway lists a price per second for each model, which changes with its catalog; from https://ai-gateway.vercel.sh/v1/models.

## Cloudflare AI Gateway

`cloudflareAiGatewayTranscriber`.

- **Sends:** the audio or video file, as base64 in JSON to `POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run`. To: `elevenlabs/scribe-v3`, `xai/grok-stt` or `@cf/openai/whisper-large-v3-turbo`, through the Cloudflare AI Gateway.
- **Needs:** a token, an `accountId`, and one of three models. The examples read the key from `CLOUDFLARE_API_TOKEN`.
- **Size limit:** 18,749,925 bytes for scribe and grok, 400,000,000 for whisper.
- **Retention:** Defaults to `"provider-terms"`. `"zero"` only for `@cf/openai/whisper-large-v3-turbo`; the others fail at construction.
- **Price:** Charged by the length of the recording: $0.03078 for each hour for `@cf/openai/whisper-large-v3-turbo`, $0.19998 for `elevenlabs/scribe-v3` and $0.10002 for `xai/grok-stt`; from Cloudflare's model pages, read 2026-12-22.
