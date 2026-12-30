import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { test, vi } from "vite-plus/test";
import {
  browserProcessId,
  createQualificationFeedHandler,
  devToolsActivePort,
  devToolsEndpoint,
  formatQualificationSummaryMarkdown,
  insertUnsavedEdit,
  isOwnedWindowsExecutablePath,
  launchInstalled,
  linuxMainCandidates,
  MIN_P95_SAMPLE_COUNT,
  observeMacRecovery,
  matchesWindowsProductVersion,
  payload,
  prepareMacUpdateCache,
  QUALIFICATION_SLA_TARGETS,
  qualifyTiming,
  requireGracefulQuit,
  requireMacDeferral,
  requireWindowsShutdown,
  resolveWindowsActiveExecutable,
  seedLargeSyntheticWorkspace,
  summarizeQualificationSamples,
  timingEvents,
  verifyCoordinatorSessionCleared,
  verifyHandoff,
  verifyMacUpdateTransfer,
} from "./qualify-desktop-update.mjs";

test("Windows window close needs a completed shutdown from that same Quit", () => {
  const quit = JSON.stringify({
    name: "desktop.lifecycle.beforeQuit",
    spanId: "quit",
    exit: { _tag: "Success" },
    events: [{ name: "before-quit received" }],
  });
  const shutdown = (parentSpanId, result) =>
    JSON.stringify({
      name: "desktop.lifecycle.requestShutdownAndWait",
      parentSpanId,
      exit: { _tag: result },
    });
  const complete = `${shutdown("quit", "Success")}\n${quit}\n`;
  requireWindowsShutdown(complete);
  NodeAssert.throws(() => requireWindowsShutdown(quit), /backend shutdown/);
  NodeAssert.throws(() => requireWindowsShutdown(shutdown("quit", "Success")), /before-quit/);
  for (const other of [shutdown("old", "Success"), shutdown("quit", "Failure")]) {
    NodeAssert.throws(() => requireWindowsShutdown(`${other}\n${quit}`), /backend shutdown/);
  }
  NodeAssert.throws(() =>
    requireWindowsShutdown(
      `${complete}{"name":"desktop main process exiting before shutdown completed"}`,
    ),
  );
});

test("recognizes the Windows revision suffix without accepting an old or different build", () => {
  for (const installed of ["0.0.215", "0.0.215.0", "0.0.215.0+build"]) {
    NodeAssert.equal(matchesWindowsProductVersion(installed, "0.0.215"), true);
  }
  for (const installed of ["0.0.214.0", "0.0.215.1", "0.0.215.0.0", "0.0.215-beta", ""]) {
    NodeAssert.equal(matchesWindowsProductVersion(installed, "0.0.215"), false);
  }
});

test("holds a late journal autosave until the unsaved edit is checked, then restores timers", async () => {
  const scheduled = [];
  const schedule = (callback, delay, ...args) => scheduled.push({ callback, delay, args });
  const save = () => {};
  const render = () => {};
  const page = {
    evaluate: async (fn) => fn(),
    keyboard: { insertText: async () => window.setTimeout(save, 500) },
  };
  vi.stubGlobal("window", { setTimeout: schedule });
  try {
    await insertUnsavedEdit(page, "first", async () => {
      // restoreJournal finishes with pending changes after keyboard.insertText has resolved.
      window.setTimeout(save, 500);
      window.setTimeout(render, 16, "frame");
    });
    NodeAssert.deepEqual(scheduled, [{ callback: render, delay: 16, args: ["frame"] }]);
    NodeAssert.equal(window.setTimeout, schedule);
    await insertUnsavedEdit(page, "during preparation");
    NodeAssert.equal(scheduled.length, 1);
    NodeAssert.equal(window.setTimeout, schedule);
    await NodeAssert.rejects(
      insertUnsavedEdit(page, "failed", async () => {
        throw new Error("editor disappeared");
      }),
      /editor disappeared/,
    );
    NodeAssert.equal(window.setTimeout, schedule);
    page.keyboard.insertText = async () => window.setTimeout(save, 600);
    await NodeAssert.rejects(insertUnsavedEdit(page, "changed debounce"), /did not arm/);
    NodeAssert.equal(window.setTimeout, schedule);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("only seeds a fresh updater cache named by the signed app", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-update-cache-"));
  try {
    const executable = NodePath.join(root, "Scient.app/Contents/MacOS/Scient");
    const resources = NodePath.resolve(executable, "../../Resources");
    NodeFS.mkdirSync(resources, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(resources, "app-update.yml"),
      "updaterCacheDirName: scient-updater",
    );
    const source = { filename: NodePath.join(root, "source.zip") };
    NodeFS.writeFileSync(source.filename, "source");
    NodeFS.writeFileSync(source.filename + ".blockmap", "sealed map");
    const cached = prepareMacUpdateCache(executable, source, "differential", root);
    NodeAssert.equal(NodeFS.readFileSync(cached, "utf8"), "source");
    NodeAssert.equal(
      NodeFS.readFileSync(NodePath.join(root, "scient-updater/current.blockmap"), "utf8"),
      "sealed map",
    );
    NodeAssert.throws(() => prepareMacUpdateCache(executable, source, "full", root), {
      code: "EEXIST",
    });
    // An empty-cache upgrade gets the named cache directory and nothing to reuse.
    const fresh = NodePath.join(root, "fresh");
    NodeFS.mkdirSync(fresh);
    const empty = prepareMacUpdateCache(executable, source, "full", fresh);
    NodeAssert.deepEqual(NodeFS.readdirSync(NodePath.dirname(empty)), []);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("proves range reuse separately from a full ZIP and rejects fallback or corrupt cached output", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-update-ranges-"));
  const filename = NodePath.join(root, "target.zip");
  const cachedZip = NodePath.join(root, "update.zip");
  const old = Buffer.from("OLD retained OLD");
  const bytes = Buffer.from("NEW retained NEW");
  const target = {
    filename,
    file: {
      url: "target.zip",
      size: bytes.length,
      sha512: NodeCrypto.createHash("sha512").update(bytes).digest("base64"),
    },
  };
  NodeFS.writeFileSync(filename, bytes);
  const requests = [];
  const server = NodeHttp.createServer(
    createQualificationFeedHandler(root, { value: false }, new Map(), {
      mode: "differential",
      target,
      requests,
    }),
  );
  try {
    await new Promise((resolve, reject) =>
      server.once("error", reject).listen(0, "127.0.0.1", resolve),
    );
    const url = `http://127.0.0.1:${server.address().port}/s3.amazonaws.com/target.zip`;
    for (const start of [0, 13]) {
      const response = await fetch(url, { headers: { range: `bytes=${start}-${start + 2}` } });
      NodeAssert.equal(response.status, 206);
      NodeAssert.equal(response.headers.get("content-range"), `bytes ${start}-${start + 2}/16`);
      Buffer.from(await response.arrayBuffer()).copy(old, start);
    }
    NodeFS.writeFileSync(cachedZip, old);
    const receipt = verifyMacUpdateTransfer("differential", target, cachedZip, requests);
    NodeAssert.equal(receipt.bytes, 6);
    NodeAssert.equal(receipt.requests, 2);
    NodeFS.writeFileSync(cachedZip, "corrupt");
    NodeAssert.throws(
      () => verifyMacUpdateTransfer("differential", target, cachedZip, requests),
      /exact target ZIP/,
    );
    const fallback = await fetch(url);
    NodeAssert.equal(fallback.status, 200);
    NodeFS.writeFileSync(cachedZip, Buffer.from(await fallback.arrayBuffer()));
    NodeAssert.throws(
      () => verifyMacUpdateTransfer("differential", target, cachedZip, requests),
      /without a full download/,
    );
    NodeAssert.equal(
      verifyMacUpdateTransfer("full", target, cachedZip, requests.slice(-1)).bytes,
      bytes.length,
    );
    // One range covering the whole ZIP is a full download in disguise: nothing was reused.
    const whole = await fetch(url, { headers: { range: "bytes=0-15" } });
    NodeAssert.equal(whole.status, 206);
    NodeAssert.equal(whole.headers.get("content-length"), "16");
    NodeAssert.equal(whole.headers.get("accept-ranges"), "bytes");
    await whole.arrayBuffer();
    NodeAssert.throws(
      () => verifyMacUpdateTransfer("differential", target, cachedZip, requests.slice(-1)),
      /without a full download: 206 0-15 16B/,
    );
    // Recorded transfers the HTTP client cannot produce on demand. The cached ZIP is exact.
    const sent = (status, start, end, extra) => ({
      status,
      start,
      end,
      bytes: end - start + 1,
      startedAt: 0,
      finishedAt: 1,
      ...extra,
    });
    for (const [mode, transfers, error] of [
      ["differential", [sent(206, 0, 2), sent(200, 13, 15)], /without a full download/],
      ["differential", [sent(206, 0, 2, { finishedAt: null })], /incomplete/],
      ["differential", [sent(206, 0, 2, { bytes: 2 })], /incomplete/],
      ["full", [sent(206, 0, 7), sent(206, 8, 15)], /complete target ZIP: 206 0-7 8B, 206 8-15/],
    ]) {
      NodeAssert.throws(
        () => verifyMacUpdateTransfer(mode, target, cachedZip, transfers),
        error,
        `${mode} ${JSON.stringify(transfers)}`,
      );
    }
    // Concurrent ranges can finish out of order.
    const overlapping = [
      sent(206, 13, 15, { startedAt: 0, finishedAt: 5 }),
      sent(206, 0, 2, { startedAt: 1, finishedAt: 3 }),
    ];
    NodeAssert.equal(
      verifyMacUpdateTransfer("differential", target, cachedZip, overlapping).elapsedMs,
      5,
    );
    const refused = requests.length;
    for (const range of ["bytes=0-1,4-5", "bytes=0-16", "bytes=5-2"]) {
      const invalid = await fetch(url, { headers: { range } });
      NodeAssert.equal(invalid.status, 416, range);
      NodeAssert.equal(invalid.headers.get("content-range"), "bytes */16");
      await invalid.arrayBuffer();
    }
    for (const method of ["HEAD", "POST"]) {
      const invalid = await fetch(url, { method });
      NodeAssert.equal(invalid.status, 405, method);
      NodeAssert.equal(invalid.headers.get("allow"), "GET");
      await invalid.arrayBuffer();
    }
    NodeAssert.deepEqual(
      requests.slice(refused).map((r) => r.status),
      [416, 416, 416, 405, 405],
    );
    // A refused range followed by a full fallback names both in the failure.
    NodeAssert.throws(
      () =>
        verifyMacUpdateTransfer("differential", target, cachedZip, [
          requests[refused],
          sent(200, 0, 15),
        ]),
      /incomplete target ZIP transfer cannot qualify: 416 - 0B, 200 0-15 16B$/,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    NodeFS.rmSync(root, { force: true, recursive: true });
  }
});

const sourceSha = "a".repeat(40);
const identity = { attemptId: "attempt-1", fromVersion: "0.0.1", targetVersion: "0.0.2" };
const launch = { launchId: "launch-2", processId: 123 };
const usable = { projectControlsVisible: true, composerUsable: true, windowUnlocked: true };
function receipts() {
  return [
    { ...identity, event: "confirmed" },
    { ...identity, event: "shutdown-started", elapsedMs: 20 },
    { ...identity, event: "native-handoff", elapsedMs: 30 },
    { ...identity, ...launch, event: "launched", confirmToLaunchMs: 40, handoffToLaunchMs: 10 },
    { ...identity, ...launch, event: "backend-ready", launchToBackendMs: 12 },
    {
      ...identity,
      ...launch,
      ...usable,
      event: "workspace-ready",
      projectRestored: true,
      confirmToReadyMs: 60,
      launchToReadyMs: 20,
    },
    { ...identity, ...launch, ...usable, event: "workspace-settled", settledAfterReadyMs: 1_004 },
  ];
}
const qualify = (events) => qualifyTiming(events, "0.0.1", "0.0.2");
const named = (events, name) => events.find((event) => event.event === name);

test("only an unconfirmed native Quit with its matching unspent download can try launch recovery", () => {
  const consent = { ...identity, event: "confirmed" };
  const deferred = { ...identity, event: "abandoned", reason: "native-unconfirmed" };
  const ready = { version: identity.targetVersion };
  const check = (events, record = ready) =>
    requireMacDeferral(events, record, identity.fromVersion, identity.targetVersion);
  NodeAssert.equal(check([consent, deferred]), identity.attemptId);
  for (const events of [
    [],
    [deferred],
    [consent, { ...deferred, reason: "install-failed" }],
    [consent, { ...deferred, reason: "install-cancelled" }],
    [consent, { ...deferred, targetVersion: "0.0.3" }],
    [consent, { ...deferred, attemptId: "another" }],
    [consent, deferred, { ...identity, event: "native-handoff" }],
  ])
    NodeAssert.throws(() => check(events));
  NodeAssert.throws(() => check([consent, deferred], { version: "0.0.3" }));
  NodeAssert.throws(() => check([consent, deferred], { ...ready, launchAttempted: true }));
});

test("Mac recovery tracks the native PID before validating readiness and reports incomplete restarts", async () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mac-recovery-"));
  const trace = NodePath.join(root, "desktop.trace.ndjson");
  const pids = [];
  const observe = (rows) => {
    const quit = { ...identity, attemptId: "quit", event: "abandoned" };
    const events = [quit, ...rows].map((row) => ({
      name: "restart timing",
      attributes: { component: "desktop-restart", ...row },
    }));
    NodeFS.writeFileSync(trace, JSON.stringify({ events }));
    return observeMacRecovery(
      trace,
      {
        quitId: "quit",
        from: identity.fromVersion,
        to: identity.targetVersion,
        onLaunch: (pid) => pids.push(pid),
        signal: new AbortController().signal,
      },
      10,
    );
  };
  try {
    await NodeAssert.rejects(
      observe([receipts()[0], { ...identity, event: "abandoned" }]),
      /Restart attempt was abandoned/,
    );
    NodeAssert.deepEqual(pids, []);
    await NodeAssert.rejects(observe(receipts().slice(0, -1)), /workspace-settled/);
    NodeAssert.deepEqual(pids, [launch.processId]);
    const unusable = receipts();
    named(unusable, "workspace-ready").composerUsable = false;
    await NodeAssert.rejects(observe(unusable), /composerUsable/);
    NodeAssert.deepEqual(pids, [launch.processId, launch.processId]);
    NodeAssert.deepEqual(await observe(receipts()), qualify(receipts()));
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("propagates preparedForRestart and clickToAckMs and evaluates SLA median/p95/ack targets", () => {
  const preparedEvents = receipts();
  preparedEvents[0] = { ...preparedEvents[0], preparedForRestart: true, clickToAckMs: 14 };
  named(preparedEvents, "workspace-ready").preparedForRestart = true;
  named(preparedEvents, "workspace-ready").clickToAckMs = 14;
  const timed = qualify(preparedEvents);
  NodeAssert.equal(timed.preparedForRestart, true);
  NodeAssert.equal(timed.clickToAckMs, 14);

  // Fewer than MIN_P95_SAMPLE_COUNT samples must NOT claim p95 SLA pass.
  const smallSummary = summarizeQualificationSamples(
    [
      { confirmToReadyMs: 3_200, clickToAckMs: 18, preparedForRestart: true },
      { confirmToReadyMs: 4_100, clickToAckMs: 24, preparedForRestart: true },
      { confirmToReadyMs: 7_800, clickToAckMs: 42, preparedForRestart: true },
      // Cold sample mixed into input must be isolated from prepared median/p95!
      { confirmToReadyMs: 48_000, clickToAckMs: 55, preparedForRestart: false },
    ],
    "mac-fast-recent",
  );
  NodeAssert.equal(smallSummary.prepared.count, 3);
  NodeAssert.equal(smallSummary.cold.count, 1);
  NodeAssert.equal(smallSummary.medianConfirmToReadyMs, 4_100);
  NodeAssert.equal(smallSummary.p95Qualified, false);
  NodeAssert.equal(smallSummary.p95ConfirmToReadyMs, null);
  NodeAssert.equal(smallSummary.withinMedianTarget, true);
  NodeAssert.equal(smallSummary.withinP95Target, false);
  NodeAssert.equal(smallSummary.withinAckTarget, true);

  // Adequate (>=20) prepared samples qualify p95 accurately.
  const twentyPrepared = Array.from({ length: MIN_P95_SAMPLE_COUNT }, (_, idx) => ({
    confirmToReadyMs: 2_500 + idx * 200,
    clickToAckMs: 20 + idx,
    preparedForRestart: true,
  }));
  const fullSummary = summarizeQualificationSamples(twentyPrepared, "mac-fast-recent");
  NodeAssert.equal(fullSummary.p95Qualified, true);
  NodeAssert.equal(fullSummary.medianConfirmToReadyMs, 4_400);
  NodeAssert.equal(fullSummary.withinMedianTarget, true);
  NodeAssert.equal(fullSummary.withinP95Target, true);
  NodeAssert.equal(fullSummary.withinAckTarget, true);

  const atLimit = summarizeQualificationSamples(
    [4_999, 5_001].map((confirmToReadyMs) => ({
      confirmToReadyMs,
      clickToAckMs: 100,
      preparedForRestart: true,
    })),
    "mac-fast-recent",
  );
  NodeAssert.equal(atLimit.medianConfirmToReadyMs, 5_000);
  NodeAssert.equal(atLimit.withinMedianTarget, false);
  NodeAssert.equal(atLimit.withinAckTarget, true);

  // Missing clickToAckMs MUST fail withinAckTarget!
  const missingAck = summarizeQualificationSamples(
    [{ confirmToReadyMs: 4_000, preparedForRestart: true }],
    "mac-apple-silicon",
  );
  NodeAssert.equal(missingAck.missingAckCount, 1);
  NodeAssert.equal(missingAck.withinAckTarget, false);

  NodeAssert.equal(QUALIFICATION_SLA_TARGETS["mac-apple-silicon"].medianMs, 10_000);
  NodeAssert.equal(QUALIFICATION_SLA_TARGETS["win-ordinary"].medianMs, 10_000);

  const failing = summarizeQualificationSamples(
    [{ confirmToReadyMs: 35_000, clickToAckMs: 140, preparedForRestart: false }],
    "mac-apple-silicon",
  );
  NodeAssert.equal(failing.withinMedianTarget, false);
  NodeAssert.equal(failing.withinP95Target, false);
  NodeAssert.equal(failing.withinAckTarget, false);

  const markdown = formatQualificationSummaryMarkdown([
    {
      platform: "darwin",
      arch: "arm64",
      confirmToReadyMs: 4_500,
      clickToAckMs: 25,
      preparedForRestart: true,
    },
    {
      platform: "darwin",
      arch: "arm64",
      confirmToReadyMs: 42_000,
      clickToAckMs: 30,
      preparedForRestart: false,
    },
  ]);
  NodeAssert.match(markdown, /\| mac-apple-silicon \| prepared \| 1 \|/);
  NodeAssert.match(markdown, /\| mac-apple-silicon \| cold\/fallback \| 1 \|/);
  NodeAssert.match(markdown, /insufficient \(1\/20\)/);
});

test("seeds realistic synthetic large workspaces, resolves Windows versioned layout, and verifies cleared sessions", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-qualify-helpers-"));
  try {
    const seeded = seedLargeSyntheticWorkspace(NodePath.join(root, "proj"), {
      fileCount: 24,
      bytesPerFile: 8 * 1024,
      baseDir: root,
    });
    NodeAssert.equal(seeded.fileCount, 24);
    NodeAssert.ok(seeded.totalBytes > 24 * 4 * 1024);
    NodeAssert.ok(NodeFS.existsSync(NodePath.join(root, "proj", "datasets", "raw")));
    NodeAssert.ok(NodeFS.existsSync(NodePath.join(root, "userdata", "synthetic-attachments")));

    // Windows versioned layout resolution vs flat fallback.
    const winInstall = NodePath.join(root, "win-install");
    const topExe = NodePath.join(winInstall, "Scient.exe");
    const versionedExe = NodePath.join(winInstall, "releases", "app-0.6.25", "Scient.exe");
    NodeFS.mkdirSync(NodePath.dirname(versionedExe), { recursive: true });
    NodeFS.writeFileSync(topExe, "launcher");
    NodeFS.writeFileSync(versionedExe, "electron");
    NodeAssert.equal(resolveWindowsActiveExecutable(topExe).versioned, false);
    NodeFS.writeFileSync(
      NodePath.join(winInstall, "current.json"),
      JSON.stringify({ schemaVersion: 1, activeVersion: "0.6.25" }),
    );
    const resolved = resolveWindowsActiveExecutable(topExe);
    NodeAssert.equal(resolved.versioned, true);
    NodeAssert.equal(resolved.activeVersion, "0.6.25");
    NodeAssert.equal(resolved.executable, versionedExe);
    NodeAssert.equal(isOwnedWindowsExecutablePath(versionedExe, topExe), true);
    NodeAssert.equal(isOwnedWindowsExecutablePath(topExe, topExe), true);
    NodeAssert.equal(
      isOwnedWindowsExecutablePath(NodePath.join(root, "other", "Scient.exe"), topExe),
      false,
    );

    verifyCoordinatorSessionCleared(root);
    const runtimeDir = NodePath.join(root, "runtime");
    NodeFS.mkdirSync(runtimeDir, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(runtimeDir, "desktop-update-session.json"), "{}\n");
    NodeAssert.throws(() => verifyCoordinatorSessionCleared(root), /not cleared/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("reports preparation, shutdown and genuinely usable workspace separately", () => {
  NodeAssert.deepEqual(qualify(receipts()), {
    attemptId: "attempt-1",
    processId: 123,
    preparationAndSaveMs: 20,
    shutdownMs: 10,
    handoffToLaunchMs: 10,
    launchToBackendMs: 12,
    launchToReadyMs: 20,
    confirmToReadyMs: 60,
    settledAfterReadyMs: 1_004,
  });
});

test("does not qualify a launch or a rendered window as a usable workspace", () => {
  NodeAssert.throws(
    () => qualify(receipts().filter((event) => event.event !== "workspace-ready")),
    /workspace-ready/,
  );
  const events = receipts();
  named(events, "workspace-ready").projectRestored = false;
  NodeAssert.throws(() => qualify(events), /project.*restored/i);
});

test("requires the relaunched process itself to show the project and take input, then and settled", () => {
  NodeAssert.throws(
    () => qualify(receipts().filter((event) => event.event !== "workspace-settled")),
    /workspace-settled/,
  );
  for (const name of ["workspace-ready", "workspace-settled"])
    for (const field of Object.keys(usable)) {
      const locked = receipts();
      named(locked, name)[field] = false;
      NodeAssert.throws(() => qualify(locked), new RegExp(`${name} needs ${field}`));
      // A target that predates the observation records nothing, which is not a pass.
      const unobserved = receipts();
      delete named(unobserved, name)[field];
      NodeAssert.throws(() => qualify(unobserved), new RegExp(`${name} needs ${field}`));
    }
});

test("rejects readiness from another launch, another process, or a mismatched version", () => {
  for (const name of ["workspace-ready", "workspace-settled"])
    for (const change of [
      { launchId: "unrelated-launch" },
      { processId: 456 },
      { targetVersion: "0.0.3" },
    ]) {
      const events = receipts();
      Object.assign(named(events, name), change);
      NodeAssert.throws(() => qualify(events));
    }
});

test("rejects duplicate relaunch readiness and abandoned attempts", () => {
  const duplicate = receipts();
  duplicate.push({ ...named(duplicate, "workspace-ready") });
  NodeAssert.throws(() => qualify(duplicate), /Exactly one workspace-ready/);
  NodeAssert.throws(
    () => qualify([...receipts(), { ...identity, event: "abandoned" }]),
    /abandoned/,
  );
});

test("rejects missing measurements and readiness predating the backend", () => {
  const missing = receipts();
  delete named(missing, "workspace-ready").confirmToReadyMs;
  NodeAssert.throws(() => qualify(missing), /confirmToReadyMs/);
  const early = receipts();
  named(early, "workspace-ready").launchToReadyMs = 1;
  NodeAssert.throws(() => qualify(early), /preceded/);
});

test("reads only the actual structured restart log events and tolerates an incomplete final write", () => {
  const fields = { ...identity, event: "confirmed", component: "desktop-restart" };
  const text =
    JSON.stringify({
      events: [
        { name: "restart timing", attributes: fields },
        { name: "unrelated event", attributes: fields },
      ],
    }) + '\n{"events":';
  NodeAssert.deepEqual(timingEvents(text), [fields]);
});

function candidate() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-update-evidence-test-"));
  const bytes = Buffer.from("immutable synthetic artifact");
  NodeFS.writeFileSync(NodePath.join(root, "payload.zip"), bytes);
  NodeFS.writeFileSync(
    NodePath.join(root, "scient-release-handoff.json"),
    JSON.stringify({
      schemaVersion: 1,
      product: "Scient",
      source: { repository: "ScientFactory/scient-desktop", commit: sourceSha },
      assets: [
        {
          name: "payload.zip",
          size: bytes.length,
          sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
        },
      ],
    }),
  );
  return root;
}

test("refuses altered candidate bytes and a source commit different from the attestation", () => {
  const root = candidate();
  try {
    NodeAssert.equal(verifyHandoff(root, sourceSha).source.commit, sourceSha);
    NodeAssert.throws(() => verifyHandoff(root, "b".repeat(40)), /requested source commit/);
    NodeFS.writeFileSync(NodePath.join(root, "payload.zip"), "altered immutable artifact!!");
    NodeAssert.throws(() => verifyHandoff(root, sourceSha));
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("refuses unsealed files instead of accidentally qualifying a substituted manifest", () => {
  const root = candidate();
  try {
    NodeFS.writeFileSync(NodePath.join(root, "latest-mac.yml"), "version: 9.9.9\n");
    NodeAssert.throws(() => verifyHandoff(root, sourceSha), /unsealed/);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("selects the Linux x86_64 payload for an x64 host and rejects changed archive bytes", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-update-payload-test-"));
  const bytes = Buffer.from("synthetic AppImage payload");
  const name = "Scient-0.0.119-x86_64.AppImage";
  const filename = NodePath.join(root, name);
  try {
    NodeFS.writeFileSync(filename, bytes);
    NodeFS.writeFileSync(
      NodePath.join(root, "latest-linux.yml"),
      JSON.stringify({
        version: "0.0.119",
        files: [
          { url: "Scient-0.0.119-arm64.AppImage", size: 1, sha512: "not-the-host-architecture" },
          {
            url: name,
            size: bytes.length,
            sha512: NodeCrypto.createHash("sha512").update(bytes).digest("base64"),
          },
        ],
      }),
    );
    NodeAssert.equal(payload(root, "linux", "x64").filename, filename);
    NodeFS.writeFileSync(filename, bytes.fill(1));
    NodeAssert.throws(() => payload(root, "linux", "x64"), NodeAssert.AssertionError);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

test("drives the app through Chromium's DevTools endpoint, not the disabled Node inspector", () => {
  const browserPath = "/devtools/browser/6d5c0d36-2f1e-4bb4-8f5e-3c3f0b9c1a77";
  const endpoint = devToolsEndpoint(
    [
      "Debugger listening on ws://127.0.0.1:9229/0f6c2c2a-5a77-4d4f-9a3e-2e1f2a3b4c5d",
      `DevTools listening on ws://127.0.0.1:53021${browserPath}\r`,
      "[main] backend starting",
    ].join("\n"),
  );
  NodeAssert.deepEqual(endpoint, {
    url: `ws://127.0.0.1:53021${browserPath}`,
    port: 53021,
    path: browserPath,
  });
  NodeAssert.equal(devToolsEndpoint("Debugger listening on ws://127.0.0.1:9229/abc\n"), undefined);
  NodeAssert.equal(
    devToolsEndpoint(`DevTools listening on ws://0.0.0.0:53021${browserPath}`),
    undefined,
  );
  NodeAssert.deepEqual(devToolsActivePort(`53021\r\n${browserPath}`), {
    port: 53021,
    path: browserPath,
  });
  NodeAssert.equal(devToolsActivePort("53021\n"), undefined, "a half-written file is not ready");
});

test("takes the main process from DevTools' one browser process", () => {
  const helpers = [
    { type: "renderer", id: 12 },
    { type: "GPU", id: 13 },
  ];
  NodeAssert.equal(browserProcessId([...helpers, { type: "browser", id: 11 }]), 11);
  NodeAssert.throws(() => browserProcessId(helpers), /exactly one browser/);
  NodeAssert.throws(
    () =>
      browserProcessId([
        { type: "browser", id: 11 },
        { type: "browser", id: 14 },
      ]),
    /exactly one browser/,
  );
});

test("counts only an ordinary quit through the app's own shutdown, never a forced exit", () => {
  const quitLog =
    "[10:43:22.645] INFO (#578): before-quit received\n  component: desktop-lifecycle\n";
  requireGracefulQuit(quitLog, { code: 0, signal: null });
  NodeAssert.throws(() => requireGracefulQuit(quitLog, { code: null, signal: "SIGTERM" }));
  NodeAssert.throws(() => requireGracefulQuit(quitLog, { code: 1, signal: null }));
  NodeAssert.throws(
    () => requireGracefulQuit("app ready\n", { code: 0, signal: null }),
    /own quit path/,
  );
  NodeAssert.throws(
    () =>
      requireGracefulQuit(`${quitLog}desktop main process exiting before shutdown completed\n`, {
        code: 0,
        signal: null,
      }),
    /finish its shutdown/,
  );
});

test("counts a second Linux instance from another AppImage mount as another main process", () => {
  NodeAssert.deepEqual(
    linuxMainCandidates(
      [
        { pid: 10, exe: "/tmp/appimage_extracted_aa/scient", command: "scient" },
        { pid: 11, exe: "/tmp/appimage_extracted_aa/scient", command: "scient --type=renderer" },
        { pid: 20, exe: "/tmp/.mount_ScientXy/scient", command: "/tmp/.mount_ScientXy/scient" },
        { pid: 30, exe: "/home/runner/installed/Scient.AppImage", command: "Scient.AppImage" },
        { pid: 40, exe: "/usr/bin/node", command: "node scient" },
      ],
      "scient",
    ).map((candidate) => candidate.pid),
    [10, 20],
  );
});

// A DevTools browser endpoint: it answers the process list for `pid()` and records every method
// it receives. Unfragmented frames only, as the harness sends.
async function devToolsStub(pid) {
  const methods = [];
  const sockets = new Set();
  const server = NodeHttp.createServer();
  server.on("upgrade", (request, socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    const accept = NodeCrypto.createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 2) {
        const opcode = pending[0] & 0x0f;
        let length = pending[1] & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (pending.length < 4) return;
          length = pending.readUInt16BE(2);
          offset = 4;
        }
        if (pending.length < offset + 4 + length) return;
        const mask = pending.subarray(offset, offset + 4);
        const data = pending
          .subarray(offset + 4, offset + 4 + length)
          .map((byte, index) => byte ^ mask[index % 4]);
        pending = pending.subarray(offset + 4 + length);
        if (opcode === 8) return void socket.end(Buffer.from([0x88, 0]));
        if (opcode !== 1) continue;
        const message = JSON.parse(Buffer.from(data).toString());
        methods.push(message.method);
        const reply = Buffer.from(
          JSON.stringify({
            id: message.id,
            result:
              message.method === "SystemInfo.getProcessInfo"
                ? {
                    processInfo: [
                      { type: "renderer", id: 1 },
                      { type: "browser", id: pid() },
                    ],
                  }
                : {},
          }),
        );
        const header =
          reply.length < 126
            ? Buffer.from([0x81, reply.length])
            : Buffer.from([0x81, 126, reply.length >> 8, reply.length & 0xff]);
        socket.write(Buffer.concat([header, reply]));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    methods,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A stand-in app: announces a DevTools endpoint answering for `owner(appPid)` (by default
// itself), writes it into its user data, and on SIGTERM exits as a quit (logging the app's own
// quit receipt only when FAKE_GRACEFUL is set).
async function fakeApp(owner = (appPid) => appPid) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-qualify-launch-test-"));
  const executable = NodePath.join(root, "fake-app.mjs");
  NodeFS.writeFileSync(
    executable,
    `#!/usr/bin/env node
import * as NodeFS from "node:fs";
const userData = process.env.FAKE_USER_DATA;
const port = process.env.FAKE_DEVTOOLS_PORT;
NodeFS.writeFileSync(userData + "/pid", String(process.pid));
NodeFS.writeFileSync(userData + "/DevToolsActivePort", port + "\\n/devtools/browser/fake");
console.error("DevTools listening on ws://127.0.0.1:" + port + "/devtools/browser/fake");
process.on("SIGTERM", () => {
  if (process.env.FAKE_GRACEFUL === "1") console.log("before-quit received");
  process.exit(0);
});
setInterval(() => {}, 1000);
`,
  );
  NodeFS.chmodSync(executable, 0o755);
  const appPid = () => Number(NodeFS.readFileSync(NodePath.join(root, "pid"), "utf8"));
  const devtools = await devToolsStub(() => owner(appPid()));
  // Playwright's connection: close() only disconnects; Browser.close asks the app to quit.
  const browser = ({ sessions = () => true } = {}) => ({
    newBrowserCDPSession: async () => {
      if (!sessions()) throw new Error("Target closed");
      return {
        send: async (method) => {
          if (method === "Browser.close") process.kill(appPid(), "SIGTERM");
        },
      };
    },
    contexts: () => [{ pages: () => [{ evaluate: async () => true }] }],
    close: async () => {},
  });
  let connects = 0;
  const launch = (fake, graceful) =>
    launchInstalled({
      executable,
      env: {
        ...process.env,
        FAKE_USER_DATA: root,
        FAKE_DEVTOOLS_PORT: String(devtools.port),
        FAKE_GRACEFUL: graceful ? "1" : "0",
      },
      userData: root,
      platform: "darwin",
      log: NodePath.join(root, "output.log"),
      connect: async () => {
        connects += 1;
        return fake;
      },
    });
  return {
    appPid,
    browser,
    launch,
    devtools,
    connects: () => connects,
    dispose: async () => {
      await devtools.close();
      NodeFS.rmSync(root, { recursive: true, force: true });
    },
  };
}

// The stand-ins are scripts started through their #! line, which Windows does not run.
const posixHost = HostProcess.Platform.defaultValue() !== "win32";

test.runIf(posixHost)(
  "only reads the process list of a DevTools endpoint it did not start, and leaves that process",
  async () => {
    const foreign = NodeChildProcess.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    const app = await fakeApp(() => foreign.pid);
    try {
      await NodeAssert.rejects(app.launch(app.browser(), true), /did not start/);
      NodeAssert.deepEqual(app.devtools.methods, ["SystemInfo.getProcessInfo"]);
      NodeAssert.equal(app.connects(), 0, "Playwright must not connect to it");
      NodeAssert.equal(alive(foreign.pid), true, "The other process must keep running");
      NodeAssert.equal(alive(app.appPid()), false, "The harness's own launch is stopped");
    } finally {
      foreign.kill("SIGKILL");
      await app.dispose();
    }
  },
);

test.runIf(posixHost)(
  "quits only through the app's own quit and never falls back to killing it",
  async () => {
    const app = await fakeApp();
    try {
      await (await app.launch(app.browser(), true)).quit();
      NodeAssert.equal(alive(app.appPid()), false);

      // The app exited, but without its quit receipt: not an ordinary quit.
      await NodeAssert.rejects((await app.launch(app.browser(), false)).quit(), /own quit path/);

      // DevTools fails after launch: the quit fails and leaves the app to cleanup, unkilled.
      let sessions = true;
      const launched = await app.launch(app.browser({ sessions: () => sessions }), true);
      sessions = false;
      await NodeAssert.rejects(launched.quit(), /Target closed/);
      NodeAssert.equal(alive(app.appPid()), true);
      await launched.stop();
      NodeAssert.equal(alive(app.appPid()), false);
    } finally {
      await app.dispose();
    }
  },
);
