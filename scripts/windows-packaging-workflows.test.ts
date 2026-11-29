// @effect-diagnostics nodeBuiltinImport:off -- qualification graph tests read checked-in workflows.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";
import { expect, it } from "@effect/vitest";
import * as YAML from "yaml";

it("requires applicable Windows qualification through the single Check gate", () => {
  const ci = YAML.parse(
    NodeFS.readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  expect(ci.jobs).toMatchObject({
    changes: {
      outputs: {
        windows_changed:
          "${{ (github.event_name != 'pull_request' && github.event_name != 'merge_group') && 'true' || steps.packaging.outputs.changed }}",
        remote_server_changed:
          "${{ (github.event_name != 'pull_request' && github.event_name != 'merge_group') && 'true' || steps.packaging.outputs.remote_server_changed }}",
        windows_overleaf:
          "${{ (github.event_name != 'pull_request' && github.event_name != 'merge_group') && 'true' || steps.windows_overleaf.outputs.changed }}",
      },
    },
    windows_packaging: {
      needs: ["queue_ci", "changes"],
      if: "${{ !cancelled() && needs.queue_ci.outputs.reused != 'true' && needs.changes.outputs.windows_changed != 'false' }}",
      uses: "./.github/workflows/windows-packaging.yml",
    },
    remote_server_packaging: {
      needs: ["queue_ci", "changes"],
      if: "${{ !cancelled() && needs.queue_ci.outputs.reused != 'true' && needs.changes.outputs.remote_server_changed != 'false' }}",
      uses: "./.github/workflows/remote-server-packaging.yml",
    },
    overleaf_windows: {
      needs: ["queue_ci", "changes"],
      if: "${{ !cancelled() && needs.queue_ci.outputs.reused != 'true' && needs.changes.outputs.windows_overleaf != 'false' }}",
    },
    check: {
      name: "Check",
      if: "${{ always() }}",
      needs: expect.arrayContaining([
        "changes",
        "windows_packaging",
        "remote_server_packaging",
        "overleaf_windows",
      ]),
    },
  });
  const gate = ci.jobs.check.steps.find(
    (step: { name?: string }) => step.name === "Require applicable native qualification",
  );
  expect(gate.env).toMatchObject({
    WINDOWS_DETECTION_RESULT: "${{ needs.changes.result }}",
    WINDOWS_CHANGED: "${{ needs.changes.outputs.windows_changed }}",
    // A failure the flake quarantine accepted counts as passed (docs/operations/ci-flakes.md).
    WINDOWS_NATIVE_RESULT:
      "${{ steps.quarantine.outputs.ok == 'true' && needs.windows_packaging.result == 'failure' && 'success' || needs.windows_packaging.result }}",
    REMOTE_SERVER_CHANGED: "${{ needs.changes.outputs.remote_server_changed }}",
    REMOTE_SERVER_RESULT:
      "${{ steps.quarantine.outputs.ok == 'true' && needs.remote_server_packaging.result == 'failure' && 'success' || needs.remote_server_packaging.result }}",
    WINDOWS_OVERLEAF_DETECTION_RESULT: "${{ needs.changes.result }}",
    WINDOWS_OVERLEAF_CHANGED: "${{ needs.changes.outputs.windows_overleaf }}",
    WINDOWS_OVERLEAF_RESULT:
      "${{ steps.quarantine.outputs.ok == 'true' && needs.overleaf_windows.result == 'failure' && 'success' || needs.overleaf_windows.result }}",
  });
  expect(gate.run).toContain("node .github/scripts/windows-packaging-ci-gate.mjs check");
  expect(gate.run).toContain("node .github/scripts/compute-ci-gate.mjs check");
  expect(gate.run).toContain("node .github/scripts/overleaf-windows-ci-gate.mjs check");
});

type Step = {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
};
const jobsOf = (file: string) =>
  YAML.parse(
    NodeFS.readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), "utf8"),
  );
const windows = jobsOf("windows-packaging");
const ci = jobsOf("ci").jobs;
const release = jobsOf("release").jobs;
const installer: Step[] = windows.jobs.package_windows.steps;

it("keeps fresh install, launch, payload probes and artifact upload on both tiers", () => {
  expect(windows.on.workflow_call.inputs.tier.default).toBe("full");
  const expression = ci.windows_packaging.with.tier.slice(3, -2);
  for (const event of ["pull_request", "merge_group", "push", "schedule", "workflow_dispatch"]) {
    for (const tier of ["pr", "full", ""]) {
      expect(
        NodeVM.runInNewContext(expression, {
          github: { event_name: event },
          needs: { changes: { outputs: { windows_tier: tier } } },
        }),
      ).toBe(["pull_request", "merge_group"].includes(event) && tier === "pr" ? "pr" : "full");
    }
  }
  expect(ci.changes.outputs.windows_tier).toBe("${{ steps.packaging.outputs.tier }}");
  for (const name of [
    "Build and validate the real NSIS installer",
    "Verify the packaged app with the release verifier",
    "Smoke-test the packaged resource monitor",
    "Exercise packaged terminal and Cursor helpers",
    "Require the packaged engine to accept its server bytecode",
    "Install into a fresh folder and launch it",
    "Require the fresh install to accept its server bytecode",
  ]) {
    const step = installer.find((s) => s.name === name);
    expect(step?.run, name).toBeTruthy();
    expect(step!.if, name).toBeUndefined();
  }
  expect(installer.find((s) => s.with?.name === "windows-packaging-installer")?.if).toBe(
    "always()",
  );
  for (const name of [
    "Start installing 0.6.21 for the upgrade",
    "Finish installing 0.6.21",
    "Install 0.6.21 and upgrade to the candidate",
    "Require the upgraded app to accept its server bytecode",
    "Install into a fresh, a shared and a linked folder",
  ]) {
    expect(installer.find((s) => s.name === name)?.if, name).toBe("${{ inputs.tier != 'pr' }}");
  }
});

it("sets archive compression only for the PR slim installer command", () => {
  const level = "ELECTRON_BUILDER_COMPRESSION_LEVEL";
  const slim = installer.find(
    (step) => step.name === "Build and validate the real NSIS installer",
  )!;
  const releaseBuild = (release.build_desktop.steps as Step[]).find(
    (step) => step.name === "Build desktop artifact",
  )!;
  for (const [workflow, build] of [
    [windows, slim],
    [jobsOf("release"), releaseBuild],
  ] as const) {
    expect(
      JSON.stringify(workflow, (key, value) =>
        key === "run" && value === build.run ? undefined : value,
      ).includes(level),
    ).toBe(false);
  }
  expect(slim.env?.QUALIFICATION_TIER).toBe("${{ inputs.tier }}");
  const compressionAtBuild = (command: string, env: Record<string, string>) =>
    NodeChildProcess.execFileSync(
      "bash",
      [
        "-eu",
        "-c",
        `
      vp() { bash -c 'printf "%s" "\${ELECTRON_BUILDER_COMPRESSION_LEVEL-unset}"'; exit; }
      ${command}
    `,
      ],
      { encoding: "utf8", env: { GITHUB_WORKSPACE: ".", ...env } },
    );
  for (const tier of ["pr", "full", ""])
    expect(compressionAtBuild(slim.run!, { QUALIFICATION_TIER: tier })).toBe(
      tier === "pr" ? "1" : "unset",
    );
  expect(
    compressionAtBuild(releaseBuild.run!, {
      RELEASE_PLATFORM: "win",
      RELEASE_TARGET: "nsis",
      RELEASE_ARCH: "x64",
      RELEASE_VERSION: "1.0.0",
      RUNNER_TEMP: ".",
    }),
  ).toBe("unset");
});

it("builds a missing Windows monitor under the exact cache key that packaging restores", () => {
  const restore = installer.find((s) => s.id === "resource_monitor_cache")!;
  const upkeep: Step[] = ci.main_caches.steps;
  const lookup = upkeep.find((s) => s.id === "windows_monitor")!;
  const key = restore.with!.key as string;
  const path = restore.with!.path;
  expect(key).toContain("'native/resource-monitor/build.rs'");
  expect(restore.with!.enableCrossOsArchive).toBe(true);
  expect(lookup.with).toEqual({ ...restore.with, "lookup-only": true });
  for (const step of upkeep.filter((s) => s.name?.includes("Windows") && s !== lookup))
    expect(step.if, step.name).toBe("steps.windows_monitor.outputs.cache-hit != 'true'");
  expect(upkeep.find((s) => s.name === "Build the Windows resource monitor")?.run).toContain(
    "cargo xwin build --locked --release",
  );
  expect(upkeep.find((s) => s.name === "Save the Windows resource monitor")?.with).toEqual({
    path,
    enableCrossOsArchive: true,
    key: "${{ steps.windows_monitor.outputs.cache-primary-key }}",
  });
});

it("shares the monitor build inputs between packaging and release for each target", () => {
  const windowsRestore = installer.find((s) => s.id === "resource_monitor_cache")!;
  const releaseCache = (release.build_desktop.steps as Step[]).find(
    (s) => s.id === "resource_monitor_cache",
  )!;
  const resolveKey = (key: string, platform: string, target: string) =>
    key.replace(/\$\{\{ (.*?) \}\}/g, (_, expr: string) =>
      String(
        NodeVM.runInNewContext(expr, {
          matrix: { platform, rust_target: target },
          hashFiles: (...files: string[]) => files.join("|"),
        }),
      ),
    );
  const linuxRestore = (jobsOf("linux-packaging").jobs.appimage.steps as Step[]).find(
    (s) => s.id === "resource_monitor_cache",
  )!;
  for (const [platform, target, packagingKey] of [
    ["win", "x86_64-pc-windows-msvc", windowsRestore.with!.key as string],
    ["linux", "x86_64-unknown-linux-gnu", linuxRestore.with!.key as string],
  ] as const) {
    const resolved = resolveKey(packagingKey, platform, target);
    expect(resolved).toContain("native/resource-monitor/build.rs");
    expect(resolveKey(releaseCache.with!.key as string, platform, target)).toBe(resolved);
  }
});

it("requires full proof of the release installer before reporting its digest for assembly", () => {
  const steps: Step[] = release.verify_windows_desktop.steps;
  const digest = steps.findIndex((s) => s.id === "checked_installer");
  expect(digest).toBeGreaterThan(0);
  const proof = steps.slice(0, digest);
  for (const [name, probes] of [
    [
      "Upgrade 0.6.21 with the exact release installer",
      [
        "Get-FileHash",
        "verify/installer.exe",
        "install-folder.mjs installed",
        "compile-cache.mjs check",
        "--launch-smoke",
      ],
    ],
    [
      "Check fresh, shared and linked folders with the exact release installer",
      ["install-folder.mjs fixtures", "verify/installer.exe"],
    ],
    [
      "Require the installed app to accept its server bytecode",
      ["verify/installer.exe", "compile-cache.mjs check", "--launch-smoke"],
    ],
  ] as const) {
    const step = proof.find((s) => s.name === name)!;
    expect(step.if, name).toBeUndefined();
    for (const probe of probes) expect(step.run, name).toContain(probe);
  }
  expect(release.assemble.if).toContain("needs.verify_windows_desktop.result == 'success'");
});
