// @effect-diagnostics nodeBuiltinImport:off -- re-evaluate the worker setup in a disposable environment.
import * as NodeChildProcess from "node:child_process";
import { expect, it } from "vite-plus/test";

it("preserves inherited Git entries and deduplicates repeated upstream gitConfig setup evaluations", () => {
  const upstreamSetup = new URL("./gitConfig.setup.ts", import.meta.url).href;
  const scientGuard = new URL("./gitConfig.scient.setup.ts", import.meta.url).href;
  const output = NodeChildProcess.execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    for (let i = 0; i < 3; i++) {
      await import(${JSON.stringify(upstreamSetup)} + "?" + i);
      await import(${JSON.stringify(scientGuard)} + "?" + i);
    }
    const entries = Array.from({ length: Number(process.env.GIT_CONFIG_COUNT) }, (_, i) => [
      process.env["GIT_CONFIG_KEY_" + i],
      process.env["GIT_CONFIG_VALUE_" + i],
    ]);
    console.log(JSON.stringify({
      entries,
      leakedKey: process.env.GIT_CONFIG_KEY_8 ?? null,
      leakedValue: process.env.GIT_CONFIG_VALUE_8 ?? null,
    }));
  `,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "scient.fixture",
        GIT_CONFIG_VALUE_0: "inherited",
        GIT_CONFIG_KEY_1: "commit.gpgsign",
        GIT_CONFIG_VALUE_1: "true",
      },
    },
  );
  expect(JSON.parse(output)).toEqual({
    entries: [
      ["scient.fixture", "inherited"],
      ["commit.gpgsign", "true"],
      ["core.autocrlf", "false"],
      ["core.filemode", "false"],
      ["core.longpaths", "true"],
      ["commit.gpgsign", "false"],
      ["tag.gpgsign", "false"],
      ["init.defaultBranch", "main"],
    ],
    leakedKey: null,
    leakedValue: null,
  });
});
