// @effect-diagnostics nodeBuiltinImport:off - Package lookup is synchronous and happens once at startup.
import * as NodeModule from "node:module";

import { isSpeechPlatformSupported } from "./platform.ts";
import type { SpeakerEngine } from "./native.ts";

// sherpa-onnx-node publishes prebuilt packages for these; its Windows ones are named "win-".
const PYANNOTE_PLATFORMS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "linux-x64",
  "linux-arm64",
]);

function pyannoteInstalled(platform: string, architecture: string) {
  try {
    const packagePath = NodeModule.findPackageJSON("sherpa-onnx-node", import.meta.url);
    if (!packagePath) return false;
    const target = `${platform === "win32" ? "win" : platform}-${architecture}`;
    NodeModule.createRequire(packagePath).resolve(`sherpa-onnx-${target}/sherpa-onnx.node`);
    return true;
  } catch {
    return false;
  }
}

/** The speaker models this machine can run; a missing native package hides its engine. */
export function availableSpeakerEngines(
  platform: string,
  architecture: string,
  libc: "gnu" | "musl" | undefined,
): SpeakerEngine[] {
  const glibc = platform !== "linux" || libc === "gnu";
  return [
    ...(isSpeechPlatformSupported(platform, architecture, libc) ? (["nemotron"] as const) : []),
    ...(glibc &&
    PYANNOTE_PLATFORMS.has(`${platform}-${architecture}`) &&
    pyannoteInstalled(platform, architecture)
      ? (["pyannote"] as const)
      : []),
  ];
}
