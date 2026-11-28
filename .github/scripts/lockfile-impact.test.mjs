import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  lockfileAffectsImporters,
  rootPackageJsonAffects,
  workspaceClosureDirs,
} from "./lockfile-impact.mjs";

const BASE_LOCK = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    devDependencies:
      vite-plus:
        specifier: 1.8.0
        version: 1.8.0

  apps/server:
    dependencies:
      '@t3tools/shared':
        specifier: workspace:*
        version: link:../../packages/shared
      effect:
        specifier: 4.1.2
        version: 4.1.2

  apps/mobile:
    dependencies:
      expo:
        specifier: 53.0.0
        version: 53.0.0

  packages/shared:
    dependencies:
      zod:
        specifier: 3.24.0
        version: 3.24.0

packages:

  effect@4.1.2:
    resolution: {integrity: sha512-effect-a}

  expo@53.0.0:
    resolution: {integrity: sha512-expo-a}

  vite-plus@1.8.0:
    resolution: {integrity: sha512-vp-a}

  zod@3.24.0:
    resolution: {integrity: sha512-zod-a}

snapshots:

  effect@4.1.2: {}

  expo@53.0.0: {}

  vite-plus@1.8.0: {}

  zod@3.24.0: {}
`;

NodeTest.test("lockfileAffectsImporters ignores changes confined to unrelated importers", () => {
  const mobileAdded = BASE_LOCK.replace(
    "      expo:\n        specifier: 53.0.0\n        version: 53.0.0",
    "      expo:\n        specifier: 53.0.0\n        version: 53.0.0\n      react-native-svg:\n        specifier: 15.0.0\n        version: 15.0.0",
  )
    .replace(
      "  zod@3.24.0:\n    resolution: {integrity: sha512-zod-a}",
      "  react-native-svg@15.0.0:\n    resolution: {integrity: sha512-svg-a}\n\n  zod@3.24.0:\n    resolution: {integrity: sha512-zod-a}",
    )
    .replace("  zod@3.24.0: {}", "  react-native-svg@15.0.0: {}\n\n  zod@3.24.0: {}");

  NodeAssert.equal(
    lockfileAffectsImporters({
      baseContent: BASE_LOCK,
      headContent: mobileAdded,
      targetImporters: ["apps/server", "packages/shared"],
    }),
    false,
  );
  // Negative control: mobile itself is affected.
  NodeAssert.equal(
    lockfileAffectsImporters({
      baseContent: BASE_LOCK,
      headContent: mobileAdded,
      targetImporters: ["apps/mobile"],
    }),
    true,
  );
});

NodeTest.test(
  "lockfileAffectsImporters detects direct, transitive, package-integrity, and global changes",
  () => {
    const transitivePkgChange = BASE_LOCK.replace("sha512-zod-a", "sha512-zod-b");
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: BASE_LOCK,
        headContent: transitivePkgChange,
        targetImporters: ["apps/server", "packages/shared"],
      }),
      true,
    );

    const settingsChange = BASE_LOCK.replace("autoInstallPeers: true", "autoInstallPeers: false");
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: BASE_LOCK,
        headContent: settingsChange,
        targetImporters: ["apps/server"],
      }),
      true,
    );

    const rootOnlyChange = BASE_LOCK.replace(
      "      vite-plus:\n        specifier: 1.8.0\n        version: 1.8.0",
      "      '@generaltranslation/icu':\n        specifier: 0.1.2\n        version: 0.1.2\n      vite-plus:\n        specifier: 1.8.0\n        version: 1.8.0",
    )
      .replace(
        "packages:\n",
        "packages:\n\n  '@generaltranslation/icu@0.1.2':\n    resolution: {integrity: sha512-icu}\n",
      )
      .replace("snapshots:\n", "snapshots:\n\n  '@generaltranslation/icu@0.1.2': {}\n");
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: BASE_LOCK,
        headContent: rootOnlyChange,
        targetImporters: ["apps/server", "packages/shared"],
      }),
      false,
    );
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: BASE_LOCK,
        headContent: rootOnlyChange,
        targetImporters: ["."],
      }),
      true,
    );
  },
);

NodeTest.test(
  "lockfileAffectsImporters fails closed on missing, malformed, or newer lockfile versions",
  () => {
    for (const [baseContent, headContent] of [
      [null, BASE_LOCK],
      [BASE_LOCK, null],
      [BASE_LOCK, "not a lockfile"],
      [BASE_LOCK, BASE_LOCK.replace("9.0", "10.0")],
    ]) {
      NodeAssert.equal(
        lockfileAffectsImporters({
          baseContent,
          headContent,
          targetImporters: ["apps/server"],
        }),
        true,
      );
    }
  },
);

NodeTest.test("workspaceClosureDirs follows transitive workspace and build-only deps", () => {
  const packages = [
    { name: "t3", dir: "apps/server", deps: ["@t3tools/shared"] },
    { name: "@t3tools/web", dir: "apps/web", deps: ["@t3tools/contracts"] },
    { name: "@t3tools/shared", dir: "packages/shared", deps: [] },
    { name: "@t3tools/contracts", dir: "packages/contracts", deps: [] },
  ];
  NodeAssert.deepEqual(workspaceClosureDirs(["t3"], packages), ["apps/server", "packages/shared"]);
  NodeAssert.deepEqual(
    workspaceClosureDirs(["t3"], packages, { includeBuildOnly: { t3: ["@t3tools/web"] } }),
    ["apps/server", "apps/web", "packages/contracts", "packages/shared"],
  );
  NodeAssert.equal(workspaceClosureDirs(["missing"], packages), null);
});

NodeTest.test(
  "rootPackageJsonAffects ignores unrelated script additions and fails closed elsewhere",
  () => {
    const base = JSON.stringify({
      scripts: {
        test: "vp run -r test",
        "lint:mobile": "node scripts/mobile-native-static-check.ts",
      },
      devDependencies: { "vite-plus": "1.8.0" },
      engines: { node: "26.13.1" },
    });
    const unrelatedScript = JSON.stringify({
      scripts: {
        test: "vp run -r test",
        "lint:mobile": "node scripts/mobile-native-static-check.ts",
        "i18n:translate": "node scripts/i18n-translate.ts",
      },
      devDependencies: { "vite-plus": "1.8.0" },
      engines: { node: "26.13.1" },
    });
    const mobileScriptChanged = JSON.stringify({
      scripts: { test: "vp run -r test", "lint:mobile": "node scripts/other.ts" },
      devDependencies: { "vite-plus": "1.8.0" },
      engines: { node: "26.13.1" },
    });
    const devDepChanged = JSON.stringify({
      scripts: {
        test: "vp run -r test",
        "lint:mobile": "node scripts/mobile-native-static-check.ts",
      },
      devDependencies: { "vite-plus": "1.9.0" },
      engines: { node: "26.13.1" },
    });
    const relevant = (name) => name === "lint:mobile";
    NodeAssert.equal(
      rootPackageJsonAffects({
        baseContent: base,
        headContent: unrelatedScript,
        relevantScripts: relevant,
      }),
      false,
    );
    NodeAssert.equal(
      rootPackageJsonAffects({
        baseContent: base,
        headContent: mobileScriptChanged,
        relevantScripts: relevant,
      }),
      true,
    );
    NodeAssert.equal(
      rootPackageJsonAffects({
        baseContent: base,
        headContent: devDepChanged,
        relevantScripts: relevant,
      }),
      true,
    );
    NodeAssert.equal(
      rootPackageJsonAffects({ baseContent: base, headContent: "{bad", relevantScripts: relevant }),
      true,
    );
  },
);

NodeTest.test(
  "lockfileAffectsImporters handles pnpm v12 multi-doc, explicit keys, and aliased deps",
  () => {
    const longPeerKey =
      "expo-modules-core@58.1.0(" + "peer@1.0.0(".repeat(12) + "x@1.0.0" + ")".repeat(12) + ")";
    const makeV12 = ({
      preambleVer = "12.14.0",
      mobileDep = "1.0.0",
      viteReal = "8.3.8001",
    } = {}) =>
      `---
packageManagerDependencies:
  pnpm:
    specifier: ${preambleVer}
    version: ${preambleVer}
---
lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  apps/server:
    devDependencies:
      vite:
        specifier: npm:@voidzero-dev/vite-plus-core@${viteReal}
        version: '@voidzero-dev/vite-plus-core@${viteReal}(@types/node@24.0.0)'

  apps/mobile:
    dependencies:
      expo-modules-core:
        specifier: 58.1.0
        version: '${longPeerKey}'
      unrelated-mobile:
        specifier: ${mobileDep}
        version: ${mobileDep}

packages:

  '@voidzero-dev/vite-plus-core@${viteReal}':
    resolution: {integrity: sha512-vite}

  '@types/node@24.0.0':
    resolution: {integrity: sha512-node}

  expo-modules-core@58.1.0:
    resolution: {integrity: sha512-expo}

  expo-dep@1.0.0:
    resolution: {integrity: sha512-expodep}

  unrelated-mobile@${mobileDep}:
    resolution: {integrity: sha512-mob-${mobileDep}}

snapshots:

  '@voidzero-dev/vite-plus-core@${viteReal}(@types/node@24.0.0)':
    dependencies:
      '@types/node': 24.0.0

  '@types/node@24.0.0': {}

  ? ${longPeerKey}
  : dependencies:
      expo-dep: 1.0.0

  expo-dep@1.0.0: {}

  unrelated-mobile@${mobileDep}: {}
`;

    const base = makeV12();
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: base,
        headContent: makeV12({ mobileDep: "2.0.0" }),
        targetImporters: ["apps/server"],
      }),
      false,
    );
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: base,
        headContent: makeV12({ mobileDep: "2.0.0" }),
        targetImporters: ["apps/mobile"],
      }),
      true,
    );
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: base,
        headContent: makeV12({ viteReal: "8.3.9000" }),
        targetImporters: ["apps/server"],
      }),
      true,
    );
    NodeAssert.equal(
      lockfileAffectsImporters({
        baseContent: base,
        headContent: makeV12({ preambleVer: "12.15.0" }),
        targetImporters: ["apps/server"],
      }),
      true,
    );
  },
);
