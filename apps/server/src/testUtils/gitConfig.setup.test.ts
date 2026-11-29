// @effect-diagnostics nodeBuiltinImport:off -- re-evaluate the worker setup in a disposable environment.
import * as NodeChildProcess from "node:child_process";
import { expect, it } from "vite-plus/test";

it("preserves inherited Git entries and applies its overrides once across files", () => {
  const setup = new URL("./gitConfig.setup.ts", import.meta.url).href;
  const output = NodeChildProcess.execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    for (let i = 0; i < 3; i++) await import(${JSON.stringify(setup)} + "?" + i);
    console.log(JSON.stringify(Array.from({length: Number(process.env.GIT_CONFIG_COUNT)}, (_, i) =>
      [process.env["GIT_CONFIG_KEY_" + i], process.env["GIT_CONFIG_VALUE_" + i]])));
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
  expect(JSON.parse(output)).toEqual([
    ["scient.fixture", "inherited"],
    ["commit.gpgsign", "true"],
    ["core.autocrlf", "false"],
    ["core.filemode", "false"],
    ["core.longpaths", "true"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
    ["init.defaultBranch", "main"],
  ]);
});
