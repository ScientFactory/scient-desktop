// oxlint-disable effecttsgo/node-builtin-import -- Release tooling tests use isolated temporary filesystem fixtures.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { assert, describe, expect, it } from "@effect/vitest";

import { createScientReleaseHandoff } from "./create-scient-release-handoff.ts";
import { resolveNpmCompatibleOverrides } from "./package-scient-server.ts";
import {
  renderScientReleaseNotesMarkdown,
  resolveReleaseNoteSource,
  runScientReleasePreflight,
} from "./scient-release-preflight.ts";

const repoRoot = NodePath.join(import.meta.dirname, "..");

describe("Scient release machinery", () => {
  it("prepares stable candidates without direct publication authority", () => {
    const workflow = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../.github/workflows/scheduled-stable-candidate.yml"),
      "utf8",
    );

    // It only dispatches the release workflows; publication stays with them.
    assert.include(workflow, "contents: read");
    assert.notInclude(workflow, "contents: write");
    assert.notInclude(workflow, "environment: production");
    assert.notInclude(workflow, "gh release create");
  });

  it("keeps rehearsals on rehearsal branches and out of publication", () => {
    const workflow = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../.github/workflows/release.yml"),
      "utf8",
    );
    const preflight = workflow.split(/^  preflight:\n/mu)[1]?.split(/^  \w+:\n/mu)[0] ?? "";
    const publish = workflow.split(/^  publish:\n/mu)[1] ?? "";

    assert.include(preflight, '[[ "$GITHUB_REF_NAME" == release-rehearsal/* ]]');
    assert.include(publish, "needs.preflight.outputs.rehearsal != 'true'");
    // Only publication may hold a write token; a rehearsal stops at the assembled candidate.
    assert.notInclude(workflow.split(/^  publish:\n/mu)[0] ?? "", "contents: write");
  });

  it("pins every release-owned action to an immutable commit", () => {
    for (const workflowName of [
      "promote-release.yml",
      "release.yml",
      "desktop-update-qualification.yml",
      "scheduled-stable-candidate.yml",
      "scient-compute-python-kernel.yml",
      "scient-compute-recipes.yml",
    ]) {
      const workflow = NodeFS.readFileSync(
        NodePath.join(import.meta.dirname, "../.github/workflows", workflowName),
        "utf8",
      );
      const uses = [...workflow.matchAll(/^\s+(?:-\s+)?uses:\s*([^\s#]+)/gmu)].map(
        (match) => match[1],
      );
      assert(uses.length > 0, `${workflowName} must declare at least one action`);
      for (const action of uses) {
        // A repository-local reusable workflow is immutable with its caller's checkout.
        // Its external actions are inspected when this loop reads that workflow directly.
        if (
          action === "./.github/workflows/scient-compute-python-kernel.yml" ||
          action === "./.github/workflows/desktop-update-qualification.yml"
        )
          continue;
        // This repository-local action is pinned by the release checkout itself.
        // Keep the exception exact and prevent nested mutable action references.
        if (action === "./.github/actions/setup-apt-mirrors") {
          const localAction = NodeFS.readFileSync(
            NodePath.join(import.meta.dirname, "../.github/actions/setup-apt-mirrors/action.yml"),
            "utf8",
          );
          assert.notMatch(localAction, /^\s*(?:-\s+)?uses:/mu);
          continue;
        }
        assert.match(
          action ?? "",
          /@[0-9a-f]{40}$/u,
          `${workflowName} has a mutable action: ${action}`,
        );
      }
    }
  });

  // regression: 20117b09c1 fix(release): use Bash for version alignment on all platforms (#44)
  it("pins Bash for every package-version alignment step", () => {
    const workflow = NodeFS.readFileSync(
      NodePath.join(import.meta.dirname, "../.github/workflows/release.yml"),
      "utf8",
    );

    // Split into step blocks so the assertion covers every step that stamps
    // package versions, not just one named step. On the Windows matrix leg the
    // default shell is PowerShell, where "$RELEASE_VERSION" expands empty and
    // silently stamps blank versions; each such step must declare shell: bash.
    const stampingSteps = workflow
      .split(/^ {6}- name: /mu)
      .slice(1)
      .filter((step) => step.includes("update-release-package-versions.ts"));

    assert.equal(stampingSteps.length, 2);
    for (const step of stampingSteps) {
      assert.match(step, /^[^\n]*\n\s+shell: bash\n/u);
    }
  });

  // regression: 5fb6009df0 fix(desktop): ship native helpers under Scient names
  // The native helpers ship as scient-* (see UPSTREAM.md). Upstream files spell the
  // names in place, so these assertions keep every lookup, build, release and
  // packaging site on the same names.
  it("names the native helpers for Scient at every lookup, build and packaging site", () => {
    const monitorName = '"scient-resource-monitor.exe" : "scient-resource-monitor"';
    const cargoBin = (name: string) => `[[bin]]\nname = "${name}"\npath = "src/main.rs"\n`;
    const packagedRuntime = [
      '"resource-monitor/scient-resource-monitor"',
      '"kde-capture/scient-kde-snap-shot"',
      '"hyprland-capture/scient-hyprland-snap-shot"',
    ];
    const sites: Record<string, ReadonlyArray<string>> = {
      "apps/server/src/resourceTelemetry/ResourceMonitorBinary.ts": [monitorName],
      "apps/desktop/src/backend/DesktopBackendConfiguration.ts": [monitorName],
      "apps/desktop/src/preview/BrowserImport/LinuxBrowserSecret.ts": [
        'join("browser-secret", "scient-browser-secret")',
        'processArch,\n            "scient-browser-secret",',
      ],
      "apps/desktop/scripts/build-browser-secret.mjs": ['values.arch, "scient-browser-secret"'],
      "apps/desktop/src/snapShot/KdeSnapShot.ts": [
        'KDE_CAPTURE_EXECUTABLE = "scient-kde-snap-shot";',
      ],
      "apps/desktop/src/snapShot/HyprlandSnapShot.ts": [
        'HYPRLAND_CAPTURE_EXECUTABLE = "scient-hyprland-snap-shot";',
      ],
      "scripts/build-desktop-artifact.ts": [
        monitorName,
        "`release/scient-${input.backend}-snap-shot`",
        "path.join(destination, `scient-${input.backend}-snap-shot`)",
        '"browser-secret", "scient-browser-secret"',
        '["kde-capture/scient-kde-snap-shot", "hyprland-capture/scient-hyprland-snap-shot"]',
        'missingFiles: ["resource-monitor/scient-resource-monitor.exe"]',
      ],
      "native/resource-monitor/Cargo.toml": [cargoBin("scient-resource-monitor")],
      "native/kde-snap-shot/Cargo.toml": [cargoBin("scient-kde-snap-shot")],
      "native/hyprland-snap-shot/Cargo.toml": [cargoBin("scient-hyprland-snap-shot")],
      ".github/workflows/release.yml": [
        "/release/scient-resource-monitor${{",
        "/release/scient-kde-snap-shot\n",
        "/release/scient-hyprland-snap-shot\n",
        "binary=scient-resource-monitor.exe",
        'cp "$dir"/scient-resource-monitor* ',
      ],
      ".github/scripts/linux-packaging-probe.test.mjs": packagedRuntime,
      "scripts/qualify-linux-packaged-runtime.mjs": packagedRuntime,
    };

    for (const [file, expected] of Object.entries(sites)) {
      const text = NodeFS.readFileSync(NodePath.join(repoRoot, file), "utf8");
      for (const snippet of expected) assert.include(text, snippet, file);
    }
  });

  it("requires release/stable to be the exact selected main commit", async () => {
    await expect(
      runScientReleasePreflight({
        version: "0.6.0",
        sourceSha: "a".repeat(40),
        releaseSha: "b".repeat(40),
        root: process.cwd(),
        allowNoteFree: true,
      }),
    ).rejects.toThrow("must point at the exact selected main commit");
    await expect(
      runScientReleasePreflight({
        version: "00.6.0",
        sourceSha: "a".repeat(40),
        releaseSha: "a".repeat(40),
        root: process.cwd(),
        allowNoteFree: true,
      }),
    ).rejects.toThrow(Error);
  });

  it("rejects a Beta older than the published Beta before any source or packaging work", async () => {
    await expect(
      runScientReleasePreflight({
        version: "0.6.23-beta.20261010.1",
        channel: "beta",
        latestStableVersion: "0.6.22",
        latestBetaVersion: "0.6.24-beta.20261010.1",
        sourceSha: "a".repeat(40),
        releaseSha: "a".repeat(40),
        root: process.cwd(),
        allowNoteFree: true,
      }),
    ).rejects.toThrow("must be newer than published Beta");
  });

  it("uses the validated owned What's New catalog for the exact release", () => {
    assert.equal(
      resolveReleaseNoteSource({
        catalog: [{ version: "0.6.0" }],
        issues: [],
        version: "0.6.0",
        allowNoteFree: false,
      }),
      "catalog",
    );
    assert.throws(
      () =>
        resolveReleaseNoteSource({
          catalog: [{ version: "0.6.0" }],
          issues: ["release[0].headline must not be empty."],
          version: "0.6.0",
          allowNoteFree: true,
        }),
      "catalog is invalid",
    );
  });

  it("uses the complete extended catalog note in release preflight and keeps its paragraphs in one bullet", async () => {
    const releaseNotesRoot = NodePath.join(
      import.meta.dirname,
      "../apps/web/src/scient/releaseNotes",
    );
    const [
      { SCIENT_RELEASE_NOTES: importedCatalog },
      { validateScientReleaseNotesCatalog: importedValidator },
    ] = await Promise.all([
      import(NodeURL.pathToFileURL(NodePath.join(releaseNotesRoot, "catalog.ts")).href),
      import(NodeURL.pathToFileURL(NodePath.join(releaseNotesRoot, "model.ts")).href),
    ]);
    const SCIENT_RELEASE_NOTES = importedCatalog as readonly Parameters<
      typeof renderScientReleaseNotesMarkdown
    >[0][];
    const validateScientReleaseNotesCatalog = importedValidator as (
      catalog: typeof SCIENT_RELEASE_NOTES,
    ) => readonly string[];
    const result = resolveReleaseNoteSource({
      catalog: SCIENT_RELEASE_NOTES,
      issues: validateScientReleaseNotesCatalog(SCIENT_RELEASE_NOTES),
      version: "0.6.23",
      allowNoteFree: false,
    });
    expect(result).toBe("catalog");
    const note = SCIENT_RELEASE_NOTES.find((entry) => entry.version === "0.6.23");
    if (!note || note.format !== "paragraphs")
      throw new Error("Expected the expanded paragraph note.");
    const markdown = renderScientReleaseNotesMarkdown(note);
    for (const highlight of note.highlights) {
      expect(markdown).toContain(`**${highlight.title}**`);
      expect(markdown).toContain(highlight.description.replace(/\n/gu, "\n  "));
    }
    expect(markdown).toContain(note.alsoIncluded);
  });

  it("omits pnpm-only override selectors from the npm tarball", () => {
    assert.deepStrictEqual(
      resolveNpmCompatibleOverrides(
        {
          effect: "catalog:",
          "@clerk/clerk-js>@base-org/account": "-",
        },
        { effect: "3.19.15" },
      ),
      { effect: "3.19.15" },
    );
    assert.deepStrictEqual(
      resolveNpmCompatibleOverrides(
        { yaml: "catalog:", effect: "catalog:" },
        { yaml: "2.9.0", effect: "3.19.15" },
        new Set(["yaml"]),
      ),
      { effect: "3.19.15" },
    );
  });

  it("writes deterministic checksums and an exact-source handoff", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-release-handoff-"));
    try {
      NodeFS.writeFileSync(NodePath.join(root, "Scient-0.6.0-x64.AppImage"), "linux");
      const output = NodePath.join(root, "scient-release-handoff.json");
      createScientReleaseHandoff([
        "--assets-dir",
        root,
        "--version",
        "0.6.0",
        "--repository",
        "ScientFactory/scient-desktop",
        "--source-sha",
        "a".repeat(40),
        "--source-tree",
        "b".repeat(40),
        "--output",
        output,
      ]);

      const handoff = JSON.parse(NodeFS.readFileSync(output, "utf8")) as {
        readonly source: {
          readonly repository: string;
          readonly commit: string;
          readonly tree: string;
        };
        readonly assets: ReadonlyArray<{
          readonly name: string;
          readonly size: number;
          readonly sha256: string;
        }>;
      };
      const expectedHash = NodeCrypto.createHash("sha256").update("linux").digest("hex");
      assert.deepStrictEqual(handoff.source, {
        repository: "ScientFactory/scient-desktop",
        commit: "a".repeat(40),
        tree: "b".repeat(40),
      });
      assert.deepStrictEqual(handoff.assets, [
        { name: "Scient-0.6.0-x64.AppImage", size: 5, sha256: expectedHash },
      ]);
      assert.equal(
        NodeFS.readFileSync(NodePath.join(root, "SHA256SUMS.txt"), "utf8"),
        `${expectedHash}  Scient-0.6.0-x64.AppImage\n`,
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("attests Beta source in the canonical repository separately from distribution tags", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-beta-handoff-"));
    try {
      NodeFS.writeFileSync(NodePath.join(root, "fixture.zip"), "beta fixture");
      const output = NodePath.join(root, "scient-release-handoff.json");
      createScientReleaseHandoff([
        "--assets-dir",
        root,
        "--version",
        "0.6.23-beta.20261010.1",
        "--channel",
        "beta",
        "--repository",
        "ScientFactory/scient-desktop",
        "--source-sha",
        "a".repeat(40),
        "--source-tree",
        "b".repeat(40),
        "--output",
        output,
      ]);
      const handoff = JSON.parse(NodeFS.readFileSync(output, "utf8")) as {
        source: { repository: string; commit: string };
        distribution: { repository: string; channel: string };
      };
      expect(handoff.source.repository).toBe("ScientFactory/scient-desktop");
      expect(handoff.source.commit).toBe("a".repeat(40));
      expect(handoff.distribution).toEqual({
        repository: "ScientFactory/scient-desktop-beta",
        channel: "beta",
      });
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects a malformed release repository", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-release-handoff-"));
    try {
      NodeFS.writeFileSync(NodePath.join(root, "Scient-0.6.0-x64.AppImage"), "linux");
      assert.throws(() =>
        createScientReleaseHandoff([
          "--assets-dir",
          root,
          "--version",
          "0.6.0",
          "--repository",
          "https://github.com/ScientFactory/scient-desktop",
          "--source-sha",
          "a".repeat(40),
          "--source-tree",
          "b".repeat(40),
          "--output",
          NodePath.join(root, "scient-release-handoff.json"),
        ]),
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });
});
