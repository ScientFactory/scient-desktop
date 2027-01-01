/**
 * The pinned `wacli` release: exact URL, byte size and SHA-256 per platform; never resolve
 * "latest" at runtime. Repin every target together on upgrades and check that `wacli version`
 * still prints the pinned version. Windows Arm64 has no published build and stays unsupported
 * rather than receiving another architecture's binary.
 */
import * as Context from "effect/Context";

import type { PandocArchiveKind } from "../pandoc/pandocManifest.ts";

export interface WacliAsset {
  readonly fileName: string;
  readonly url: string;
  readonly sha256: string;
  /** Exact byte count of the pinned archive; a download that disagrees is rejected. */
  readonly sizeBytes: number;
  /** Both kinds expand with the system `tar` (see `PandocArchiveUnpacker`). */
  readonly archive: PandocArchiveKind;
  /** Path of the `wacli` executable inside the unpacked tree. */
  readonly executableRelativePath: string;
}

export type WacliPlatformArch =
  | "win32-x64"
  | "win32-arm64"
  | "darwin-x64"
  | "darwin-arm64"
  | "linux-x64"
  | "linux-arm64";

const WACLI_PLATFORM_ARCHES: ReadonlyArray<WacliPlatformArch> = [
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
  "linux-x64",
  "linux-arm64",
];

function isWacliPlatformArch(value: string): value is WacliPlatformArch {
  return (WACLI_PLATFORM_ARCHES as ReadonlyArray<string>).includes(value);
}

export interface WacliManifest {
  /** What `wacli version` prints for the pinned release. */
  readonly version: string;
  readonly license: string;
  /** Where the exact source of this release is published. */
  readonly sourceUrl: string;
  readonly assets: Readonly<Record<WacliPlatformArch, WacliAsset | null>>;
}

const VERSION = "0.31.0";
const RELEASE_BASE = `https://github.com/openclaw/wacli/releases/download/v${VERSION}`;

/**
 * Release downloads redirect once into GitHub's asset CDN. Every hop is checked against this
 * list; the digest check is what decides whether the bytes are the reviewed ones.
 */
export const WACLI_ALLOWED_HOSTS: ReadonlyArray<string> = [
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
];

const WACLI_SOURCE_URL = `https://github.com/openclaw/wacli/archive/refs/tags/v${VERSION}.tar.gz`;

// Every archive holds LICENSE, README.md and the executable at its top level.
const WACLI_MANIFEST: WacliManifest = {
  version: VERSION,
  license: "MIT",
  sourceUrl: WACLI_SOURCE_URL,
  assets: {
    "darwin-arm64": {
      fileName: `wacli_${VERSION}_darwin_arm64.tar.gz`,
      url: `${RELEASE_BASE}/wacli_${VERSION}_darwin_arm64.tar.gz`,
      sha256: "94210577de74639d34f463d84adc44b07d9b75c46043a981efbe70d2a39a275e",
      sizeBytes: 8_654_746,
      archive: "tar-gz",
      executableRelativePath: "wacli",
    },
    "darwin-x64": {
      fileName: `wacli_${VERSION}_darwin_amd64.tar.gz`,
      url: `${RELEASE_BASE}/wacli_${VERSION}_darwin_amd64.tar.gz`,
      sha256: "8f721f86a4b2425ac6636539a8c7b805c8436b59d73ef69dc2f29e344763610c",
      sizeBytes: 9_646_907,
      archive: "tar-gz",
      executableRelativePath: "wacli",
    },
    "linux-x64": {
      fileName: `wacli_${VERSION}_linux_amd64.tar.gz`,
      url: `${RELEASE_BASE}/wacli_${VERSION}_linux_amd64.tar.gz`,
      sha256: "fc6cda6e09caa11512effd121388ea5395c5d54a748c0798a4dbe4704a83260d",
      sizeBytes: 9_696_115,
      archive: "tar-gz",
      executableRelativePath: "wacli",
    },
    "linux-arm64": {
      fileName: `wacli_${VERSION}_linux_arm64.tar.gz`,
      url: `${RELEASE_BASE}/wacli_${VERSION}_linux_arm64.tar.gz`,
      sha256: "0ab1108db10bb32c0e4e2d92766e4914b99958c634c2baa0276531f1aad4ec23",
      sizeBytes: 8_872_777,
      archive: "tar-gz",
      executableRelativePath: "wacli",
    },
    "win32-x64": {
      fileName: `wacli_${VERSION}_windows_amd64.zip`,
      url: `${RELEASE_BASE}/wacli_${VERSION}_windows_amd64.zip`,
      sha256: "b3c6dc67cd1734be131b58977fc4039b9036d66719e2bd53e308fa9f04f644e6",
      sizeBytes: 9_857_928,
      archive: "zip",
      executableRelativePath: "wacli.exe",
    },
    // Upstream publishes no Windows Arm64 build of this release.
    "win32-arm64": null,
  },
};

/**
 * The manifest in force. A reference rather than a constant read so a test can pin a small
 * local artifact and exercise the real install path.
 */
export const WacliManifestRef = Context.Reference<WacliManifest>(
  "t3/scient/whatsapp/WacliManifest",
  { defaultValue: () => WACLI_MANIFEST },
);

const PLATFORM_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};
const ARCH_NAMES: Partial<Record<NodeJS.Architecture, string>> = { arm64: "Arm64", x64: "x64" };

export type WacliAssetLookup =
  | { readonly supported: true; readonly asset: WacliAsset }
  | { readonly supported: false; readonly message: string };

/**
 * The pinned asset for this platform and architecture, or a refusal a person can read.
 * Platform and architecture are looked up together so an Arm64 machine is never handed an x64
 * binary.
 */
export function resolveWacliAsset(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
  manifest: WacliManifest = WACLI_MANIFEST,
): WacliAssetLookup {
  const platformArch = `${platform}-${arch}`;
  const asset = isWacliPlatformArch(platformArch) ? manifest.assets[platformArch] : null;
  if (asset != null) return { supported: true, asset };
  return {
    supported: false,
    message: `WhatsApp linking is not available on ${PLATFORM_NAMES[platform] ?? platform} ${
      ARCH_NAMES[arch] ?? arch
    } yet.`,
  };
}
