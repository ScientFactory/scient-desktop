// @effect-diagnostics nodeBuiltinImport:off - verifies file-backed cached test requests in isolated subprocesses.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import {
  cachedTestTasks,
  readCachedTestRequest,
  readRunSummary,
  verifyExecutedFiles,
} from "./cached-tests.ts";

describe("readCachedTestRequest (T3_CACHED_TESTS_FILE)", () => {
  it("reads the JSON payload from file when provided and falls back to inline raw JSON", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cached-tests-file-"));
    try {
      const payload = JSON.stringify({ run: "file-run", files: ["a.test.ts"], groupSize: 1 });
      const requestFile = NodePath.join(directory, "request.json");
      await NodeFSP.writeFile(requestFile, payload);
      expect(readCachedTestRequest('{"ignored":true}', requestFile)).toBe(payload);
      expect(readCachedTestRequest(payload, undefined)).toBe(payload);
      expect(readCachedTestRequest(undefined, undefined)).toBeUndefined();
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });

  it("groups by package, isolates files, and runs each forced miss alone", () => {
    const files = [
      "apps/server/a.test.ts",
      "apps/server/b.test.ts",
      "apps/server/c.test.ts",
      "apps/web/a.test.ts",
    ];
    const tasks = Object.values(
      cachedTestTasks(
        JSON.stringify({
          run: "batch",
          files,
          uncached: [files[1]],
          groupSize: 4,
        }),
      ),
    ).filter((task) => task.cwd);
    expect(tasks).toHaveLength(3);
    expect(tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          cwd: NodePath.join("apps", "server"),
          command: expect.stringContaining("--isolate --maxWorkers=1 -- 'a.test.ts' 'c.test.ts'"),
          cache: expect.any(Object),
        }),
        expect.objectContaining({
          cwd: NodePath.join("apps", "server"),
          command: expect.stringMatching(/ 'b\.test\.ts'$/),
          cache: false,
        }),
        expect.objectContaining({
          cwd: NodePath.join("apps", "web"),
          command: expect.stringMatching(/ 'a\.test\.ts'$/),
          cache: expect.any(Object),
        }),
      ]),
    );
  });

  it("runs Desktop's external KDE files in the discovering package", () => {
    const kde = "native/kde-snap-shot/src/activate.test.ts";
    const tasks = cachedTestTasks(
      JSON.stringify({
        run: "desktop",
        packageDir: "apps/desktop",
        files: [kde],
        groupSize: 4,
      }),
    );
    expect(Object.values(tasks)).toContainEqual(
      expect.objectContaining({
        cwd: NodePath.join("apps", "desktop"),
        command: expect.stringContaining(`-- '../../${kde}'`),
      }),
    );
  });

  it("rejects a passing JSON report that includes an extra file", () => {
    const requested = "ci-workflows.test.ts";
    const extra = "compute-ci-workflows.test.ts";
    expect(() => verifyExecutedFiles([requested], [{ name: requested }, { name: extra }])).toThrow(
      `Vitest ran unexpected files: ${NodePath.resolve(extra)}`,
    );
  });

  it("handles selections larger than Linux MAX_ARG_STRLEN (128 KiB) via file transport", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cached-tests-big-"));
    try {
      const files = Array.from(
        { length: 4000 },
        (_, i) => `packages/example/src/sub/file-${String(i).padStart(4, "0")}.test.ts`,
      );
      const payload = JSON.stringify({ run: "large-run", files, groupSize: 1 });
      expect(Buffer.byteLength(payload, "utf8")).toBeGreaterThan(128 * 1024);
      const requestFile = NodePath.join(directory, "request.json");
      await NodeFSP.writeFile(requestFile, payload);
      await NodeFSP.writeFile(NodePath.join(directory, "package.json"), '{"type":"module"}');
      const tasks = cachedTestTasks(readCachedTestRequest(undefined, requestFile), directory);
      expect(Object.keys(tasks)).toHaveLength(4002);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a successful report containing an extra test file", () => {
    const selected = "ci-workflows.test.ts";
    const extra = "compute-ci-workflows.test.ts";
    expect(() => verifyExecutedFiles([selected], [{ name: selected }, { name: extra }])).toThrow(
      /unexpected files: .*compute-ci-workflows\.test\.ts/,
    );
  });

  it("reuses a complete file-backed batch and rejects a batch missing a selected file", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cached-tests-sub-"));
    const requestDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cached-tests-req-"));
    const root = NodePath.resolve(import.meta.dirname, "../..");
    let runId = 0;
    const files = ["ci-workflows.test.ts", "issueLinks.test.ts"];
    const run = async () => {
      runId += 1;
      const requestFile = NodePath.join(requestDir, `request-${runId}.json`);
      await NodeFSP.writeFile(
        requestFile,
        JSON.stringify({ run: String(runId), files, groupSize: 4, uncached: [] }),
      );
      return await new Promise<{ status: number | null; output: string }>((resolve, reject) => {
        const childEnv: NodeJS.ProcessEnv = {
          ...process.env,
          NODE_OPTIONS: "",
          VP_REMOTE_CACHE: "off",
          T3_CACHED_TESTS_FILE: requestFile,
          VITE_CACHE_PATH: NodePath.join(directory, "cache"),
          PATH: `${NodePath.join(root, "node_modules/.bin")}${NodePath.delimiter}${process.env.PATH}`,
        };
        delete childEnv.VP_RUN;
        delete childEnv.T3_CACHED_TESTS;
        const child = NodeChildProcess.spawn(
          process.execPath,
          [NodePath.join(root, "node_modules/vite-plus/dist/bin.js"), "run", "test-cache"],
          {
            cwd: directory,
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const output: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
        child.once("error", reject);
        child.once("close", (status) =>
          resolve({ status, output: Buffer.concat(output).toString() }),
        );
      });
    };
    try {
      await NodeFSP.mkdir(NodePath.join(directory, "node_modules"));
      await NodeFSP.symlink(
        NodePath.join(root, "node_modules/vite-plus"),
        NodePath.join(directory, "node_modules/vite-plus"),
        "dir",
      );
      await NodeFSP.writeFile(NodePath.join(directory, "package.json"), '{"type":"module"}');
      const configPath = NodePath.join(directory, "vite.config.ts");
      const configure = (exclude: string[]) =>
        NodeFSP.writeFile(
          configPath,
          `import {cachedTestTasks,readCachedTestRequest} from ${JSON.stringify(NodeURL.pathToFileURL(NodePath.join(root, "scripts/lib/cached-tests.ts")).href)}; export default {run:{tasks:cachedTestTasks(readCachedTestRequest(process.env.T3_CACHED_TESTS, process.env.T3_CACHED_TESTS_FILE), import.meta.dirname)},test:{include:["*.test.ts"],exclude:${JSON.stringify(exclude)}}};`,
        );
      await configure([]);
      for (const file of files)
        await NodeFSP.writeFile(
          NodePath.join(directory, file),
          'import {test,expect} from "vite-plus/test"; test("ok",()=>expect(1).toBe(1));',
        );
      await NodeFSP.writeFile(
        NodePath.join(directory, "compute-ci-workflows.test.ts"),
        'import {test} from "vite-plus/test"; test("unexpected file",()=>{throw new Error("unexpected file executed")});',
      );
      expect(await run()).toMatchObject({ status: 0 });
      expect(await run()).toMatchObject({ status: 0 });
      const hits = readRunSummary(NodePath.join(directory, "cache"), String(runId))!.tasks.filter(
        (task) => task.result.CacheHit,
      ).length;
      expect(hits).toBe(1);
      await configure(["ci-workflows.test.ts"]);
      expect(await run()).toMatchObject({
        status: 1,
        output: expect.stringContaining("Vitest did not run selected files: ci-workflows.test.ts"),
      });
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
      await NodeFSP.rm(requestDir, { recursive: true, force: true });
    }
  });
});
