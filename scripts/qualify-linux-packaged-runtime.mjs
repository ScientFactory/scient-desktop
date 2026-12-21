import { qualifyPackagedSpeech } from "./qualify-packaged-speech.mjs";
import { qualifyPackagedOverleaf } from "./qualify-overleaf-packaged.mjs";
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { extractFile, listPackage, statFile } from "@electron/asar";
import { runDesktopSmokeWithOutputFiles } from "../apps/desktop/scripts/smoke-test.mjs";

const runtimeFiles = [
  "resource-monitor/scient-resource-monitor",
  "synctex-runtime/synctex",
  "kde-capture/scient-kde-snap-shot",
  "hyprland-capture/scient-hyprland-snap-shot",
];
const stagingPrefix = "apps/desktop/prod-resources/";
const runtimeDirectories = runtimeFiles.map((file) => file.split("/")[0]);
const iconMember = `${stagingPrefix}icon.png`;
const digest = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const members = (archive) => listPackage(archive).map((name) => name.replace(/^\//, ""));
const isDuplicate = (name) =>
  runtimeDirectories.some(
    (dir) => name === `${stagingPrefix}${dir}` || name.startsWith(`${stagingPrefix}${dir}/`),
  );

/** Inspect the extracted AppImage rather than the checkout or linux-unpacked stage. */
export function inspectLinuxPayload(root) {
  const resources = NodePath.join(root, "resources");
  const archive = NodePath.join(resources, "app.asar");
  const entries = members(archive);
  NodeAssert.deepEqual(
    entries.filter(isDuplicate),
    [],
    "Duplicate runtime staging trees in app.asar",
  );
  NodeAssert.deepEqual(
    entries.filter((name) => name.endsWith(".map")),
    [],
    "Source maps in app.asar",
  );
  NodeAssert.ok(entries.includes(iconMember), "Archived Linux registration icon is required");
  NodeAssert.equal(
    extractFile(archive, iconMember).subarray(0, 8).toString("hex"),
    "89504e470d0a1a0a",
  );
  for (const file of runtimeFiles) {
    const stat = NodeFS.statSync(NodePath.join(resources, file));
    NodeAssert.ok(
      stat.isFile() && stat.size > 0,
      `Required external binary is missing or empty: ${file}`,
    );
    NodeAssert.ok(stat.mode & 0o111, `Required external binary is not executable: ${file}`);
  }
  for (const dir of ["synctex-runtime"]) {
    NodeAssert.ok(
      NodeFS.readdirSync(NodePath.join(resources, dir)).some((name) =>
        /license|copying/i.test(name),
      ),
      `${dir} license is required`,
    );
    NodeAssert.ok(
      NodeFS.readdirSync(NodePath.join(resources, dir)).some((name) => name.endsWith(".json")),
      `${dir} provenance is required`,
    );
  }
  return { resources, archive, entries };
}

/** Same-stage AppImages differ only in the explicitly restored ASAR trees. */
export function compareLinuxPayloads(cleanRoot, baselineRoot) {
  const clean = inspectLinuxPayload(cleanRoot);
  const baselineArchive = NodePath.join(baselineRoot, "resources/app.asar");
  const baselineEntries = members(baselineArchive);
  NodeAssert.deepEqual(
    baselineEntries.filter((name) => !isDuplicate(name)).sort(),
    [...clean.entries].sort(),
  );
  let restoredBytes = 0;
  for (const name of clean.entries) {
    // listPackage includes directories. Only leaves have byte content.
    if (statFile(clean.archive, name).files) continue;
    NodeAssert.equal(
      digest(extractFile(clean.archive, name)),
      digest(extractFile(baselineArchive, name)),
      `Retained ASAR bytes changed: ${name}`,
    );
  }
  for (const dir of runtimeDirectories) {
    const source = NodePath.join(clean.resources, dir);
    for (const file of NodeFS.readdirSync(source, { recursive: true })) {
      const path = NodePath.join(source, file);
      const stat = NodeFS.statSync(path);
      if (!stat.isFile()) continue;
      const member = `${stagingPrefix}${dir}/${file}`;
      NodeAssert.ok(baselineEntries.includes(member), `Baseline did not restore ${member}`);
      NodeAssert.equal(
        digest(extractFile(baselineArchive, member)),
        digest(NodeFS.readFileSync(path)),
        `Baseline staging bytes changed: ${member}`,
      );
      restoredBytes += stat.size;
    }
  }
  // The external runtime owners, other resources, and executable modes must be identical.
  const resourceFiles = NodeFS.readdirSync(clean.resources, { recursive: true }).filter(
    (name) => name !== "app.asar",
  );
  NodeAssert.deepEqual(
    NodeFS.readdirSync(NodePath.join(baselineRoot, "resources"), { recursive: true })
      .filter((name) => name !== "app.asar")
      .sort(),
    [...resourceFiles].sort(),
  );
  for (const file of resourceFiles) {
    const path = NodePath.join(clean.resources, file);
    const stat = NodeFS.statSync(path);
    if (!stat.isFile()) continue;
    const baselinePath = NodePath.join(baselineRoot, "resources", file);
    // V8 writes compile-cache entries at packaging time and their bytes are not reproducible;
    // both builds must still hold the same non-empty entries (the listing above).
    if (file.startsWith(`server-compile-cache${NodePath.sep}`)) {
      NodeAssert.ok(stat.size > 0, `Empty server compile-cache entry: ${file}`);
    } else {
      NodeAssert.equal(
        digest(NodeFS.readFileSync(path)),
        digest(NodeFS.readFileSync(baselinePath)),
        `External bytes changed: ${file}`,
      );
    }
    NodeAssert.equal(
      stat.mode & 0o777,
      NodeFS.statSync(baselinePath).mode & 0o777,
      `External mode changed: ${file}`,
    );
  }
  return { restoredBytes, retainedArchiveBytesVerified: true, externalBytesAndModesVerified: true };
}

const readLink = (path) => {
  try {
    return NodeFS.readlinkSync(path);
  } catch {
    return undefined;
  }
};

/**
 * Running processes other than this one, from /proc. Exited processes, zombies included, have no
 * readable executable and are left out.
 */
export function listLinuxProcesses() {
  return NodeFS.readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .filter((pid) => pid !== process.pid)
    .flatMap((pid) => {
      const exe = readLink(`/proc/${pid}/exe`);
      if (exe === undefined) return [];
      let cmdline = "";
      try {
        cmdline = NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim();
      } catch {}
      return [{ pid, exe, cmdline }];
    });
}

/** Of `processes`, those with one of `paths` open, as stdout or stderr or otherwise. */
export function linuxProcessesHolding(processes, paths) {
  const held = new Set(paths);
  return processes.filter(({ pid }) => {
    let fds;
    try {
      fds = NodeFS.readdirSync(`/proc/${pid}/fd`);
    } catch {
      return false;
    }
    return fds.some((fd) => held.has(readLink(`/proc/${pid}/fd/${fd}`)));
  });
}

/** Static helpers have no interpreter/needed libraries; dynamic helpers must resolve every dependency. */
export function verifyLinuxRuntimeLinkage(file, run) {
  const metadata = run("readelf", ["--file-header", "--program-headers", "--dynamic", file]);
  NodeAssert.equal(metadata.status, 0, `Invalid runtime ELF ${file}: ${metadata.stderr}`);
  NodeAssert.match(metadata.stdout, /Class:\s+ELF64/, `Wrong ELF class: ${file}`);
  NodeAssert.match(metadata.stdout, /Machine:.*X86-64/i, `Wrong target architecture: ${file}`);
  NodeAssert.match(metadata.stdout, /Type:\s+(EXEC|DYN)\b/, `Not an executable ELF: ${file}`);
  if (/\bINTERP\b/.test(metadata.stdout)) {
    const linked = run("ldd", [file]);
    NodeAssert.equal(
      linked.status,
      0,
      `Dependency inspection failed for ${file}: ${linked.stderr}`,
    );
    NodeAssert.doesNotMatch(linked.stdout, /not found/, `Missing dynamic library: ${file}`);
    return "dynamic";
  }
  NodeAssert.doesNotMatch(
    metadata.stdout,
    /\(NEEDED\)/,
    `ELF needs libraries but has no interpreter: ${file}`,
  );
  return "static";
}

async function qualify() {
  // eslint-disable-next-line t3code/no-global-process-runtime -- Standalone target-host qualification, not application runtime policy.
  NodeAssert.equal(process.platform, "linux", "Run on the target Linux host");
  const [image, root, reportPath, baselineImage, baselineRoot] = process.argv
    .slice(2)
    .map((value) => NodePath.resolve(value));
  NodeAssert.ok(
    image && root && reportPath && baselineImage && baselineRoot,
    "Pass AppImage, extracted root, report, baseline AppImage and extracted baseline root",
  );
  const { resources, archive } = inspectLinuxPayload(root);
  // The probe cannot run through the AppImage file itself: its AppRun prepends
  // --no-sandbox, which Electron-as-Node rejects before the probe's --eval.
  qualifyPackagedOverleaf({
    executable: NodePath.join(root, "scient"),
    electron: true,
    entry: NodePath.join(archive, "apps/server/dist/overleaf-packaging-probe.mjs"),
    helper: NodePath.join(resources, "file-exchange/scient-file-publication"),
  });
  qualifyPackagedSpeech(NodePath.join(root, "scient"), resources);
  const profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-linux-qualification-"));
  const env = {
    ...process.env,
    SCIENT_NEXT_HOME: NodePath.join(profile, "state"),
    XDG_CONFIG_HOME: NodePath.join(profile, "config"),
    XDG_DATA_HOME: NodePath.join(profile, "data"),
    XDG_CACHE_HOME: NodePath.join(profile, "cache"),
    XDG_RUNTIME_DIR: NodePath.join(profile, "runtime"),
    XDG_CURRENT_DESKTOP: "",
    T3CODE_DISABLE_AUTO_UPDATE: "true",
    ELECTRON_ENABLE_LOGGING: "1",
    APPIMAGE: image,
    APPDIR: root,
    LC_ALL: "C",
  };
  for (const key of [
    "ELECTRON_RUN_AS_NODE",
    "ELECTRON_NO_ASAR",
    "NODE_OPTIONS",
    "NODE_PATH",
    "VITE_DEV_SERVER_URL",
    "HYPRLAND_INSTANCE_SIGNATURE",
  ])
    delete env[key];
  NodeFS.mkdirSync(env.XDG_RUNTIME_DIR, { mode: 0o700 });
  const run = (file, args, options = {}) => {
    const result = NodeChildProcess.spawnSync(file, args, {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 16 * 1024 * 1024,
      ...options,
    });
    NodeAssert.equal(result.error, undefined, result.error?.message);
    return result;
  };
  const binary = (file) => NodePath.join(resources, file);
  try {
    const runtimeLinkage = {};
    for (const file of runtimeFiles) {
      runtimeLinkage[file] = verifyLinuxRuntimeLinkage(binary(file), run);
    }
    const synctex = run(binary("synctex-runtime/synctex"), ["help"]);
    NodeAssert.equal(synctex.status, 0, synctex.stderr);
    NodeAssert.match(synctex.stdout + synctex.stderr, /SyncTeX/i);
    const monitor = run(binary("resource-monitor/scient-resource-monitor"), [], {
      input:
        [
          {
            version: 3,
            type: "configure",
            rootPid: process.pid,
            sampleIntervalMs: 0,
            externalProcesses: [],
          },
          { version: 3, type: "sampleNow", requestId: "qualification" },
          { version: 3, type: "shutdown" },
        ]
          .map((command) => JSON.stringify(command))
          .join("\n") + "\n",
    });
    NodeAssert.equal(monitor.status, 0, monitor.stderr);
    const events = monitor.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    NodeAssert.ok(
      events.some(
        (event) => event.type === "hello" && event.platform === "linux" && event.version === 3,
      ),
    );
    const sample = events.find((event) => event.requestId === "qualification");
    NodeAssert.ok(
      sample?.processes.some((entry) => entry.pid === process.pid),
      "Resource monitor must sample this synthetic process",
    );
    NodeAssert.ok(!events.some((event) => event.type === "error"), monitor.stdout);
    const kde = run(binary("kde-capture/scient-kde-snap-shot"), ["qualification-invalid-command"]);
    NodeAssert.equal(kde.status, 1);
    NodeAssert.match(kde.stderr, /Expected check, capture/);
    const hyprland = run(binary("hyprland-capture/scient-hyprland-snap-shot"), ["check"]);
    NodeAssert.equal(hyprland.status, 1);
    NodeAssert.match(hyprland.stderr, /requires a native Hyprland session/);
    // The app's own processes run from the package: main, zygotes, renderers, GPU, utility,
    // backend, recovery worker and native helpers. Only those whose executable this process can
    // read are seen. Ones already running are not this launch's.
    const packagePrefix = `${NodeFS.realpathSync(root)}${NodePath.sep}`;
    const appProcesses = (processes) =>
      processes.filter(({ exe }) => exe.startsWith(packagePrefix));
    const running = appProcesses(listLinuxProcesses());
    if (running.length > 0)
      console.log(`Package processes running before the launch: ${JSON.stringify(running)}`);
    const earlier = new Set(running.map(({ pid }) => pid));
    // Output goes to files: a pipe waits for the last process that inherited it, which may be
    // a helper outside the app, and cannot say which one. The scan waits until the app's
    // processes and every holder of the output are gone, so their last output is in it.
    const outputDirectory = NodePath.join(profile, "launch-output");
    const outputFiles = () =>
      ["stdout.log", "stderr.log"].map((name) =>
        NodeFS.realpathSync(NodePath.join(outputDirectory, name)),
      );
    let leftover = { app: [], others: [] };
    const smoke = await runDesktopSmokeWithOutputFiles({
      executable: NodePath.join(root, "scient"),
      args: ["--no-sandbox"],
      cwd: root,
      env,
      outputDirectory,
      beforeScan: async () => {
        const deadline = Date.now() + 15_000;
        for (;;) {
          const processes = listLinuxProcesses().filter(({ pid }) => !earlier.has(pid));
          const app = appProcesses(processes);
          const others = linuxProcessesHolding(processes, outputFiles()).filter(
            ({ exe }) => !exe.startsWith(packagePrefix),
          );
          leftover = { app, others };
          if ((app.length === 0 && others.length === 0) || Date.now() >= deadline) return;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      },
    });
    NodeFS.writeFileSync(`${reportPath}.launch.log`, smoke.output);
    const describeSmoke = JSON.stringify({
      code: smoke.code,
      signal: smoke.signal,
      shutdownRequested: smoke.shutdownRequested,
      forcedKill: smoke.forcedKill,
      error: smoke.error,
      failures: smoke.failures,
      leftover,
    });
    NodeAssert.ok(
      smoke.passed,
      `Packaged desktop launch/shutdown failed: ${describeSmoke}\n${smoke.output}`,
    );
    NodeAssert.deepEqual(
      leftover.app,
      [],
      `The app's processes must end after it quits: ${describeSmoke}\n${smoke.output}`,
    );
    // Helpers outside the package may finish in their own time; name them for diagnosis.
    if (leftover.others.length > 0)
      console.log(
        `Still holding the launch output after the shutdown wait: ${JSON.stringify(leftover.others)}`,
      );
    const icon = NodePath.join(env.XDG_DATA_HOME, "icons/scient.desktop.png");
    NodeAssert.equal(
      digest(NodeFS.readFileSync(icon)),
      digest(extractFile(archive, iconMember)),
      "Registration must consume the archived icon",
    );
    const entry = NodeFS.readFileSync(
      NodePath.join(env.XDG_DATA_HOME, "applications/scient.desktop"),
      "utf8",
    );
    // The entry runs the URL handler script, which launches the AppImage.
    const handler = NodePath.join(env.XDG_DATA_HOME, "scient/open-url");
    NodeAssert.ok(entry.includes(handler), "Registration must launch the URL handler");
    NodeAssert.ok(
      NodeFS.readFileSync(handler, "utf8").includes(image),
      "The URL handler must launch the AppImage",
    );
    NodeAssert.match(entry, /x-scheme-handler\/scient/);
    const comparison = compareLinuxPayloads(root, baselineRoot);
    const cleanBytes = NodeFS.statSync(image).size;
    const baselineBytes = NodeFS.statSync(baselineImage).size;
    NodeAssert.ok(
      baselineBytes > cleanBytes,
      "Same-stage baseline must establish a compressed saving",
    );
    const report = {
      sourceSha: process.env.GITHUB_SHA ?? null,
      prHeadSha: process.env.QUALIFICATION_PR_HEAD ?? null,
      platform: "linux-x64",
      imageSha256: digest(NodeFS.readFileSync(image)),
      cleanAppImageBytes: cleanBytes,
      baselineAppImageBytes: baselineBytes,
      compressedSavingBytes: baselineBytes - cleanBytes,
      runtimeLinkage,
      ...comparison,
      passed: [
        "extracted archive/resources",
        "dynamic library resolution",
        "SyncTeX CLI",
        "packaged speech worker",
        "resource monitor protocol/sample/shutdown",
        "capture helper execution/session rejection",
        "desktop survival/shutdown",
        "archived icon registration",
      ],
      limitations: [
        "Xvfb launch smoke does not establish renderer/backend readiness or visual acceptance",
        "Live KDE/Hyprland compositor capture, GPU inference and microphone capture require separate acceptance",
        "Unsigned CI artifacts are not release or updater qualification",
      ],
    };
    NodeFS.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    NodeFS.rmSync(profile, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href)
  await qualify();
