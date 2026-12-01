import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

/**
 * Execute only bundled code and installed resources, one fresh process per phase: connect and
 * restart, then refuse with the helper held aside when the caller names the installed helper.
 */
export function qualifyPackagedOverleaf({ executable, entry, helper, electron = false }) {
  // Overleaf needs NTFS on Windows. CI points TEMP at D:, which GitHub's runners format with ReFS.
  const temporary =
    // eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host qualification runs outside the Effect application.
    process.platform === "win32" && process.env.LOCALAPPDATA
      ? NodePath.join(process.env.LOCALAPPDATA, "Temp")
      : NodeOS.tmpdir();
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(temporary, "scient-overleaf-package-")),
  );
  const env = { ...process.env, HOME: root, USERPROFILE: root, NODE_PATH: "" };
  for (const key of Object.keys(env))
    if (/^(T3CODE_|SCIENT_|VITE_|ELECTRON_)/u.test(key) || key === "NODE_OPTIONS") delete env[key];
  if (electron) env.ELECTRON_RUN_AS_NODE = "1";
  const run = (phase) => {
    // A launcher file, not --eval: an eval script defines a global __filename ("[eval]"), which
    // bundled code that prefers __filename over import.meta.url would resolve from.
    const launcher = NodePath.join(root, "overleaf-probe-launcher.cjs");
    if (electron)
      NodeFS.writeFileSync(
        launcher,
        `
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const resources = path.join(path.dirname(process.execPath), 'resources');
const archive = process.platform === 'win32' ? 'server.asar' : 'app.asar';
const entry = path.join(resources, archive, 'apps/server/dist/overleaf-packaging-probe.mjs');
const helper = path.join(resources, 'file-exchange', 'scient-file-publication' + (process.platform === 'win32' ? '.exe' : ''));
process.argv = [process.execPath, entry, process.argv[2], process.argv[3], helper];
import(pathToFileURL(entry).href).catch(error => { console.error(error); process.exitCode = 1; });
`,
      );
    const args = electron ? [launcher, root, phase] : [entry, root, phase];
    const started = performance.now();
    const result = NodeChildProcess.spawnSync(executable, args, {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    const outcome = {
      phase,
      elapsedMs: Math.round(performance.now() - started),
      status: result.status,
      signal: result.signal,
    };
    console.log(`Overleaf qualification phase ${JSON.stringify(outcome)}`);
    NodeAssert.equal(
      result.status,
      0,
      [
        `Overleaf qualification phase ${phase} failed (status ${result.status}, signal ${result.signal})`,
        result.error?.message,
        result.stdout,
        result.stderr,
      ]
        .filter(Boolean)
        .join("\n"),
    );
    if (phase !== "refuse") {
      const record = result.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .find((line) => line?.overleaf === phase);
      NodeAssert.ok(record?.passed, "Installed engine did not finish synthetic Overleaf sync");
      const expected =
        helper ??
        (electron
          ? NodePath.join(
              NodePath.dirname(record.executable),
              "resources/file-exchange/scient-file-publication",
            )
          : NodePath.join(NodePath.dirname(entry), "file-exchange/scient-file-publication"));
      NodeAssert.equal(
        record.helper,
        expected,
        "Overleaf used a helper outside the installed artifact",
      );
    }
  };
  try {
    run("connect");
    run("restart");
    if (helper) {
      const before = NodeFS.readFileSync(NodePath.join(root, "workspace/paper/main.tex"));
      NodeFS.renameSync(helper, `${helper}.qualification-held`);
      try {
        run("refuse");
      } finally {
        NodeFS.renameSync(`${helper}.qualification-held`, helper);
      }
      NodeAssert.deepEqual(
        NodeFS.readFileSync(NodePath.join(root, "workspace/paper/main.tex")),
        before,
      );
    }
    console.log(
      "Installed Overleaf: connect, native apply, bidirectional Git sync and process restart passed.",
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
