import { expect, it } from "vite-plus/test";
import { matchesVisualBuild, type VisualProjectFile } from "./latexProjectVisual";

it("checks shared declarations even when the main buffer is unchanged", () => {
  const hash = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const build = { "paper.tex": hash, "local.sty": hash };
  const file = { contents: "abc", truncated: false, revision: "r1" };
  const files = new Map<string, VisualProjectFile>([
    ["paper.tex", file],
    ["local.sty", file],
  ]);
  const valid = () => matchesVisualBuild(build, Object.keys(build), files);
  expect(valid()).toBe(true);
  files.set("local.sty", { ...file, contents: "xyz" });
  expect(valid()).toBe(false);
  files.set("local.sty", { ...file, truncated: true });
  expect(valid()).toBe(false);
  files.delete("local.sty");
  expect(valid()).toBe(false);
});
