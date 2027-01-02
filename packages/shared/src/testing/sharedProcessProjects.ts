// Vite configs load this before workspace dependencies can resolve: import only Node and types.
import * as NodeURL from "node:url";
import type { TestProjectInlineConfiguration, ViteUserConfig } from "vite-plus/test/config";

const guard = NodeURL.fileURLToPath(new URL("./leavesNothingBehind.ts", import.meta.url));

/**
 * Splits a project in two. The files in `pureUnitFiles` leave nothing behind, so they share
 * processes: loading their modules takes far longer than their tests. Every other file, a new one
 * included, keeps a process of its own. `.github/scripts/shared-test-files.mjs` has the rule and
 * writes the lists.
 */
function split(
  unit: TestProjectInlineConfiguration,
  pureUnitFiles: string[],
): TestProjectInlineConfiguration[] {
  return [
    { ...unit, test: { ...unit.test, exclude: [...(unit.test?.exclude ?? []), ...pureUnitFiles] } },
    {
      ...unit,
      test: {
        ...unit.test,
        name: "unit-pure",
        include: pureUnitFiles,
        isolate: false,
        setupFiles: [...[unit.test?.setupFiles ?? []].flat(), guard],
      },
    },
  ];
}

/**
 * The config with its `unit` project split, or its whole suite when it has no projects. A cached
 * run (scripts/lib/cached-tests.ts) already put the one file it runs in `include`, which stays.
 */
export function withSharedProcess<Config extends ViteUserConfig>(
  config: Config,
  pureUnitFiles: string[],
): Config {
  if (process.env.T3_CACHED_TEST_INCLUDE === "1") return config;
  const { include, projects, ...test } = config.test ?? {};
  if (projects === undefined) {
    // A project adds to the arrays it inherits, so the suite's own `include` moves into the project.
    const suite = { extends: true as const, test: { name: "unit", include: include ?? [] } };
    return { ...config, test: { ...test, projects: split(suite, pureUnitFiles) } };
  }
  return {
    ...config,
    test: {
      ...config.test,
      projects: (projects as TestProjectInlineConfiguration[]).flatMap((project) =>
        project.test?.name === "unit" ? split(project, pureUnitFiles) : [project],
      ),
    },
  };
}
