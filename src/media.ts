import { readCaptions } from "./captions.ts";
import type { TranscriptSegment, TranscriptWarning } from "./media/transcript.ts";

export type {
  FfmpegJob,
  FfmpegResult,
  FfmpegRunner,
  MediaOptions,
  MediaSource,
} from "./media/ffmpeg.ts";
export { ffmpegRunner } from "./media/ffmpeg.ts";
export type { MediaHeader } from "./header.ts";
export { readHeader } from "./header.ts";
export { mediaHeadBytes, mediaKind } from "./media/kind.ts";
export type {
  DecodeAudioOptions,
  MediaInfo,
  VideoFrame,
  StretchOptions,
  VideoFrameOptions,
} from "./media/decode.ts";
export {
  audioChunks,
  decodeAudio,
  mediaRevision,
  probeMedia,
  videoFrames,
} from "./media/decode.ts";
export type { AudioSamples } from "./media/wav.ts";
export { encodeWav } from "./media/wav.ts";
export type {
  AudioInput,
  HourlyPrice,
  Transcriber,
  TranscribeOptions,
  Transcript,
  TranscriptSegment,
  TranscriptWarning,
} from "./media/transcript.ts";
export { transcribe } from "./media/transcript.ts";
export type { DeviceReport } from "./media/device.ts";
export type {
  InstallProgress,
  ModelLocation,
  SpeechModel,
  SpeechModelFile,
  SpeechModelId,
} from "./media/models.ts";
export {
  defaultSpeechModel,
  installSpeechModel,
  loadTranscriber,
  speechModelInstalled,
  speechModels,
} from "./media/models.ts";
export type { ServiceTranscriberOptions, SpokenWord } from "./media/service.ts";
export { serviceTranscriber, speechSegments } from "./media/service.ts";
export type { ElevenLabsTranscriberOptions } from "./media/elevenlabs.ts";
export { elevenLabsTranscriber } from "./media/elevenlabs.ts";
export type { AssemblyAiTranscriberOptions } from "./media/assemblyai.ts";
export { assemblyAiTranscriber } from "./media/assemblyai.ts";
export type { DeepgramTranscriberOptions } from "./media/deepgram.ts";
export { deepgramTranscriber } from "./media/deepgram.ts";
export type { OpenRouterTranscriberOptions } from "./media/openrouter.ts";
export { openRouterTranscriber } from "./media/openrouter.ts";
export type { VercelAiGatewayTranscriberOptions } from "./media/vercel.ts";
export { vercelAiGatewayTranscriber } from "./media/vercel.ts";
export type { CloudflareAiGatewayTranscriberOptions } from "./media/cloudflare.ts";
export { cloudflareAiGatewayTranscriber } from "./media/cloudflare.ts";
export type { VideoConverterOptions } from "./media/video.ts";
export { videoConverter } from "./media/video.ts";
export type { TranscriptionConverterOptions } from "./media/converter.ts";
export { transcriptionConverter } from "./media/converter.ts";

/** Cues as plain text: entities decoded, speaker apart, rolling repeats removed. Throws for text that is not captions; an empty file gives no segments. Without `type`, the text tells which it is. */
export async function parseCaptions(
  text: string,
  options: { type?: "vtt" | "srt" } = {},
): Promise<{ segments: TranscriptSegment[]; warnings: TranscriptWarning[] }> {
  const { cues, warnings } = await readCaptions(text, options.type);
  return {
    segments: cues.flatMap(({ startS, endS, voices }) =>
      voices.map((voice) => ({ startS, endS, ...voice })),
    ),
    warnings,
  };
}
