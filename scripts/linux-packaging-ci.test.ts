// oxlint-disable effecttsgo/node-builtin-import -- Workflow contract tests read checked-in YAML and execute baseline preparation on synthetic files only.
import * as NodeFS from "node:fs";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { parse } from "yaml";
import { createBuildConfig, LINUX_DESKTOP_BUILD_PREREQUISITES } from "./build-desktop-artifact.ts";

const decodeBuildInputs = Schema.decodeUnknownSync(
  Schema.Struct({
    files: Schema.Array(Schema.String),
    directories: Schema.Struct({
      buildResources: Schema.String,
      output: Schema.optional(Schema.String),
    }),
  }),
);

const decodeWorkflow = Schema.decodeUnknownSync(
  Schema.Struct({
    jobs: Schema.Struct({
      appimage: Schema.Struct({
        "runs-on": Schema.String,
        steps: Schema.Array(
          Schema.Struct({
            name: Schema.optional(Schema.String),
            uses: Schema.optional(Schema.String),
            run: Schema.optional(Schema.String),
          }),
        ),
      }),
    }),
  }),
);

describe("Linux packaging CI contracts", () => {
  const workflow = decodeWorkflow(
    parse(
      NodeFS.readFileSync(
        new URL("../.github/workflows/linux-packaging.yml", import.meta.url),
        "utf8",
      ),
    ),
  );
  const steps = workflow.jobs.appimage.steps;
  const installation =
    steps.find((step) => step.name === "Install native build and headless launch dependencies")
      ?.run ?? "";
  const installed = installation.match(/sudo apt-get install[^\n]+/)?.[0].split(/\s+/) ?? [];

  // The Rust toolchain action provides Cargo and the requested target; every other prerequisite
  // needs its apt packages. Prerequisites that need the same thing share one check, named by all
  // of their ids, so a prerequisite whose packages change gets a check of its own.
  const rustToolchain = new Set<string>(["cargo", "rust-target"]);
  const groups = new Map<string, { ids: Array<string>; packages: ReadonlyArray<string> }>();
  for (const requirement of LINUX_DESKTOP_BUILD_PREREQUISITES) {
    const rust = rustToolchain.has(requirement.id);
    const key = rust ? "rust-toolchain" : [...requirement.packages].sort().join(" ");
    const group = groups.get(key) ?? { ids: [], packages: rust ? [] : requirement.packages };
    group.ids.push(requirement.id);
    groups.set(key, group);
  }
  const prerequisiteGroups = [...groups].map(([key, group]) => ({
    ids: group.ids.join(", "),
    rust: key === "rust-toolchain",
    packages: group.packages,
  }));

  // regression: 617b9a8b2db fix(ci): install the Linux AppImage icon prerequisite
  it.each(prerequisiteGroups)(
    "provides $ids required by the production packer",
    ({ rust, packages }) => {
      if (rust) {
        expect(steps.some((step) => step.uses?.startsWith("dtolnay/rust-toolchain@"))).toBe(true);
        expect(workflow.jobs.appimage["runs-on"]).toBe("ubuntu-24.04");
      } else {
        for (const dependency of packages) expect(installed).toContain(dependency);
      }
    },
  );

  it.effect.each(["implicit", "explicit"] as const)(
    "baseline preparation preserves the %s production output directory and staged inputs",
    (outputMode) =>
      Effect.gen(function* () {
        const productionConfig = yield* createBuildConfig(
          "linux",
          "AppImage",
          "0.0.45-pr.524.1",
          false,
          false,
          undefined,
          undefined,
          false,
          "x64",
        );
        const inputs = decodeBuildInputs(productionConfig);
        const build = {
          ...productionConfig,
          directories: {
            ...inputs.directories,
            ...(outputMode === "explicit" ? { output: "dist" } : {}),
          },
        };
        const run =
          steps.find(
            (step) =>
              step.name === "Build same-stage compression baseline with duplicate trees restored",
          )?.run ?? "";
        const source = run.match(/<<'NODE'\n([\s\S]*?)\nNODE/)?.[1];
        expect(source).toBeDefined();
        const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "linux-baseline-test-"));
        try {
          const stage = NodePath.join(scratch, "t3code-desktop-linux-stage-fixture/app");
          NodeFS.mkdirSync(NodePath.join(stage, "dist"), { recursive: true });
          const filters = new Set(
            ["resource-monitor", "synctex-runtime", "kde-capture", "hyprland-capture"].flatMap(
              (name) => [
                `!apps/desktop/prod-resources/${name}`,
                `!apps/desktop/prod-resources/${name}/**/*`,
              ],
            ),
          );
          const retained = inputs.files.filter((file) => !filters.has(file));
          const original = JSON.stringify({
            version: "0.0.45",
            build,
          });
          const manifest = NodePath.join(stage, "package.json");
          NodeFS.writeFileSync(manifest, original);
          const priorArtifact = NodePath.join(stage, "dist/Scient-fixture.AppImage");
          NodeFS.writeFileSync(priorArtifact, "first build remains excluded from baseline input");
          const result = NodeChildProcess.spawnSync(
            process.execPath,
            ["--input-type=module", "--eval", source ?? ""],
            {
              env: {
                ...process.env,
                STAGE_PARENT: scratch,
                RUNNER_TEMP: scratch,
                GITHUB_OUTPUT: NodePath.join(scratch, "output"),
              },
              encoding: "utf8",
              timeout: 10000,
            },
          );
          expect(result.status, result.stderr).toBe(0);
          expect(NodeFS.readFileSync(manifest, "utf8")).toBe(original);
          expect(NodeFS.readFileSync(priorArtifact, "utf8")).toBe(
            "first build remains excluded from baseline input",
          );
          expect(
            JSON.parse(NodeFS.readFileSync(NodePath.join(scratch, "baseline-config.json"), "utf8")),
          ).toEqual(JSON.parse(JSON.stringify({ ...build, files: retained, npmRebuild: false })));
        } finally {
          NodeFS.rmSync(scratch, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
