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
const PACKAGE_MANIFEST = /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/u;
const NOT_CODE = /(?:\.d\.[cm]?ts|\.md|\.map|\/package\.json|\/(?:licen[cs]e|notice)[^/]*)$/iu;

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
export async function findUnlistedShippedPackages(
  resourcesDir: string,
): Promise<ReadonlyArray<string>> {
  const serverAsar = NodePath.join(resourcesDir, "server.asar");
  const { entries } = JSON.parse(
    extractFile(serverAsar, NodePath.normalize(LICENSE_MANIFEST_PATH)).toString("utf8"),
  ) as ThirdPartyLicenseManifest;
  const listed = new Set(entries.map((entry) => `${entry.name}@${entry.version}`));
  const unlisted = new Set<string>();

  const check = async (
    files: ReadonlyArray<string>,
    read: (file: string) => Buffer | Promise<Buffer>,
  ) => {
    const paths = files.map((file) => file.replaceAll("\\", "/").replace(/^\//u, ""));
    // Directories are listed too; only entries with an extension can be code.
    const code = paths.filter((file) => /\.[^/.]+$/u.test(file) && !NOT_CODE.test(file));
    for (const path of paths.filter((file) => PACKAGE_MANIFEST.test(file))) {
      const root = path.slice(0, -"package.json".length);
      const { name, version } = JSON.parse((await read(NodePath.normalize(path))).toString("utf8"));
      const identity = `${name}@${version}`;
      if (listed.has(identity) || isFirstPartyPackage(name)) continue;
      // Type-only packages carry no code and the list leaves them out on purpose.
      if (code.some((file) => file.startsWith(root))) unlisted.add(identity);
    }
  };

  for (const asar of [NodePath.join(resourcesDir, "app.asar"), serverAsar]) {
    await check(listPackage(asar, { isPack: false }), (file) => extractFile(asar, file));
  }
  const looseModules = await NodeFSP.readdir(NodePath.join(resourcesDir, "node_modules"), {
    recursive: true,
  });
  await check(
    looseModules.map((file) => `node_modules/${file}`),
    (file) => NodeFSP.readFile(NodePath.join(resourcesDir, file)),
  );
  return [...unlisted].sort();
}
