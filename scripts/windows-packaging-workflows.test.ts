// oxlint-disable effecttsgo/node-builtin-import -- qualification graph tests read checked-in workflows.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { expect, it } from "@effect/vitest";
import * as YAML from "yaml";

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
const release = jobsOf("release").jobs;
const installer: Step[] = windows.jobs.package_windows.steps;

it("compiles the updater launcher again after any change to its files or build script", () => {
  const identify = installer.find((step) => step.id === "launcher_sources")!;
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "launcher-sources-"));
  try {
    const git = (...args: string[]) =>
      NodeChildProcess.execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
        { cwd: root, encoding: "utf8" },
      );
    const write = (file: string, text: string) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), text);
    };
    // The ID the workflow's own script reports once the change is committed.
    const idAfter = (change: () => unknown) => {
      change();
      git("add", "-A");
      git("-c", "commit.gpgsign=false", "commit", "-qm", "change");
      const output = NodePath.join(root, ".git", "step-output");
      NodeFS.rmSync(output, { force: true });
      NodeChildProcess.execFileSync("bash", ["-eo", "pipefail", "-c", identify.run!], {
        cwd: root,
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output },
      });
      return NodeFS.readFileSync(output, "utf8");
    };
    git("init", "-q");
    const first = idAfter(() => {
      write("native/windows-launcher/Cargo.toml", "[package]");
      write("native/windows-launcher/src/lib.rs", "pub fn a() {}");
      write(".cargo/config.toml", "[target]");
      write("scripts/stage-windows-update-tools.ts", "cargo build --release");
    });
    expect(first).toMatch(/^id=[0-9a-f]{40}\n$/);
    expect(idAfter(() => write("README.md", "unrelated"))).toBe(first);
    const ids = [
      first,
      idAfter(() => write("native/windows-launcher/src/lib.rs", "pub fn b() {}")),
      idAfter(() =>
        git("mv", "native/windows-launcher/src/lib.rs", "native/windows-launcher/src/library.rs"),
      ),
      idAfter(() => write("native/windows-launcher/build.rs", "fn main() {}")),
      idAfter(() => write(".cargo/config.toml", "[build]")),
      idAfter(() => write("scripts/stage-windows-update-tools.ts", "cargo build")),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("reuses the updater launcher only on an exact match and never on a WSL run", () => {
  const rust = (steps: Step[]) =>
    steps.find((step) => step.uses?.startsWith("dtolnay/rust-toolchain@"));
  const named = (name: string) => installer.find((step) => step.name === name)!;
  const restore = named("Restore the update launcher");
  const save = named("Save the update launcher");
  expect(restore.with?.key).toContain("${{ steps.launcher_sources.outputs.id }}");
  expect(restore.with?.["restore-keys"]).toBeUndefined();
  expect(save.if).toContain("github.ref == 'refs/heads/main'");
  expect(save.with?.path).toBe(restore.with?.path);

  const reused = named("Build and validate the real NSIS installer").env
    ?.SCIENT_WINDOWS_LAUNCHER_PATH;
  expect(reused).toMatch(
    /^\$\{\{ !inputs\.wsl && steps\.launcher_cache\.outputs\.cache-hit == 'true' && .* \|\| '' \}\}$/,
  );
  expect(reused).toContain(restore.with?.path);
  expect(rust(installer)?.with?.targets).toBe("x86_64-pc-windows-msvc");
  expect(rust(installer)?.if).toBe(
    "${{ inputs.wsl || steps.resource_monitor_cache.outputs.cache-hit != 'true' || steps.launcher_cache.outputs.cache-hit != 'true' }}",
  );
  expect(rust(release.build_desktop.steps)?.if).toContain("matrix.platform == 'win' ||");
});

it("checks only the installer the build job's latest execution uploaded", () => {
  const { package_windows, installed_windows, upgrade_windows } = windows.jobs;
  const upload = installer.find((step) => step.name === "Upload the installer")!;
  const id = `steps.${upload.id}.outputs.artifact-id`;
  expect(package_windows.outputs).toMatchObject({
    installer_attempt: `\${{ ${id} != '' && github.run_attempt || '' }}`,
    installer_artifact_id: `\${{ ${id} }}`,
  });
  for (const job of [installed_windows, upgrade_windows]) {
    // Without the dependency, a rerun of the build would leave a pass on its earlier installer.
    expect(job.needs).toBe("package_windows");
    const steps: Step[] = job.steps;
    const required = steps[0]!;
    expect(required.env).toEqual({
      STARTED: "${{ needs.package_windows.outputs.started_attempt }}",
      UPLOADED: "${{ needs.package_windows.outputs.installer_attempt }}",
      ARTIFACT_ID: "${{ needs.package_windows.outputs.installer_artifact_id }}",
    });
    const accepts = (STARTED: string, UPLOADED: string, ARTIFACT_ID: string) =>
      NodeChildProcess.spawnSync("bash", ["-eo", "pipefail", "-c", required.run!], {
        env: { PATH: process.env.PATH, STARTED, UPLOADED, ARTIFACT_ID },
      }).status === 0;
    expect(accepts("2", "2", "123")).toBe(true);
    for (const [started, uploaded, artifact] of [
      ["2", "1", "123"], // Left from an earlier attempt.
      ["2", "", ""],
      ["", "", ""],
      ["2", "2", ""],
    ] as const)
      expect(accepts(started, uploaded, artifact)).toBe(false);
    const downloads = steps.filter((step) => step.uses?.startsWith("actions/download-artifact@"));
    expect(downloads.map((step) => step.with)).toEqual([
      {
        "artifact-ids": "${{ needs.package_windows.outputs.installer_artifact_id }}",
        path: "release",
        "digest-mismatch": "error",
      },
    ]);
    const firstInstaller = steps.findIndex((step) => step.run?.includes("Scient-0.6.22-x64.exe"));
    expect(firstInstaller).toBeGreaterThan(steps.indexOf(downloads[0]!));
    expect(JSON.stringify(job)).not.toContain("continue-on-error");
  }
});

it("checks the fresh install once in every tier, in the build job only for the pr tier", () => {
  const { package_windows, installed_windows, upgrade_windows } = windows.jobs;
  // In every other tier, a caller's that names none included, and after a failed build job too.
  for (const job of [installed_windows, upgrade_windows])
    expect(job.if).toBe("${{ !cancelled() && inputs.tier != 'pr' }}");
  const checks = [
    "Restore verified speech probe inputs",
    "Install into a fresh folder and launch it",
    "Require the fresh install to accept its server bytecode",
  ];
  const evaluate = (expression: string, context: object) =>
    NodeVM.runInNewContext(expression.replace(/^\$\{\{ | \}\}$/g, ""), context);
  const checked = (job: { env?: Record<string, string>; steps: Step[] }, tier: string) => {
    const inputs = { tier, wsl: false };
    // GitHub passes environment values on as text.
    const elsewhere = job.env && String(evaluate(job.env.INSTALLED_APP_ELSEWHERE!, { inputs }));
    return job.steps
      .filter((step) => checks.includes(step.name!))
      .filter((step) => evaluate(step.if!, { inputs, env: { INSTALLED_APP_ELSEWHERE: elsewhere } }))
      .map((step) => step.name);
  };
  expect(checked(package_windows, "pr")).toEqual(checks);
  for (const tier of ["full", ""]) {
    expect(checked(package_windows, tier)).toEqual([]);
    expect(checked(installed_windows, tier)).toEqual(checks);
  }
  // What the build job checks on the unpacked app does not depend on the tier.
  const unpacked = installer.filter((step) => step.run?.includes("SCIENT_PACKAGING_UNPACKED"));
  expect(unpacked).toHaveLength(5);
  expect(unpacked.every((step) => step.if === undefined)).toBe(true);
});

it("checks the upgraded Electron version and release hash separately from the launcher", () => {
  const upgrade = (windows.jobs.upgrade_windows.steps as Step[]).find(
    (step) => step.name === "Upgrade 0.6.21 to the candidate",
  )!.run!;
  expect(upgrade).toContain("$installDir/current.json");
  expect(upgrade).toContain('app-$active/Scient.exe").VersionInfo.ProductVersion');
  // The release folder holds the only copy, so both look there for what must not be left.
  for (const check of [upgrade, JSON.stringify(release.verify_windows_desktop)])
    expect(check).toMatch(/app-\$active\/resources\/\$name/);
  const releaseCommands = JSON.stringify(release);
  expect(releaseCommands).toContain("app-$active/Scient.exe");
  expect(releaseCommands).toContain(
    "verify/win-unpacked/resources/windows-launcher/scient-win-launcher.exe",
  );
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
    expect(
      compressionAtBuild(slim.run!, { QUALIFICATION_TIER: tier, APP_BUNDLES_DOWNLOAD: "" }),
    ).toBe(tier === "pr" ? "1" : "unset");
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

// SCIENT-FORK:START
it("packages without building only once the Linux-built bundles were downloaded", () => {
  const build = installer.find(
    (step) => step.name === "Build and validate the real NSIS installer",
  )!;
  const commandsWith = (download: string) =>
    NodeChildProcess.execFileSync(
      "bash",
      [
        "-eu",
        "-c",
        `
      vp() { echo "vp $*"; }
      zstd() { :; }
      tar() { cat >/dev/null; echo "tar $*"; }
      ${build.run!}
    `,
      ],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GITHUB_WORKSPACE: ".",
          RUNNER_TEMP: ".",
          QUALIFICATION_TIER: "pr",
          APP_BUNDLES_DOWNLOAD: download,
        },
      },
    )
      .trim()
      .split("\n");
  // Not ready, refused, or an event that never looks for it: the packager builds everything.
  for (const download of ["", "skipped", "failure"]) {
    const commands = commandsWith(download);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain("dist:desktop:artifact");
    expect(commands[0]).not.toContain("--skip-build");
  }
  const commands = commandsWith("success");
  expect(commands.slice(0, -1)).toEqual(["tar -xf -"]);
  expect(commands.at(-1)).toMatch(/^vp run dist:desktop:artifact .* --skip-build$/);
});
// SCIENT-FORK:END
