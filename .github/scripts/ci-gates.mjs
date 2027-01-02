// SCIENT-FORK:START — runs the change gates of `Changes` at the same time; every test job waits
// for them. A gate detects only after its own tests pass, and one gate's failure stops no other.
// Writes `<gate>_<output>=<value>` for each gate that succeeded. A missing output runs the lanes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const scripts = import.meta.dirname;
// `advisory`: a failure leaves its lanes running but does not fail Changes.
export const GATES = [
  {
    name: "compute",
    title: "Compute",
    test: "compute-ci-gate.test.mjs",
    detect: ["compute-ci-gate.mjs", "detect"],
  },
  {
    name: "packaging",
    title: "Desktop packaging",
    test: "windows-packaging-ci-gate.test.mjs",
    detect: ["windows-packaging-ci-gate.mjs", "detect"],
  },
  {
    name: "windows_overleaf",
    title: "Overleaf Windows",
    test: "overleaf-windows-ci-gate.test.mjs",
    detect: ["overleaf-windows-ci-gate.mjs", "detect"],
  },
  {
    name: "macos_overleaf",
    title: "Overleaf macOS",
    test: "overleaf-macos-ci-gate.test.mjs",
    detect: ["overleaf-macos-ci-gate.mjs"],
    events: ["pull_request"],
    advisory: true,
  },
  {
    name: "mobile_compiler",
    title: "Mobile React Compiler",
    test: "mobile-compiler-ci-gate.test.mjs",
    detect: ["mobile-compiler-ci-gate.mjs"],
    advisory: true,
  },
  {
    name: "notes",
    title: "Literal release catalog edit",
    detect: ["ci-release-notes.cjs"],
    events: ["pull_request", "merge_group"],
    advisory: true,
  },
];

function run(args, env) {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(process.execPath, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (text) => (log += text));
    child.on("error", (error) => resolve({ ok: false, log: String(error) }));
    child.on("close", (code) => resolve({ ok: code === 0, log }));
  });
}

/** Runs `gates` for one event. Returns each one's log, whether it succeeded, and its outputs. */
export async function runGates(gates, { env = process.env, directory = scripts } = {}) {
  const scratch = NodeFS.mkdtempSync(
    NodePath.join(env.RUNNER_TEMP ?? NodeOS.tmpdir(), "ci-gates-"),
  );
  try {
    return await Promise.all(
      gates
        .filter((gate) => !gate.events || gate.events.includes(env.GITHUB_EVENT_NAME))
        .map(async (gate) => {
          const output = NodePath.join(scratch, gate.name);
          NodeFS.writeFileSync(output, "");
          const tested = gate.test
            ? await run(["--test", NodePath.join(directory, gate.test)], env)
            : { ok: true, log: "" };
          if (!tested.ok) return { gate, ok: false, log: tested.log, outputs: [] };
          const [script, ...args] = gate.detect;
          const detected = await run([NodePath.join(directory, script), ...args], {
            ...env,
            GITHUB_OUTPUT: output,
          });
          const outputs = detected.ok
            ? NodeFS.readFileSync(output, "utf8").split("\n").filter(Boolean)
            : [];
          // The tests' log matters only when they fail.
          return { gate, ok: detected.ok, log: detected.log, outputs };
        }),
    );
  } finally {
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  for (const { gate, ok, log, outputs } of await runGates(GATES)) {
    console.log(`::group::${gate.title}${ok ? "" : " (failed)"}`);
    console.log(log.trim());
    console.log("::endgroup::");
    if (!ok)
      console.log(
        `::${gate.advisory ? "warning" : "error"}::The ${gate.title} gate failed; its lanes run.`,
      );
    NodeFS.appendFileSync(
      process.env.GITHUB_OUTPUT,
      outputs.map((line) => `${gate.name}_${line}\n`).join(""),
    );
    if (!ok && !gate.advisory) process.exitCode = 1;
  }
}
// SCIENT-FORK:END
