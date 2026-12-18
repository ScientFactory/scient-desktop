/**
 * Scient's own FFmpeg and FFprobe, built by scripts/stage-media-tools.ts: exact URL, size and
 * SHA-256 per platform, never resolved at runtime. Repin every target together after a rebuild
 * (docs/operations/media-tools.md); a target without a build stays unsupported.
 */
import * as Context from "effect/Context";

export interface MediaToolsAsset {
  readonly fileName: string;
  readonly url: string;
  readonly sha256: string;
  /** Exact byte count of the pinned archive; a download that disagrees is rejected. */
  readonly sizeBytes: number;
}

export type MediaToolsPlatformArch =
  | "win32-x64"
  | "win32-arm64"
  | "darwin-x64"
  | "darwin-arm64"
  | "linux-x64"
  | "linux-arm64";

const PLATFORM_ARCHES: ReadonlyArray<MediaToolsPlatformArch> = [
  "win32-x64",
  "win32-arm64",
  "darwin-x64",
  "darwin-arm64",
  "linux-x64",
  "linux-arm64",
];

export interface MediaToolsManifest {
  /** What `ffmpeg -version` prints after "ffmpeg version ". */
  readonly release: string;
  readonly assets: Readonly<Record<MediaToolsPlatformArch, MediaToolsAsset | null>>;
}

const RELEASE = "9.0.3-scient1";
const BASE =
  "https://raw.githubusercontent.com/ScientFactory/scient-desktop/automation/media-tools-v1";

/** The branch is served from one host with no redirect; the digest decides the bytes. */
export const MEDIA_TOOLS_ALLOWED_HOSTS: ReadonlyArray<string> = ["raw.githubusercontent.com"];

const asset = (platformArch: MediaToolsPlatformArch, sha256: string, sizeBytes: number) => {
  const fileName = `scient-media-tools-${RELEASE}-${platformArch}.tar.gz`;
  return { fileName, url: `${BASE}/${RELEASE}/${fileName}`, sha256, sizeBytes };
};

const MEDIA_TOOLS_MANIFEST: MediaToolsManifest = {
  release: RELEASE,
  assets: {
    "darwin-arm64": asset("darwin-arm64", "", 0),
    "darwin-x64": asset("darwin-x64", "", 0),
    "linux-x64": asset("linux-x64", "", 0),
    "linux-arm64": asset("linux-arm64", "", 0),
    "win32-x64": asset("win32-x64", "", 0),
    // Not built yet: Windows on Arm uses an FFmpeg of its own.
    "win32-arm64": null,
  },
};

/** The manifest in force; a test pins a small local archive to exercise the real install. */
export const MediaToolsManifestRef = Context.Reference<MediaToolsManifest>(
  "t3/scient/media/MediaToolsManifest",
  { defaultValue: () => MEDIA_TOOLS_MANIFEST },
);

/** The pinned archive for this platform and architecture, looked up together. */
export function resolveMediaToolsAsset(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
  manifest: MediaToolsManifest = MEDIA_TOOLS_MANIFEST,
): MediaToolsAsset | null {
  const key = `${platform}-${arch}`;
  const found = (PLATFORM_ARCHES as ReadonlyArray<string>).includes(key)
    ? manifest.assets[key as MediaToolsPlatformArch]
    : null;
  return found && /^[a-f0-9]{64}$/u.test(found.sha256) && found.sizeBytes > 0 ? found : null;
}
