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
