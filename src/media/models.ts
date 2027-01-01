import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ConvertError } from "../errors.ts";
import { checkCoherePlatform, COHERE_JOIN, loadCohere } from "./cohere.ts";
import { type Device, type DeviceReport, devices } from "./device.ts";
import files from "./model-files.json" with { type: "json" };
import { loadParakeet, PARAKEET_JOIN } from "./parakeet.ts";
import type { Transcriber } from "./transcript.ts";
import { loadWhisper, WHISPER_JOIN } from "./whisper.ts";

export type SpeechModelId =
  "cohere-transcribe-2.0-nano" | "parakeet-tdt-0.6b-v3" | "whisper-large-v3-turbo";

export interface SpeechModelFile {
  folder: string;
  path: string;
  sha256: string;
  bytes: number;
  urls: readonly string[];
}

export interface SpeechModel {
  id: SpeechModelId;
  /** The loaded transcriber's `revision`, known without loading it. */
  revision: string;
  title: string;
  licence: string;
  /** Download size, with any helper model. */
  bytes: number;
  languages: "many" | readonly string[];
  /** Pinned files, each under `<modelsDir>/<folder>/`. */
  files: readonly SpeechModelFile[];
}

export interface ModelLocation {
  /**
   * Defaults to Cohere Transcribe 2.0 Nano. See `speechModels[model].languages`.
   * Choose Parakeet for the other European languages it supports, Whisper for the rest.
   */
  model?: SpeechModelId;
  /** Folder that holds a folder for each model. */
  modelsDir: string;
}

function model(
  id: SpeechModelId,
  join: string,
  about: Pick<SpeechModel, "title" | "licence" | "languages">,
  folders: readonly (keyof typeof files)[],
  copies?: string,
): SpeechModel {
  const all = folders.flatMap((folder) =>
    files[folder].files.map((f) => ({
      folder,
      ...f,
      urls: [
        `https://huggingface.co/${files[folder].repo}/resolve/${files[folder].revision}/${f.path}`,
        ...(copies === undefined ? [] : [`${copies}/${f.path.replaceAll("/", "_")}`]),
      ],
    })),
  );
  return {
    id,
    revision: [...folders.map((f) => files[f].revision.slice(0, 12)), join].join("-"),
    ...about,
    bytes: all.reduce((sum, f) => sum + f.bytes, 0),
    files: all,
  };
}

/** The languages that Parakeet v3's model card names. */
const europe = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split(
  " ",
);

export const speechModels: Readonly<Record<SpeechModelId, SpeechModel>> = {
  "cohere-transcribe-2.0-nano": model(
    "cohere-transcribe-2.0-nano",
    COHERE_JOIN,
    {
      title: "Cohere Transcribe 2.0 Nano",
      licence: "Apache-2.0",
      languages: "ar de el en es fr it ja ko nl pl pt vi zh".split(" "),
    },
    ["cohere-transcribe-2.0-nano"],
    "https://github.com/clockgrove/groveconvert/releases/download/models-cohere-transcribe-nano",
  ),
  "parakeet-tdt-0.6b-v3": model(
    "parakeet-tdt-0.6b-v3",
    PARAKEET_JOIN,
    { title: "Parakeet TDT 0.6B v3", licence: "CC-BY-4.0", languages: europe },
    ["parakeet-tdt-0.6b-v3", "silero-vad"],
    // The same files, for when Hugging Face cannot be reached.
    "https://github.com/clockgrove/groveconvert/releases/download/models-parakeet-v3",
  ),
  "whisper-large-v3-turbo": model(
    "whisper-large-v3-turbo",
    WHISPER_JOIN,
    { title: "Whisper large-v3 turbo", licence: "MIT", languages: "many" },
    ["whisper-large-v3-turbo"],
  ),
};

export const defaultSpeechModel: SpeechModelId = "cohere-transcribe-2.0-nano";

function find({ model = defaultSpeechModel, modelsDir }: ModelLocation): SpeechModel {
  if (typeof modelsDir !== "string" || modelsDir === "") {
    throw new TypeError("modelsDir must be a folder's path");
  }
  if (Object.hasOwn(speechModels, model)) return speechModels[model];
  throw new ConvertError(
    "invalid_input",
    `No speech model named ${model}; there are ${Object.keys(speechModels).join(" and ")}`,
    { option: "model" },
  );
}

const placeOf = (modelsDir: string, f: SpeechModelFile): string =>
  join(modelsDir, f.folder, f.path);

/** Whether a file holds the pinned bytes. Streamed: one can pass 2 GiB, more than one read takes. */
async function matches(path: string, f: SpeechModelFile, signal?: AbortSignal): Promise<boolean> {
  const size = await stat(path).then(
    (s) => s.size,
    () => -1,
  );
  if (size !== f.bytes) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { ...(signal ? { signal } : {}) })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex") === f.sha256;
}

/** Whether every file is there with its pinned hash. */
export async function speechModelInstalled(where: ModelLocation): Promise<boolean> {
  for (const f of find(where).files) {
    if (!(await matches(placeOf(where.modelsDir, f), f))) return false;
  }
  return true;
}

export interface InstallProgress {
  file: string;
  bytes: number;
  totalBytes: number;
}

/** Downloads what is missing. The only call here that opens a connection. */
export async function installSpeechModel(
  options: ModelLocation & {
    /** Called as each file arrives, with its bytes so far and its size. */
    onProgress?: (p: InstallProgress) => void;
    signal?: AbortSignal;
  },
): Promise<void> {
  const { modelsDir, onProgress, signal } = options;
  for (const f of find(options).files) {
    signal?.throwIfAborted();
    const target = placeOf(modelsDir, f);
    if (await matches(target, f, signal)) continue;
    await download(f, target, onProgress, signal);
  }
}

async function download(
  f: SpeechModelFile,
  target: string,
  onProgress?: (p: InstallProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const file = `${f.folder}/${f.path}`;
  await mkdir(dirname(target), { recursive: true });
  let last: unknown;
  for (const url of f.urls) {
    const part = `${target}.${process.pid}.${Date.now()}.part`;
    try {
      const response = await fetch(url, { ...(signal ? { signal } : {}) });
      if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`);
      const hash = createHash("sha256");
      let bytes = 0;
      const check = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > f.bytes) return done(new Error(`${file} is larger than its pinned size`));
          hash.update(chunk);
          onProgress?.({ file, bytes, totalBytes: f.bytes });
          done(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
        check,
        createWriteStream(part, { flags: "wx" }),
        { ...(signal ? { signal } : {}) },
      );
      if (hash.digest("hex") !== f.sha256) {
        throw new Error(`${file} does not match its pinned hash`);
      }
      await rename(part, target);
      return;
    } catch (e) {
      await rm(part, { force: true });
      signal?.throwIfAborted();
      last = e;
    }
  }
  throw new ConvertError(
    "unavailable",
    `Could not download ${file}: ${last instanceof Error ? last.message : String(last)}`,
    { reason: "download_failed", file, urls: f.urls },
    { cause: last },
  );
}

/** Checks that the model's files are there. The model and its native packages load at the first transcription. */
export async function loadTranscriber(
  options: ModelLocation & {
    /** Nano always uses the CPU. For other models "auto" tries CUDA or DirectML first, and is the CPU on a Mac. "coreml" is for a Mac with Apple silicon. Default "auto". */
    device?: Device;
    /** Called when a model first runs, and again if it falls back. */
    onDevice?: (report: DeviceReport) => void;
  },
): Promise<Transcriber> {
  const { modelsDir, device = "auto", onDevice } = options;
  if (!devices.includes(device)) {
    throw new ConvertError("invalid_input", `device must be one of ${devices.join(", ")}`, {
      option: "device",
    });
  }
  const chosen = find(options);
  if (chosen.id === "cohere-transcribe-2.0-nano") checkCoherePlatform();
  const missing: string[] = [];
  for (const f of chosen.files) {
    const size = await stat(placeOf(modelsDir, f)).then(
      (s) => s.size,
      () => -1,
    );
    if (size !== f.bytes) missing.push(`${f.folder}/${f.path}`);
  }
  if (missing.length > 0) {
    throw new ConvertError(
      "unavailable",
      `${chosen.title} is not installed in ${modelsDir}; install it with installSpeechModel`,
      { reason: "model_missing", model: chosen.id, missing },
    );
  }
  const where = {
    modelsDir: resolve(modelsDir),
    device,
    ...(onDevice ? { onDevice } : {}),
    id: chosen.id,
    revision: chosen.revision,
  };
  if (chosen.id === "cohere-transcribe-2.0-nano" && chosen.languages !== "many")
    return loadCohere({ ...where, languages: chosen.languages });
  return chosen.languages === "many"
    ? loadWhisper(where)
    : loadParakeet({ ...where, languages: chosen.languages });
}
