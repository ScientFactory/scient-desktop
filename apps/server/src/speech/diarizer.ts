import type { ModelFile } from "./SpeechModelStore.ts";

// Speaker models are pinned like Silero and fetched on first use. Windows keeps them in
// %LOCALAPPDATA%: a home folder there may be a slow network share.

const NEMOTRON_REPOSITORY = {
  id: "handy-computer/Nemotron-3-Diarization-gguf",
  revision: "dfb4385f5adcd8a108821404b787dbf3835b4590",
  machineLocal: true,
} as const;

/** NVIDIA Nemotron-3-Diarization, Q8_0, on transcribe-cpp's DIARIZE role. At most 8 voices. */
export const NEMOTRON_DIARIZER: ModelFile = {
  ...NEMOTRON_REPOSITORY,
  filename: "Nemotron-3-Diarization-Q8_0.gguf",
  size: 108_664_384,
  sha256: "8bb6dbb3de10c94f2b413e83e0219f6a7c4a86e3a9be3074e2b46e17b9770028",
};
export const NEMOTRON_MAX_SPEAKERS = 8;

// OpenMDW-1.1 asks that its text and the model's notices travel with the weights.
const NEMOTRON_NOTICES: readonly ModelFile[] = [
  {
    ...NEMOTRON_REPOSITORY,
    filename: "LICENSE",
    localName: "Nemotron-3-Diarization.LICENSE.txt",
    size: 2_629,
    sha256: "be21b29b1c69af5b4a4e60a6bd7bc933eec374e52be29d1ebb9e6a17a6588491",
  },
  {
    ...NEMOTRON_REPOSITORY,
    filename: "NOTICE",
    localName: "Nemotron-3-Diarization.NOTICE.txt",
    size: 555,
    sha256: "48817a733bbad84f34c1f67f543e472d9f8fdacc02cd51bd331006aa57bb8e52",
  },
];

const PYANNOTE_REPOSITORY = {
  // The same bytes as model.onnx in sherpa-onnx's `speaker-segmentation-models` release archive,
  // published as single files so the store can verify and resume them.
  id: "csukuangfj/sherpa-onnx-pyannote-segmentation-3-0",
  revision: "9403a6902bb58e3d5ae8c7e77c3422de279db2e0",
  machineLocal: true,
} as const;

/** pyannote segmentation-3.0 (MIT), exported to ONNX by sherpa-onnx. */
export const PYANNOTE_SEGMENTATION: ModelFile = {
  ...PYANNOTE_REPOSITORY,
  filename: "model.onnx",
  localName: "pyannote-segmentation-3.0.onnx",
  size: 5_992_913,
  sha256: "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079",
};

/** WeSpeaker ResNet34-LM trained on VoxCeleb (CC-BY-4.0), from sherpa-onnx's release. */
export const WESPEAKER_EMBEDDING: ModelFile = {
  id: "k2-fsa/sherpa-onnx",
  revision: "speaker-recongition-models",
  filename: "wespeaker_en_voxceleb_resnet34_LM.onnx",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx",
  size: 26_530_589,
  sha256: "ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b",
  machineLocal: true,
};

const PYANNOTE_NOTICES: readonly ModelFile[] = [
  {
    ...PYANNOTE_REPOSITORY,
    filename: "LICENSE",
    localName: "pyannote-segmentation-3.0.LICENSE.txt",
    size: 1_061,
    sha256: "14d7016ad68e7394d6e6b78d96cc2ae431c905287b89674cfdf021e79e62b8ba",
  },
];

/** The files each speaker engine downloads, model weights first. */
export const SPEAKER_MODEL_FILES = {
  nemotron: [NEMOTRON_DIARIZER, ...NEMOTRON_NOTICES],
  pyannote: [PYANNOTE_SEGMENTATION, WESPEAKER_EMBEDDING, ...PYANNOTE_NOTICES],
} as const;

/** sherpa's default of 0.5 split a two-person talk into 14 voices; 1.0 merged AMI's four into two. */
export const PYANNOTE_CLUSTER_THRESHOLD = 0.9;
