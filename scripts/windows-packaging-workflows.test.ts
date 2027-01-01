// oxlint-disable effecttsgo/node-builtin-import -- qualification graph tests read checked-in workflows.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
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

it("reuses the updater launcher only when its sources match and no WSL run compiles it", () => {
  const rust = (steps: Step[]) =>
    steps.find((step) => step.uses?.startsWith("dtolnay/rust-toolchain@"));
  const named = (name: string) => installer.find((step) => step.name === name)!;
  const restore = named("Restore the update launcher");
  const save = named("Save the update launcher");
  // Every tracked launcher file that can change the program selects a new cache entry.
  const inputs = NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "native/windows-launcher", ".cargo"],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter((file) => !file.startsWith("native/windows-launcher/tests/"));
  expect(inputs).toContain("native/windows-launcher/src/main.rs");
  for (const file of inputs)
    expect(restore.with?.key).toContain(
      file.startsWith("native/windows-launcher/src/") ? "native/windows-launcher/src/**" : file,
    );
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

it("checks the upgraded Electron version and release hash separately from the launcher", () => {
  const upgrade = installer.find(
    (step) => step.name === "Install 0.6.21 and upgrade to the candidate",
  )!.run!;
  expect(upgrade).toContain("$installDir/current.json");
  expect(upgrade).toContain('releases/app-$active/Scient.exe").VersionInfo.ProductVersion');
  const releaseCommands = JSON.stringify(release);
  expect(releaseCommands).toContain("releases/app-$active/Scient.exe");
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
      compressionAtBuild(slim.run!, { QUALIFICATION_TIER: tier, WEB_CLIENT_DOWNLOAD: "" }),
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
it("packages without a web build only once the Linux-built client was downloaded", () => {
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
          WEB_CLIENT_DOWNLOAD: download,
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
  expect(commands.slice(0, -1)).toEqual([
    "tar -C apps/web -xf -",
    "vp run build:desktop:with-web-client",
  ]);
  expect(commands.at(-1)).toMatch(/^vp run dist:desktop:artifact .* --skip-build$/);
});
// SCIENT-FORK:END
