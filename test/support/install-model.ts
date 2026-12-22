import { installSpeechModel, type SpeechModelId } from "../../src/media.ts";

// Downloads the model that test/media/speech.test.ts runs: GROVECONVERT_TEST_MODEL, into GROVECONVERT_TEST_MODELS.
const { GROVECONVERT_TEST_MODEL: model, GROVECONVERT_TEST_MODELS: modelsDir } = process.env;
if (!model || !modelsDir)
  throw new Error("Set GROVECONVERT_TEST_MODEL and GROVECONVERT_TEST_MODELS");
await installSpeechModel({ model: model as SpeechModelId, modelsDir });
