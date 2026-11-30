import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { classifyServerViteConfigDiff } from "./vite-config-impact.mjs";

const BASE = `import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/index.ts", "src/bin.ts"],
    format: "esm",
  },
  run: {
    tasks: {
      build: {
        command: "vp pack",
      },
    },
  },
  test: {
    setupFiles: ["./src/testUtils/gitConfig.setup.ts"],
    pool: "forks",
  },
});
`;

NodeTest.test("pure static-literal pack/run and comment-only edits return none", () => {
  const packStaticEdit = BASE.replace(
    'entry: ["src/index.ts", "src/bin.ts"]',
    'entry: ["src/index.ts", "src/bin.ts", "src/extra-entry.ts"]',
  );
  NodeAssert.equal(classifyServerViteConfigDiff(BASE, packStaticEdit), "none");

  const runStaticEdit = BASE.replace('command: "vp pack"', 'command: "vp pack --minify"');
  NodeAssert.equal(classifyServerViteConfigDiff(BASE, runStaticEdit), "none");

  const commentOnly = "// explanatory comment\n" + BASE;
  NodeAssert.equal(classifyServerViteConfigDiff(BASE, commentOnly), "none");
});

NodeTest.test(
  "executable code in pack/run, ASI newline changes, test/setupFiles edits, and parse errors fail closed to all",
  () => {
    // Executable IIFE inside `pack` executes when Vitest loads vite.config.ts -> must return "all".
    const packExecutable = BASE.replace(
      'format: "esm",',
      'format: "esm",\n    alias: (() => { if (process.platform === "win32") throw new Error("boom"); return {}; })(),',
    );
    NodeAssert.equal(classifyServerViteConfigDiff(BASE, packExecutable), "all");

    // Adding a static setupFile still runs on every platform -> must return "all".
    const setupAdded = BASE.replace(
      'setupFiles: ["./src/testUtils/gitConfig.setup.ts"],',
      'setupFiles: ["./src/testUtils/gitConfig.setup.ts", "./src/testUtils/unhandledRejection.setup.ts"],',
    );
    NodeAssert.equal(classifyServerViteConfigDiff(BASE, setupAdded), "all");

    // Newline after `return` or `async` changes JS ASI semantics -> must return "all".
    const helperBase = `function helper() { return 1; }\n${BASE}`;
    const helperAsi = `function helper() { return\n1; }\n${BASE}`;
    NodeAssert.equal(classifyServerViteConfigDiff(helperBase, helperAsi), "all");

    const asyncBase = `async function helper() { return 1; }\n${BASE}`;
    const asyncAsi = `async\nfunction helper() { return 1; }\n${BASE}`;
    NodeAssert.equal(classifyServerViteConfigDiff(asyncBase, asyncAsi), "all");

    // Unicode line terminators (U+2028, U+2029) inside block comments trigger JS ASI -> "all".
    const blockCommentBase = `function helper() { return /* sep */ ["./setup.ts"]; }\n${BASE}`;
    const blockCommentLs = `function helper() { return /*\u2028*/ ["./setup.ts"]; }\n${BASE}`;
    const blockCommentPs = `function helper() { return /*\u2029*/ ["./setup.ts"]; }\n${BASE}`;
    NodeAssert.equal(classifyServerViteConfigDiff(blockCommentBase, blockCommentLs), "all");
    NodeAssert.equal(classifyServerViteConfigDiff(blockCommentBase, blockCommentPs), "all");

    // Maximal-munch operator boundaries (`a+++b` vs `a+ ++b`, `a---b` vs `a- --b`) -> "all".
    const opBase = `function workers(a, b) { return a+++b; }\n${BASE}`;
    const opSpaced = `function workers(a, b) { return a+ ++b; }\n${BASE}`;
    NodeAssert.equal(classifyServerViteConfigDiff(opBase, opSpaced), "all");
    NodeAssert.equal(
      classifyServerViteConfigDiff(opBase.replace("+++", "---"), opSpaced.replace("+ ++", "- --")),
      "all",
    );

    const topLevelImport = `import fs from "node:fs";\n${BASE}`;
    NodeAssert.equal(classifyServerViteConfigDiff(BASE, topLevelImport), "all");

    NodeAssert.equal(classifyServerViteConfigDiff(null, BASE), "all");
    NodeAssert.equal(classifyServerViteConfigDiff(BASE, "unclosed 'string"), "all");
  },
);
