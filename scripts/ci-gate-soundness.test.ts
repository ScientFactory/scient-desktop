// @effect-diagnostics nodeBuiltinImport:off -- statically verifies CI gate coverage against checked-in workflows and scripts.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as YAML from "yaml";

const require = NodeModule.createRequire(import.meta.url);
const root = NodePath.resolve(import.meta.dirname, "..");

const { needsLinuxPackaging, needsRemoteServerPackaging, needsWindowsPackaging } =
  require("../.github/scripts/windows-packaging-ci-gate.mjs") as {
    needsWindowsPackaging: (paths: ReadonlyArray<string>) => boolean;
    needsRemoteServerPackaging: (paths: ReadonlyArray<string>) => boolean;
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
const { FILES: OVERLEAF_FILES } = require("../.github/scripts/overleaf-platform-tests.cjs") as {
  FILES: { win32: string[]; darwin: string[] };
};

function readRepoFile(relPath: string): string {
  return NodeFS.readFileSync(NodePath.join(root, relPath), "utf8");
}

function collectTransitiveLocalImports(entryPaths: ReadonlyArray<string>): string[] {
  const visited = new Set<string>();
  const queue = [...entryPaths];
  while (queue.length > 0) {
    const rel = queue.shift()!;
    if (visited.has(rel)) continue;
    const abs = NodePath.join(root, rel);
    if (!NodeFS.existsSync(abs) || !NodeFS.statSync(abs).isFile()) continue;
    visited.add(rel);
    const source = NodeFS.readFileSync(abs, "utf8");
    for (const match of source.matchAll(/(?:from|import|require\()\s*["'](\.[^"']+)["']/g)) {
      const target = NodePath.posix.normalize(
        NodePath.posix.join(NodePath.posix.dirname(rel), match[1]!),
      );
      if (!visited.has(target)) queue.push(target);
    }
  }
  return [...visited].sort();
}

function extractWorkflowScriptPaths(workflowPath: string): string[] {
  const text = readRepoFile(workflowPath);
  const refs = new Set<string>();
  for (const match of text.matchAll(/(?:\.github\/)?scripts\/[\w./-]+\.(?:[cm]?[jt]s|sh)/g)) {
    const candidate = match[0]!;
    if (NodeFS.existsSync(NodePath.join(root, candidate))) refs.add(candidate);
  }
  if (text.includes("dist:desktop:artifact")) refs.add("scripts/build-desktop-artifact.ts");
  return [...refs].sort();
}

describe("CI gate static soundness", () => {
  it("covers every script and transitive local import invoked by packaging workflows", () => {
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
      }
    }
  });

  it("covers every test and smoke script executed by overleaf_windows and overleaf_macos in ci.yml", () => {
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
  });

  it("covers Document Lab workflow scripts, tests, and path triggers without false-triggering on McpHttpServer", () => {
    const docLabPath = ".github/workflows/scient-document-lab-qualification.yml";
    const parsed = YAML.parse(readRepoFile(docLabPath)) as {
      on: { pull_request: { paths: string[] } };
      jobs: {
        detect: { outputs: { changed: string } };
        real_office: { needs: string[]; if: string };
      };
    };
    expect(parsed.on.pull_request.paths).not.toContain("apps/server/src/mcp/McpHttpServer.ts");
    expect(parsed.jobs.real_office.needs).toContain("detect");
    expect(parsed.jobs.real_office.if).toContain("needs.detect.outputs.changed != 'false'");
    expect(parsed.jobs.detect.outputs.changed).toContain("github.event_name != 'pull_request'");

    for (const file of [
      docLabPath,
      "scripts/document-lab-office.mjs",
      "apps/server/src/scient/documents/docxJob/DocxTrackedReplacement.integration.test.ts",
      "apps/server/src/mcp/toolkits/documents/docxTrackedReplaceHandler.test.ts",
      "apps/server/package.json",
      "scripts/package.json",
    ]) {
      expect(needsDocumentLab([file]), file).toBe(true);
    }
    expect(needsDocumentLab(["apps/server/src/mcp/McpHttpServer.ts"])).toBe(false);
  });
});
