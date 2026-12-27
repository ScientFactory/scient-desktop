import { PHONON_VOICE_CATALOGUE_URL } from "@t3tools/contracts/scient/phononVoiceCatalogue";
import type { DesktopPodcastNarrator } from "@t3tools/contracts/scient/chatGptDictation";

type ModelAsset = readonly [file: string, bytes: number, sha256: string];
export type PythonPodcastNarrator = Exclude<DesktopPodcastNarrator, "pocket">;

const supertonicUrl =
  "https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/";
const supertonicFiles = [
  [
    "onnx/duration_predictor.onnx",
    3700147,
    "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db",
  ],
  [
    "onnx/text_encoder.onnx",
    36416150,
    "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff",
  ],
  ["onnx/tts.json", 8253, "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09"],
  [
    "onnx/unicode_indexer.json",
    277676,
    "9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f",
  ],
  [
    "onnx/vector_estimator.onnx",
    256534781,
    "883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c",
  ],
  [
    "onnx/vocoder.onnx",
    101424195,
    "085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba",
  ],
  [
    "voice_styles/F1.json",
    292046,
    "bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2",
  ],
  [
    "voice_styles/F2.json",
    292423,
    "7c722c6a72707b1a77f035d67f0d1351ba187738e06f7683e8c72b1df3477fc6",
  ],
  [
    "voice_styles/F3.json",
    290794,
    "12f6ef2573baa2defa1128069cb59f203e3ab67c92af77b42df8a0e3a2f7c6ab",
  ],
  [
    "voice_styles/F4.json",
    291808,
    "c2fa764c1225a76dfc3e2c73e8aa4f70d9ee48793860eb34c295fff01c2e032b",
  ],
  [
    "voice_styles/F5.json",
    291479,
    "45966e73316415626cf41a7d1c6f3b4c70dbc1ba2bee5c1978ef0ce33244fc8d",
  ],
  [
    "voice_styles/M1.json",
    291748,
    "e35604687f5d23694b8e91593a93eec0e4eca6c0b02bb8ed69139ab2ea6b0a5b",
  ],
  [
    "voice_styles/M2.json",
    292055,
    "b76cbf62bac707c710cf0ae5aba5e31eea1a6339a9734bfae33ab98499534a50",
  ],
  [
    "voice_styles/M3.json",
    290198,
    "ea1ac35ccb91b0d7ecad533a2fbd0eec10c91513d8951e3b25fbba99954e159b",
  ],
  [
    "voice_styles/M4.json",
    291522,
    "ca8eefad4fcd989c9379032ff3e50738adc547eeb5e221b82593a6d7b3bac303",
  ],
  [
    "voice_styles/M5.json",
    291469,
    "dd22b92740314321f8ae11c5e87f8dd60d060f15dd3a632b5adf77f471f77af2",
  ],
] as const satisfies readonly ModelAsset[];

const chatterboxUrl =
  "https://huggingface.co/ResembleAI/chatterbox/resolve/5bb1f6ee58e50c3b8d408bc82a6d3740c2db6e18/";
const chatterboxFiles = [
  ["conds.pt", 107374, "6552d70568833628ba019c6b03459e77fe71ca197d5c560cef9411bee9d87f4e"],
  [
    "grapheme_mtl_merged_expanded_v1.json",
    69989,
    "69632f47220a788a52ce2661d096453c5655e9bf25289d89a8d832c46ee07dbf",
  ],
  ["s3gen.pt", 1057165844, "9b9ff07e60b20c136e2b1b3d7563a24604e8d2c4c267888d1ee929dd0151d2a3"],
  [
    "t3_mtl23ls_v3.safetensors",
    2143989928,
    "5abca8321ede76f8e61f1cc0d19aea6c946b28871017ce8726f8a69203f05953",
  ],
  ["ve.pt", 5698626, "4b16d836bc598509860f6fa068165a8bb5e9ac84f05582dfcf278a5a372879f1"],
] as const satisfies readonly ModelAsset[];

const chatterboxReference = "reference.ogg";
const chatterboxHebrew = "dicta-1.0.int8.onnx";
const chatterboxHebrewTokenizer = "dicta-tokenizer.json";
const hebrewDiacritizer = {
  bytes: 307492637,
  sha256: "7cce394d6fce84d41fa37cc791e734aff3cb79ee44f2dec616d6cb1c6aa8a74d",
  url:
    "https://github.com/thewh1teagle/dicta-onnx/releases/download/model-files-v1.0/" +
    chatterboxHebrew,
};
const reference = {
  bytes: 25822,
  sha256: "30bcb059e1103a144c14647d006221d9f0ee80b888647a604b192083aa255a95",
  url: PHONON_VOICE_CATALOGUE_URL + "samples/en/en-us/male/3_trevor_0zLApsZfVLLNaEGl.ogg",
};

const kittenUrl =
  "https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8/resolve/84781d74e29ee25217551556398b42f80593a813/";
const kittenFiles = [
  ["config.json", 688, "b66006ccbeccd4de5fc3c9272059c47f5725df7215fd889785c03602652fab64"],
  [
    "kitten_tts_nano_v0_8.onnx",
    24369971,
    "f7b0afcbee92870b32b8e0276d855b954dc25470c9f051b376ac7eee537c76fc",
  ],
  ["voices.npz", 3278902, "8aa7cee235abb0739cb51e6559685f65a4dacd95568833d05699b1633f519b3f"],
] as const satisfies readonly ModelAsset[];

export const podcastPythonModelFiles = {
  supertonic: supertonicFiles.map(([file]) => "supertonic/" + file),
  chatterbox: [
    ...chatterboxFiles.map(([file]) => "chatterbox/" + file),
    "chatterbox/" + chatterboxReference,
    "chatterbox/" + chatterboxHebrew,
    "chatterbox/" + chatterboxHebrewTokenizer,
  ],
  kitten: kittenFiles.map(([file]) => "kitten/" + file),
} satisfies Record<PythonPodcastNarrator, string[]>;

export const podcastPythonAssets = new Map<string, { bytes: number; sha256: string; url: string }>([
  ...supertonicFiles.map(
    ([file, bytes, sha256]) =>
      ["supertonic/" + file, { bytes, sha256, url: supertonicUrl + file }] as const,
  ),
  ...chatterboxFiles.map(
    ([file, bytes, sha256]) =>
      ["chatterbox/" + file, { bytes, sha256, url: chatterboxUrl + file }] as const,
  ),
  ...kittenFiles.map(
    ([file, bytes, sha256]) =>
      ["kitten/" + file, { bytes, sha256, url: kittenUrl + file }] as const,
  ),
  ["chatterbox/" + chatterboxReference, reference],
  ["chatterbox/" + chatterboxHebrew, hebrewDiacritizer],
  [
    "chatterbox/" + chatterboxHebrewTokenizer,
    {
      bytes: 18016,
      sha256: "8e62e3b46c924e14fc32c749ef8944c311411ce9c4dc01c5b606953a169140ba",
      url: "https://huggingface.co/dicta-il/dictabert-large-char-menaked/resolve/4dfc20b94565d7868e1c8c00bf039d38c071a062/tokenizer.json",
    },
  ],
]);
