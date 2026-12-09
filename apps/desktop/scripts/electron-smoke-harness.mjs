// Shared parts of the real-Electron smoke scripts, which Node starts and which rerun themselves
// under the repository's Electron.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const require = NodeModule.createRequire(import.meta.url);

/**
 * Runs the script at `scriptUrl` under Electron with a disposable state directory named in
 * `stateEnv` (plus `environment`), removes the directory once Electron exits, and exits with its
 * status.
 */
export function relaunchUnderElectron({ scriptUrl, stateEnv, tempPrefix, timeoutMs, environment }) {
  const state = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), tempPrefix));
  const childEnvironment = { ...process.env, [stateEnv]: state, ...environment };
  delete childEnvironment.ELECTRON_RUN_AS_NODE;
  // Use the dependency runtime, never the Scient launcher or a user's app. GitHub's Linux runner
  // does not support Electron's OS sandbox; the flag is limited to this disposable process.
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone regression harness has no Effect runtime.
  const args = NodeOS.platform() === "linux" && process.env.CI ? ["--no-sandbox"] : [];
  let result;
  try {
    result = NodeChildProcess.spawnSync(
      require("electron"),
      [...args, NodeURL.fileURLToPath(scriptUrl)],
      { env: childEnvironment, stdio: "inherit", timeout: timeoutMs, killSignal: "SIGTERM" },
    );
  } finally {
    // Electron and Vite keep files open inside userData while the child is
    // alive. The parent owns cleanup so removal begins only after child exit.
    NodeFS.rmSync(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

export async function withTimeout(promise, timeoutMs, describeTimeout) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(describeTimeout())), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
