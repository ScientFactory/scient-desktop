// oxlint-disable effecttsgo/node-builtin-import -- statically verifies CI gate coverage against checked-in workflows and scripts.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "@effect/vitest";
import * as YAML from "yaml";

const require = NodeModule.createRequire(import.meta.url);
const root = NodePath.resolve(import.meta.dirname, "..");

const {
  needsLinuxPackaging,
  needsRemoteServerPackaging,
  needsWindowsPackaging,
  windowsPackagingTier,
} = require("../.github/scripts/windows-packaging-ci-gate.mjs") as {
  windowsPackagingTier: (paths: ReadonlyArray<string>) => "pr" | "full";
  needsWindowsPackaging: (paths: ReadonlyArray<string>) => boolean;
  needsRemoteServerPackaging: (
    paths: ReadonlyArray<string>,
    context?: { base: string; head: string; cwd: string },
  ) => boolean;
  needsLinuxPackaging: (paths: ReadonlyArray<string>) => boolean;
};
const { needsWindowsOverleaf } = require("../.github/scripts/overleaf-windows-ci-gate.mjs") as {
  needsWindowsOverleaf: (paths: ReadonlyArray<string>) => boolean;
};
const { needsMacOverleaf } = require("../.github/scripts/overleaf-macos-ci-gate.mjs") as {
  needsMacOverleaf: (paths: ReadonlyArray<string>) => boolean;
};
const { needsDocumentLab } = require("../.github/scripts/document-lab-ci-gate.mjs") as {
  needsDocumentLab: (paths: ReadonlyArray<string>) => boolean;
};
const { computeQualificationSuites } = require("../.github/scripts/compute-ci-gate.mjs") as {
  computeQualificationSuites: (paths: ReadonlyArray<string>) => {
    realKernel: boolean;
    managedPython: boolean;
    pythonProduct: boolean;
    platforms: string;
  };
};
const { FILES: OVERLEAF_FILES } = require("../.github/scripts/overleaf-platform-tests.cjs") as {
  FILES: { win32: string[]; darwin: string[] };
};

function readRepoFile(relPath: string): string {
  return NodeFS.readFileSync(NodePath.join(root, relPath), "utf8");
}

function collectTransitiveLocalImports(entryPaths: ReadonlyArray<string>): string[] {
  const visited = new Set<string>();
  const queue = [...entryPaths];
  const importPatterns = [
    /(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g,
    /(?:require|createRequire\([^)]*\))\s*\(\s*["'](\.[^"']+)["']/g,
    /new\s+URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
  ];
  while (queue.length > 0) {
    const rel = queue.shift()!;
    if (visited.has(rel)) continue;
    const abs = NodePath.join(root, rel);
    if (!NodeFS.existsSync(abs) || !NodeFS.statSync(abs).isFile()) continue;
    visited.add(rel);
    const source = NodeFS.readFileSync(abs, "utf8");
    for (const pattern of importPatterns) {
      for (const match of source.matchAll(pattern)) {
        const target = NodePath.posix.normalize(
          NodePath.posix.join(NodePath.posix.dirname(rel), match[1]!),
        );
        const resolved = [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`].find(
          (path) => NodeFS.statSync(NodePath.join(root, path), { throwIfNoEntry: false })?.isFile(),
        );
        if (resolved && !visited.has(resolved)) queue.push(resolved);
      }
    }
  }
  return [...visited].sort();
}

function extractDesktopBuilderHooks(): { shared: string[]; win: string[]; linux: string[] } {
  const source = readRepoFile("scripts/build-desktop-artifact.ts");
  const shared = new Set<string>();
  const win = new Set<string>();
  const linux = new Set<string>();
  for (const match of source.matchAll(
    /(?:afterPack|afterSign|beforePack|afterAllArtifactBuild|sign)\s*[:=][\s\S]{0,160}?(?:["'](scripts\/[^"']+)["']|new URL\(\s*["'](\.[^"']+)["'])/g,
  )) {
    const raw = match[1]
      ? match[1]
      : NodePath.posix.normalize(NodePath.posix.join("scripts", match[2]!));
    if (!NodeFS.existsSync(NodePath.join(root, raw))) continue;
    if (raw.includes("macos")) continue;
    if (raw.includes("linux")) linux.add(raw);
    else if (raw.includes("windows") || raw.includes("publication-after-sign")) win.add(raw);
    else shared.add(raw);
  }
  return {
    shared: [...shared].sort(),
    win: [...win].sort(),
    linux: [...linux].sort(),
  };
}

function extractWorkflowScriptPaths(workflowPath: string): string[] {
  const text = readRepoFile(workflowPath);
  const refs = new Set<string>();
  for (const match of text.matchAll(/(?:\.github\/)?scripts\/[\w./-]+\.(?:[cm]?[jt]s|sh)/g)) {
    const candidate = match[0]!;
    if (NodeFS.existsSync(NodePath.join(root, candidate))) refs.add(candidate);
  }
  if (text.includes("dist:desktop:artifact")) refs.add("scripts/build-desktop-artifact.ts");
  if (text.includes("--filter t3 build")) {
    refs.add("apps/server/vite.config.ts");
    refs.add("apps/server/scripts/cli.ts");
    refs.add("scripts/stage-file-exchange.ts");
  }
  return [...refs].sort();
}

function extractWorkflowLocalActions(workflowPath: string): string[] {
  const text = readRepoFile(workflowPath);
  const actions = new Set<string>();
  for (const match of text.matchAll(/uses:\s*\.\/(\.github\/actions\/[\w-]+)/g)) {
    const actionFile = `${match[1]!}/action.yml`;
    if (NodeFS.existsSync(NodePath.join(root, actionFile))) actions.add(actionFile);
  }
  return [...actions].sort();
}

describe("CI gate static soundness", () => {
  it("covers every script, transitive local import, task expansion, and local action invoked by packaging workflows", () => {
    const cases = [
      [".github/workflows/windows-packaging.yml", needsWindowsPackaging],
      [".github/workflows/remote-server-packaging.yml", needsRemoteServerPackaging],
      [".github/workflows/linux-packaging.yml", needsLinuxPackaging],
    ] as const;

    for (const [workflowPath, gate] of cases) {
      expect(gate([workflowPath]), workflowPath).toBe(true);
      const entryScripts = extractWorkflowScriptPaths(workflowPath);
      expect(entryScripts.length, workflowPath).toBeGreaterThan(0);
      const transitive = collectTransitiveLocalImports(entryScripts);
      for (const file of transitive) {
        expect(gate([file]), `${workflowPath} -> ${file}`).toBe(true);
        if (gate === needsWindowsPackaging) expect(windowsPackagingTier([file]), file).toBe("full");
      }
      for (const actionFile of extractWorkflowLocalActions(workflowPath)) {
        expect(gate([actionFile]), `${workflowPath} -> ${actionFile}`).toBe(true);
      }
    }

    // Concrete soundness counterexamples for remote server and Linux AppImage packaging.
    for (const file of [
      "scripts/stage-file-exchange.ts",
      "scripts/lib/cli-bundle-aliases.ts",
      "scripts/apply-web-brand-assets.ts",
    ]) {
      expect(needsRemoteServerPackaging([file]), file).toBe(true);
    }
    for (const file of [
      "apps/server/src/overleaf-packaging-probe.ts",
      "apps/server/src/scient/overleaf/OverleafSync.ts",
      "apps/server/src/config.ts",
      ".github/actions/setup-apt-mirrors/action.yml",
    ]) {
      expect(needsLinuxPackaging([file]), file).toBe(true);
    }

    // Workspace exports used by the desktop builder and its staging scripts.
    const workspaceInputs = new Set<string>();
    for (const file of collectTransitiveLocalImports(["scripts/build-desktop-artifact.ts"])) {
      for (const match of readRepoFile(file).matchAll(
        /from\s*["']((?:@t3tools|@scientfactory)\/[^"']+)["']/g,
      )) {
        const resolved = NodeURL.fileURLToPath(import.meta.resolve(match[1]!));
        workspaceInputs.add(NodePath.relative(root, resolved).split(NodePath.sep).join("/"));
      }
    }
    expect(workspaceInputs).toContain("packages/shared/src/scientDesktopIdentity.ts");
    for (const file of collectTransitiveLocalImports([...workspaceInputs])) {
      expect(windowsPackagingTier([file]), file).toBe("full");
    }

    // Electron Builder afterPack / afterSign / sign hooks and their transitive imports.
    const hooks = extractDesktopBuilderHooks();
    expect(hooks.shared).toContain("scripts/prepare-server-compile-cache.cjs");
    expect(hooks.linux).toContain("scripts/linux-after-pack.ts");
    expect(hooks.win).toContain("scripts/publication-after-sign.ts");
    for (const file of collectTransitiveLocalImports([...hooks.shared, ...hooks.win])) {
      expect(needsWindowsPackaging([file]), `windows hook -> ${file}`).toBe(true);
      expect(windowsPackagingTier([file]), file).toBe("full");
    }
    for (const file of collectTransitiveLocalImports([...hooks.shared, ...hooks.linux])) {
      expect(needsLinuxPackaging([file]), `linux hook -> ${file}`).toBe(true);
    }
  });

  it("qualifies every workspace in the tarball build and the inputs copied or loaded outside those workspaces", () => {
    const ref = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    const check = (file: string) =>
      needsRemoteServerPackaging([file], { base: ref, head: ref, cwd: root });
    const { readWorkspace } = require("../.github/scripts/ci-changes.cjs") as {
      readWorkspace: () => Array<{ name: string; dir: string; deps: string[] }>;
    };
    const packages = new Map(readWorkspace().map((pkg) => [pkg.name, pkg]));
    const packageSources = NodeChildProcess.execFileSync(
      "git",
      ["ls-files", "packages/*/src/*.ts"],
      { cwd: root, encoding: "utf8" },
    )
      .split("\n")
      .filter(
        (path) => !/(?:\.(?:test|spec|testkit)\.|\/(?:tests?|fixtures|testkit)\/)/.test(path),
      );
    const members = new Set(["t3", "@t3tools/web", "@t3tools/scripts"]);
    for (const name of members) {
      const pkg = packages.get(name)!;
      const source = packageSources.find((path) => path.startsWith(`${pkg.dir}/src/`));
      if (pkg.dir.startsWith("packages/")) expect(source, name).toBeDefined();
      expect(check(source ?? `${pkg.dir}/package.json`), name).toBe(true);
      for (const dep of pkg.deps) members.add(dep);
    }
    expect(members.has("@t3tools/client-runtime")).toBe(true);
    expect(members.has("@scientfactory/pdf-validation")).toBe(true);
    for (const file of collectTransitiveLocalImports([
      "apps/web/vite.config.ts",
      "apps/server/vite.config.ts",
      "apps/server/scripts/cli.ts",
      "scripts/package-scient-server.ts",
      "scripts/qualify-scient-server.mjs",
    ])) {
      // With equal revisions there is no root manifest change to classify.
      if (file !== "package.json") expect(check(file), file).toBe(true);
    }
    type Notice = {
      bundles?: string[];
      includeInBundles?: string[];
      noticeFile?: string;
      noticeFiles?: string[];
    };
    const licenses = JSON.parse(readRepoFile("third-party-licenses.config.json")) as {
      packageOverrides: Notice[];
      customNotices: Notice[];
    };
    const notices = [
      ...licenses.packageOverrides,
      ...licenses.customNotices.filter(
        (notice) =>
          (notice.includeInBundles ?? notice.bundles)?.some((bundle) =>
            ["web", "server", "desktop"].includes(bundle),
          ) ?? true,
      ),
    ];
    for (const notice of notices) {
      for (const path of notice.noticeFiles ?? (notice.noticeFile ? [notice.noticeFile] : []))
        expect(check(path), path).toBe(true);
    }
    for (const file of [
      "apps/server/src/scient/compute/bridge/scient_compute_bridge.py",
      "apps/server/src/scient/compute/managed-python/uv.lock",
      "apps/web/public/manifest.webmanifest",
      "apps/web/src/assets/compute/r.svg",
      "assets/prod/t3-black-web-apple-touch-180.png",
      "third-party-licenses/spdx/v3.28.0/MIT.json",
      "third-party-licenses/spdx/v3.28.0/GPL-3.0-only.json",
      "third-party-licenses/spdx/v3.28.0/LGPL-3.0-only.json",
    ])
      expect(check(file), file).toBe(true);
    for (const file of [
      "apps/mobile/src/App.tsx",
      "apps/web/test/browserSetup.ts",
      "infra/relay/src/account/AppleSignInRevocation.ts",
      "scripts/lib/scient-synctex-build.ts",
    ])
      expect(check(file), file).toBe(false);
  });

  it.each(["vite.config.ts", "vite.package.config.ts"])(
    "selects packaging and native suites for shared Vite settings in %s",
    (file) => {
      expect(needsWindowsPackaging([file])).toBe(true);
      expect(windowsPackagingTier([file])).toBe("full");
      expect(needsRemoteServerPackaging([file])).toBe(true);
      expect(needsLinuxPackaging([file])).toBe(true);
      expect(needsWindowsOverleaf([file])).toBe(true);
      expect(needsMacOverleaf([file])).toBe(true);
      expect(needsDocumentLab([file])).toBe(true);
      expect(computeQualificationSuites([file])).toEqual({
        realKernel: true,
        managedPython: true,
        pythonProduct: false,
        platforms: "linux",
      });
    },
  );

  it("triggers every install-dependent CI gate on .pnpmfile.cjs", () => {
    expect(needsWindowsPackaging([".pnpmfile.cjs"])).toBe(true);
    expect(needsRemoteServerPackaging([".pnpmfile.cjs"])).toBe(true);
    expect(needsLinuxPackaging([".pnpmfile.cjs"])).toBe(true);
    expect(needsWindowsOverleaf([".pnpmfile.cjs"])).toBe(true);
    expect(needsMacOverleaf([".pnpmfile.cjs"])).toBe(true);
    expect(needsDocumentLab([".pnpmfile.cjs"])).toBe(true);
    expect(computeQualificationSuites([".pnpmfile.cjs"])).toEqual({
      realKernel: true,
      managedPython: true,
      pythonProduct: false,
      platforms: "no-intel",
    });
  });

  it("covers every test, smoke script, and known cross-package dependency of overleaf_windows and overleaf_macos", () => {
    const ci = YAML.parse(readRepoFile(".github/workflows/ci.yml")) as {
      jobs: Record<string, { steps?: Array<{ run?: string; "working-directory"?: string }> }>;
    };

    for (const file of OVERLEAF_FILES.win32) {
      expect(needsWindowsOverleaf([`apps/server/${file}`]), file).toBe(true);
    }
    for (const file of OVERLEAF_FILES.darwin) {
      expect(needsMacOverleaf([`apps/server/${file}`]), file).toBe(true);
    }

    const extractJobTestRefs = (jobId: string): string[] => {
      const refs = new Set<string>();
      for (const step of ci.jobs[jobId]!.steps ?? []) {
        const run = step.run ?? "";
        const wd = step["working-directory"];
        for (const match of run.matchAll(/(?:src|scripts)\/[\w./-]+/g)) {
          const raw = match[0]!;
          const rel = wd ? `${wd}/${raw}` : raw;
          const abs = NodePath.join(root, rel);
          if (NodeFS.existsSync(abs)) {
            if (NodeFS.statSync(abs).isDirectory()) refs.add(`${rel}/probe.ts`);
            else refs.add(rel);
          }
        }
      }
      return [...refs].sort();
    };

    const winRefs = extractJobTestRefs("overleaf_windows");
    expect(winRefs.length).toBeGreaterThanOrEqual(5);
    for (const ref of winRefs) {
      expect(needsWindowsOverleaf([ref]), `overleaf_windows -> ${ref}`).toBe(true);
    }

    const macRefs = extractJobTestRefs("overleaf_macos");
    expect(macRefs.length).toBeGreaterThanOrEqual(2);
    for (const ref of macRefs) {
      expect(needsMacOverleaf([ref]), `overleaf_macos -> ${ref}`).toBe(true);
    }

    // Transitive server Vite config imports and known cross-package dependencies.
    const serverViteImports = collectTransitiveLocalImports(["apps/server/vite.config.ts"]).filter(
      (file) => file.startsWith("scripts/"),
    );
    for (const file of [
      ...serverViteImports,
      "apps/server/src/scient/projectScope/WorkspaceBindingResolver.ts",
    ]) {
      expect(needsWindowsOverleaf([file]), `win -> ${file}`).toBe(true);
      expect(needsMacOverleaf([file]), `mac -> ${file}`).toBe(true);
    }
    for (const file of [
      "packages/scient-citations/src/managedBibliography.ts",
      "apps/desktop/src/preview/Manager.ts",
    ]) {
      expect(needsWindowsOverleaf([file]), `win -> ${file}`).toBe(true);
    }
  });

  it("covers Document Lab workflow scripts, native helpers, local actions, and path triggers without McpHttpServer", () => {
    const docLabPath = ".github/workflows/scient-document-lab-qualification.yml";
    const parsed = YAML.parse(readRepoFile(docLabPath)) as {
      on: { pull_request: { paths: string[] } };
      jobs: {
        detect: { outputs: { changed: string } };
        real_office: { needs: string[]; if: string };
      };
    };
    expect(parsed.on.pull_request.paths).not.toContain("apps/server/src/mcp/McpHttpServer.ts");
    expect(parsed.on.pull_request.paths).toContain(".pnpmfile.cjs");
    expect(parsed.on.pull_request.paths).toContain("vite.package.config.ts");
    expect(parsed.on.pull_request.paths).toContain("packages/shared/**");
    expect(parsed.on.pull_request.paths).toContain("packages/contracts/**");
    expect(parsed.jobs.real_office.needs).toContain("detect");
    expect(parsed.jobs.real_office.if).toContain("needs.detect.outputs.changed != 'false'");
    expect(parsed.jobs.detect.outputs.changed).toContain("github.event_name != 'pull_request'");

    expect(parsed.on.pull_request.paths).toContain("scripts/dev-identity-transfer.mjs");
    const provisioningImports = collectTransitiveLocalImports(["scripts/document-lab-office.mjs"]);
    const localActions = extractWorkflowLocalActions(docLabPath);

    for (const file of [
      docLabPath,
      ".pnpmfile.cjs",
      ...provisioningImports,
      ...localActions,
      "native/file-exchange/publication-windows.c",
      "apps/server/vite.config.ts",
      "apps/server/src/testUtils/gitConfig.setup.ts",
      "apps/server/src/scient/documents/docxJob/DocxTrackedReplacement.integration.test.ts",
      "apps/server/src/mcp/toolkits/documents/docxTrackedReplaceHandler.test.ts",
      "apps/server/package.json",
      "packages/shared/package.json",
      "packages/contracts/package.json",
      "packages/scient-document/package.json",
      "scripts/package.json",
    ]) {
      expect(needsDocumentLab([file]), file).toBe(true);
    }
    expect(needsDocumentLab(["apps/server/src/mcp/McpHttpServer.ts"])).toBe(false);
  });
});
