// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise real package trees and archives.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { createPackage } from "@electron/asar";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  addStagedPackagesToLicenses,
  findUnlistedShippedPackages,
} from "./scient-shipped-licenses.ts";

const LICENSES = "apps/server/dist/client/third-party-licenses.json";
let root: string;

beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-shipped-licenses-"));
});
afterEach(() => NodeFSP.rm(root, { force: true, recursive: true }));

async function write(path: string, contents: unknown) {
  const target = NodePath.join(root, path);
  await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
  await NodeFSP.writeFile(
    target,
    typeof contents === "string" ? contents : JSON.stringify(contents),
  );
}

const entry = (name: string) => ({
  bundles: ["web"],
  kind: "package",
  license: "MIT",
  name,
  noticeText: `${name} notice`,
  sourceUrl: null,
  version: "1.0.0",
});
const licenseList = (...names: string[]) => ({ schemaVersion: 1, entries: names.map(entry) });

async function installPackage(modules: string, name: string, extra: object, license?: string) {
  await write(`${modules}/${name}/package.json`, {
    name,
    version: "1.0.0",
    license: "MIT",
    main: "index.js",
    ...extra,
  });
  await write(`${modules}/${name}/index.js`, "");
  if (license !== undefined) await write(`${modules}/${name}/LICENSE`, license);
}

describe("staged Windows packages", () => {
  const complete = () =>
    addStagedPackagesToLicenses({
      repoRoot: root,
      serverStageDir: NodePath.join(root, "server"),
      packageManifests: [
        { bundle: "server", path: NodePath.join(root, "server/package.json") },
        { bundle: "desktop", path: NodePath.join(root, "app/package.json") },
      ],
    });

  beforeEach(async () => {
    await write("third-party-licenses.config.json", {});
    await write(`server/${LICENSES}`, licenseList("addon", "addon-linux-x64"));
    await write("server/package.json", { name: "server", dependencies: { addon: "1.0.0" } });
    await write("app/package.json", {
      name: "app",
      dependencies: { "keys-win32-x64": "1.0.0" },
    });
    await installPackage("app/node_modules", "keys-win32-x64", {}, "Keys terms");
  });

  it("adds the Windows builds of both stages with their notices", async () => {
    const repository = "https://github.com/example/addon";
    await installPackage(
      "server/node_modules",
      "addon",
      {
        repository,
        optionalDependencies: {
          "addon-linux-x64": "1.0.0",
          "addon-win32-x64": "1.0.0",
          "addon-win32-ia32-msvc": "1.0.0",
          "@anthropic-ai/claude-agent-sdk-win32-x64": "1.0.0",
        },
      },
      "Addon terms",
    );
    // Platform packages often carry no license file and rely on their main package's.
    await installPackage("server/node_modules", "addon-win32-x64", { repository });
    // Neither of these reaches the installer.
    await installPackage("server/node_modules", "addon-win32-ia32-msvc", { repository });
    await installPackage("server/node_modules", "@anthropic-ai/claude-agent-sdk-win32-x64", {});

    expect(await complete()).toEqual(["addon-win32-x64@1.0.0", "keys-win32-x64@1.0.0"]);

    const { entries } = JSON.parse(
      await NodeFSP.readFile(NodePath.join(root, "server", LICENSES), "utf8"),
    ) as { entries: ReadonlyArray<{ name: string; noticeText: string; bundles: string[] }> };
    expect(entries.map((item) => [item.name, item.noticeText, item.bundles])).toEqual([
      ["addon", "addon notice", ["web"]],
      ["addon-linux-x64", "addon-linux-x64 notice", ["web"]],
      ["addon-win32-x64", "Addon terms", ["server"]],
      ["keys-win32-x64", "Keys terms", ["desktop"]],
    ]);
  });

  it("fails when a staged package has no license notice", async () => {
    await installPackage("server/node_modules", "addon", {
      optionalDependencies: { "addon-win32-x64": "1.0.0" },
    });
    await installPackage("server/node_modules", "addon-win32-x64", {});
    await expect(complete()).rejects.toThrow("addon-win32-x64@1.0.0 does not include a license");
  });
});

it("reports packaged code that the license list omits, wherever it ships", async () => {
  await write(`server/${LICENSES}`, licenseList("listed", "@zip.js/zip.js"));
  await installPackage("server/node_modules", "listed", {});
  await installPackage("server/node_modules/listed/node_modules", "@scope/nested", {});
  await installPackage("server/node_modules", "@t3tools/shared", {});
  // Archive listings include the folder itself, whose name looks like a file.
  await installPackage("server/node_modules", "@zip.js/zip.js", {});
  await installPackage("server/node_modules/only-types/node_modules", "@zip.js/zip.js", {});
  await write("server/node_modules/only-types/package.json", {
    name: "only-types",
    version: "1.0.0",
    types: "index.d.ts",
  });
  await write("server/node_modules/only-types/index.d.ts", "");
  await write("server/node_modules/only-types/license", "");
  await write("server/node_modules/only-types/tsconfig.json", "{}");
  await write("server/node_modules/.pnpm/lock.yaml", "");
  await installPackage("server/node_modules/only-types/node_modules", "listed", {});
  await installPackage("app/node_modules", "keys-win32-x64", {});
  await installPackage("resources/node_modules", "@cursor/sdk-win32-x64", {});
  const resources = NodePath.join(root, "resources");
  await createPackage(NodePath.join(root, "server"), NodePath.join(resources, "server.asar"));
  await createPackage(NodePath.join(root, "app"), NodePath.join(resources, "app.asar"));

  const wslRuntimeMembers = [
    "node_modules/listed/index.js",
    "node_modules/@speech/linux-x64/engine.so",
  ];
  expect(await findUnlistedShippedPackages({ resourcesDir: resources, wslRuntimeMembers })).toEqual(
    [
      "@cursor/sdk-win32-x64@1.0.0",
      "@scope/nested@1.0.0",
      "@speech/linux-x64",
      "keys-win32-x64@1.0.0",
    ],
  );
});
