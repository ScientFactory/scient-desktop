// oxlint-disable effecttsgo/node-builtin-import -- Runs in the packager and the standalone artifact verifier.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { extractFile, listPackage } from "@electron/asar";

import {
  addThirdPartyLicensePackages,
  isFirstPartyPackage,
  THIRD_PARTY_LICENSES_FILE_NAME,
  type ThirdPartyLicenseManifest,
  type ThirdPartyLicensePackageManifest,
} from "./third-party-licenses.ts";

// The web build lists the native packages installed for its own machine. Releases build it on
// Linux, so Windows packaging adds the packages it stages and then checks what it packaged.

const LICENSE_MANIFEST_PATH = `apps/server/dist/client/${THIRD_PARTY_LICENSES_FILE_NAME}`;
// Installed in the stage, but the packager leaves them out of the Windows app.
const STAGED_BUT_NOT_SHIPPED = /^@anthropic-ai\/claude-agent-sdk-|-win32-ia32(?:-|$)/u;
// A nested package's files belong to it rather than to the package around it. Excluding "." and "@"
// first leaves out pnpm's node_modules/.pnpm files and a scope folder read as a package.
const PACKAGE_FILE =
  /^((?:.*\/)?node_modules\/((?:@[^/]+\/)?[^.@/][^/]*)\/)((?!(?:.*\/)?node_modules\/).+)$/u;
const NOT_CODE =
  /(?:\.d\.[cm]?ts|\.md|\.map|(?:^|\/)(?:package|tsconfig[^/]*)\.json|(?:^|\/)(?:licen[cs]e|notice)(?:\.txt)?)$/iu;

/** Packages owning at least one code file. Type-only packages are left off the list on purpose. */
function packagesWithCode(files: ReadonlyArray<string>): ReadonlyMap<string, string> {
  const packages = new Map<string, string>();
  for (const file of files) {
    const [, root, name, inner] =
      PACKAGE_FILE.exec(file.replaceAll("\\", "/").replace(/^\//u, "")) ?? [];
    if (root === undefined || name === undefined || inner === undefined) continue;
    // Listings include directories; only an entry with an extension counts.
    if (!/\.[^/.]+$/u.test(inner) || NOT_CODE.test(inner) || isFirstPartyPackage(name)) continue;
    packages.set(root, name);
  }
  return packages;
}

/** Adds staged packages missing from the client's list. Fails when one has no license notice. */
export async function addStagedPackagesToLicenses(input: {
  readonly repoRoot: string;
  readonly serverStageDir: string;
  readonly packageManifests: ReadonlyArray<ThirdPartyLicensePackageManifest>;
}): Promise<ReadonlyArray<string>> {
  const path = NodePath.join(input.serverStageDir, LICENSE_MANIFEST_PATH);
  const manifest = JSON.parse(await NodeFSP.readFile(path, "utf8")) as ThirdPartyLicenseManifest;
  const completed = await addThirdPartyLicensePackages(manifest, {
    configFile: NodePath.join(input.repoRoot, "third-party-licenses.config.json"),
    packageManifests: input.packageManifests,
    exclude: (name) => STAGED_BUT_NOT_SHIPPED.test(name),
  });
  await NodeFSP.writeFile(path, `${JSON.stringify(completed.manifest)}\n`, "utf8");
  return completed.added;
}

/** Names packages that ship code in a packaged Windows app but are absent from its license list. */
export async function findUnlistedShippedPackages(input: {
  readonly resourcesDir: string;
  /** The WSL runtime archive's members. It holds Linux packages that server.asar leaves out. */
  readonly wslRuntimeMembers: ReadonlyArray<string>;
}): Promise<ReadonlyArray<string>> {
  const serverAsar = NodePath.join(input.resourcesDir, "server.asar");
  const { entries } = JSON.parse(
    extractFile(serverAsar, NodePath.normalize(LICENSE_MANIFEST_PATH)).toString("utf8"),
  ) as ThirdPartyLicenseManifest;
  const noticed = entries.filter((entry) => entry.kind === "package" && entry.noticeText.trim());
  const listed = new Set(noticed.map((entry) => `${entry.name}@${entry.version}`));
  const listedNames = new Set(noticed.map((entry) => entry.name));
  const unlisted = new Set<string>();
  const checked = new Set<string>();

  const check = async (
    files: ReadonlyArray<string>,
    read: (file: string) => Buffer | Promise<Buffer>,
  ) => {
    for (const [root, folder] of packagesWithCode(files)) {
      checked.add(folder);
      const manifest = await read(NodePath.normalize(`${root}package.json`));
      const { name, version } = JSON.parse(manifest.toString("utf8"));
      if (!listed.has(`${name}@${version}`)) unlisted.add(`${name}@${version}`);
    }
  };
  for (const asar of [NodePath.join(input.resourcesDir, "app.asar"), serverAsar]) {
    await check(listPackage(asar, { isPack: false }), (file) => extractFile(asar, file));
  }
  const looseModules = await NodeFSP.readdir(NodePath.join(input.resourcesDir, "node_modules"), {
    recursive: true,
  });
  await check(
    looseModules.map((file) => `node_modules/${file}`),
    (file) => NodeFSP.readFile(NodePath.join(input.resourcesDir, file)),
  );
  // Packed from the same staged tree as server.asar, so only the packages it adds need checking.
  for (const name of packagesWithCode(input.wslRuntimeMembers).values()) {
    if (!checked.has(name) && !listedNames.has(name)) unlisted.add(name);
  }
  return [...unlisted].sort();
}
