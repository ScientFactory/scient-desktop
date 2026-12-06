// @effect-diagnostics nodeBuiltinImport:off - Tests exercise the Node filesystem build boundary.

import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { generateThirdPartyLicenseManifest } from "./third-party-licenses.js";

const tempDirectories: string[] = [];

async function writeJson(path: string, value: unknown): Promise<void> {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, `${JSON.stringify(value)}\n`, "utf8");
}

async function createFixture(): Promise<{
  readonly appManifest: string;
  readonly configFile: string;
  readonly dependencyRoot: string;
  readonly root: string;
}> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3code-licenses-"));
  tempDirectories.push(root);
  const appManifest = NodePath.join(root, "package.json");
  const dependencyRoot = NodePath.join(root, "node_modules", "demo-dependency");
  const configFile = NodePath.join(root, "third-party-licenses.config.json");

  await writeJson(appManifest, {
    name: "fixture-app",
    dependencies: { "demo-dependency": "1.2.3" },
  });
  await writeJson(NodePath.join(dependencyRoot, "package.json"), {
    name: "demo-dependency",
    version: "1.2.3",
    license: "MIT",
    main: "index.js",
    repository: "example/demo-dependency",
  });
  await NodeFSP.writeFile(NodePath.join(dependencyRoot, "index.js"), "export {};\n", "utf8");
  await NodeFSP.writeFile(
    NodePath.join(dependencyRoot, "LICENSE"),
    "Demo MIT license text\n",
    "utf8",
  );
  await NodeFSP.writeFile(NodePath.join(root, "asset-notice.txt"), "Asset notice text\n", "utf8");
  await writeJson(configFile, {
    customNotices: [
      {
        name: "demo-asset",
        license: "CC-BY-4.0",
        noticeFile: "asset-notice.txt",
        bundles: ["assets", "web"],
      },
    ],
    packageOverrides: [],
  });
  return { appManifest, configFile, dependencyRoot, root };
}

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { force: true, recursive: true })),
  );
});

describe("third-party license generation", () => {
  // SCIENT-FORK:START — Uses the configured package tree from this suite.
  it("collects component-specific native speech licences", async () => {
    const fixture = await createFixture();
    const name = "@transcribe-cpp/fixture";
    const pkg = NodePath.join(fixture.root, "node_modules", name);
    await writeJson(fixture.appManifest, {
      name: "fixture-app",
      dependencies: { [name]: "1.0.0" },
    });
    await writeJson(NodePath.join(pkg, "package.json"), {
      name,
      version: "1.0.0",
      license: "MIT",
      main: "index.js",
    });
    await NodeFSP.writeFile(NodePath.join(pkg, "index.js"), "");
    await NodeFSP.mkdir(NodePath.join(pkg, "licenses"));
    const components = ["ggml", "miniz", "silero_vad", "future-component"];
    for (const component of components) {
      await NodeFSP.writeFile(
        NodePath.join(pkg, "licenses", `LICENSE.${component}`),
        `Terms for ${component}`,
      );
    }
    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });
    for (const component of components)
      expect(JSON.stringify(manifest)).toContain(`Terms for ${component}`);
  });
  // SCIENT-FORK:END
  it("collects production packages and custom asset notices", async () => {
    const fixture = await createFixture();
    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });

    expect(manifest).toEqual({
      schemaVersion: 1,
      entries: [
        {
          bundles: ["assets", "web"],
          kind: "custom",
          license: "CC-BY-4.0",
          name: "demo-asset",
          noticeText: "Asset notice text",
          sourceUrl: null,
          version: null,
        },
        {
          bundles: ["web"],
          kind: "package",
          license: "MIT",
          name: "demo-dependency",
          noticeText: "Demo MIT license text",
          sourceUrl: "https://github.com/example/demo-dependency",
          version: "1.2.3",
        },
      ],
    });
  });

  it("excludes Scient workspace packages from third-party notices", async () => {
    const fixture = await createFixture();
    const firstPartyRoot = NodePath.join(
      fixture.root,
      "node_modules",
      "@scientfactory",
      "internal-fixture",
    );
    await writeJson(fixture.appManifest, {
      name: "fixture-app",
      dependencies: {
        "@scientfactory/internal-fixture": "workspace:*",
        "demo-dependency": "1.2.3",
      },
    });
    await writeJson(NodePath.join(firstPartyRoot, "package.json"), {
      name: "@scientfactory/internal-fixture",
      version: "0.0.0",
      private: true,
    });

    const manifest = await generateThirdPartyLicenseManifest({
      configFile: fixture.configFile,
      packageManifests: [{ bundle: "web", path: fixture.appManifest }],
    });

    expect(manifest.entries.some((entry) => entry.name === "@scientfactory/internal-fixture")).toBe(
      false,
    );
    expect(manifest.entries.some((entry) => entry.name === "demo-dependency")).toBe(true);
  });
  it("fails when a production package has no distributable notice text", async () => {
    const fixture = await createFixture();
    await NodeFSP.rm(NodePath.join(fixture.dependencyRoot, "LICENSE"));

    await expect(
      generateThirdPartyLicenseManifest({
        configFile: fixture.configFile,
        packageManifests: [{ bundle: "web", path: fixture.appManifest }],
      }),
    ).rejects.toThrow("does not include a license or notice file");
  });
});
