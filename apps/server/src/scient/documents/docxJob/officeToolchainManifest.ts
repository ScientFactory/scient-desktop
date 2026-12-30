/**
 * The one LibreOffice release Document Lab jobs are qualified with. Sizes and digests are those The
 * Document Foundation publishes; provisioning rejects any other bytes, and the server refuses a
 * receipt naming another version or build. Repin and requalify every target together. Targets
 * without an entry stay unavailable rather than borrowing another build.
 */

export type OfficePlatformArch = "darwin-arm64" | "darwin-x64" | "win32-x64" | "linux-x64";

export interface OfficeAsset {
  readonly fileName: string;
  /** The stable release on `OFFICE_TOOLCHAIN.stable`'s host, until a later release replaces it. */
  readonly stableUrl: string;
  /** The same bytes in the permanent archive, which names them after the full version. */
  readonly archiveUrl: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  /** The source revision this platform's `soffice --version` prints after the version. */
  readonly buildId: string;
  /** `dmg` is copied out of the mounted image, `msi` is unpacked by an administrative install, `deb-tar` is unpacked from its packages. */
  readonly archive: "dmg" | "msi" | "deb-tar";
}

/** What the engine prints. Its installers are published under the shorter release number. */
const VERSION = "26.8.4.1";
const RELEASE = "26.8.4";
/** Tag libreoffice-26.8.4.1. */
const BUILD = "5c56e20be6e87f32decd2f2b2a1193561a2fb49b";
/** Tag libreoffice-26.8.4.1-macfix1: both macOS installers were rebuilt from it. */
const MACOS_BUILD = "45ac747bff3b97c2a418fdd292fa62e321db726b";
const STABLE_HOST = "ftp.halifax.rwth-aachen.de";
const ARCHIVE_HOST = "downloadarchive.documentfoundation.org";
const MIRROR_REPOSITORY = "ScientFactory/scient-toolchains";
const MIRROR_TAG = `libreoffice-${RELEASE}`;

const published = (directory: string, target: string) => ({
  fileName: `LibreOffice_${RELEASE}_${target}`,
  stableUrl: `https://${STABLE_HOST}/tdf/libreoffice/stable/${RELEASE}/${directory}/LibreOffice_${RELEASE}_${target}`,
  archiveUrl: `https://${ARCHIVE_HOST}/libreoffice/old/${VERSION}/${directory}/LibreOffice_${VERSION}_${target}`,
});

export const OFFICE_TOOLCHAIN = {
  engine: "LibreOffice",
  version: VERSION,
  license: "MPL-2.0",
  sourceUrl: `https://download.documentfoundation.org/libreoffice/src/${RELEASE}/`,
  /**
   * Byte-for-byte copies of the installers below, tried before the official ones. They live in a
   * repository of their own, apart from product releases. GitHub answers with one redirect to a
   * `redirectHosts` name. Runbook: docs/operations/document-lab-office-mirror.md
   */
  mirror: {
    repository: MIRROR_REPOSITORY,
    releaseTag: MIRROR_TAG,
    baseUrl: `https://github.com/${MIRROR_REPOSITORY}/releases/download/${MIRROR_TAG}`,
    allowedHosts: ["github.com"],
    redirectHosts: ["release-assets.githubusercontent.com", "objects.githubusercontent.com"],
  },
  /**
   * One fixed mirror from The Document Foundation's own list. Its download.documentfoundation.org
   * redirects each client to a mirror of its choice, so no fixed list of hosts would hold.
   */
  stable: { allowedHosts: [STABLE_HOST] },
  archive: { allowedHosts: [ARCHIVE_HOST] },
  assets: {
    "darwin-arm64": {
      ...published("mac/aarch64", "MacOS_aarch64.dmg"),
      sha256: "1629464ee5531ffc20f22a9136ec0161931de99d79ca0013e5cab547117dcf5d",
      sizeBytes: 301_958_954,
      buildId: MACOS_BUILD,
      archive: "dmg",
    },
    "darwin-x64": {
      ...published("mac/x86_64", "MacOS_x86-64.dmg"),
      sha256: "3d441e6f88cbbd2117343617172c48c1b0c5804346c078ec1934fbb73fbe401d",
      sizeBytes: 310_531_298,
      buildId: MACOS_BUILD,
      archive: "dmg",
    },
    "win32-x64": {
      ...published("win/x86_64", "Win_x86-64.msi"),
      sha256: "ee44cbdb322e78eb730ccc4f6a3363443f71918b8ac7970dd3297a44da4588db",
      sizeBytes: 376_360_960,
      buildId: BUILD,
      archive: "msi",
    },
    "linux-x64": {
      ...published("deb/x86_64", "Linux_x86-64_deb.tar.gz"),
      sha256: "85f94dd96f82406b84270e3818666ef3a906a5963105fcf4c8e7724d3e6bff75",
      sizeBytes: 222_768_289,
      buildId: BUILD,
      archive: "deb-tar",
    },
  } satisfies Readonly<Record<OfficePlatformArch, OfficeAsset>>,
} as const;

export const officePlatformArch = (
  platform: string,
  arch: string,
): OfficePlatformArch | undefined => {
  const key = `${platform}-${arch}`;
  return key in OFFICE_TOOLCHAIN.assets ? (key as OfficePlatformArch) : undefined;
};

/** The first three words `soffice --version` prints on `platformArch`. */
export const pinnedOfficeVersion = (platformArch: OfficePlatformArch): string =>
  `${OFFICE_TOOLCHAIN.engine} ${OFFICE_TOOLCHAIN.version} ${OFFICE_TOOLCHAIN.assets[platformArch].buildId}`;

/** `soffice --version` output of the build pinned for `platformArch`, exactly. */
export const isPinnedOfficeVersion = (output: string, platformArch: OfficePlatformArch): boolean =>
  output.trim().split(/\s+/u).slice(0, 3).join(" ") === pinnedOfficeVersion(platformArch);
