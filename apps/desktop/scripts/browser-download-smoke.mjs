// A person's downloads in real Electron, through the production browser host and downloads list: a
// file reaches Downloads under a free name, a cancelled one leaves nothing, and one whose tab closes
// is still saved. The Downloads folder is a temporary one, and nothing is opened or shown.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import {
  relaunchUnderElectron,
  withTimeout as withTimeoutAfter,
} from "./electron-smoke-harness.mjs";

const require = NodeModule.createRequire(import.meta.url);
const STATE_ENV = "SCIENT_BROWSER_DOWNLOAD_SMOKE_STATE";
const STEP_TIMEOUT_MS = 20_000;

if (!process.versions.electron) {
  relaunchUnderElectron({
    scriptUrl: import.meta.url,
    stateEnv: STATE_ENV,
    tempPrefix: "scient-browser-download-",
    timeoutMs: 120_000,
  });
}

const { app, BrowserWindow, session } = require("electron");

// Vite's `?raw` import, which the browser host uses for a page script.
NodeModule.registerHooks({
  load: (url, context, next) =>
    url.endsWith("?raw")
      ? {
          format: "module",
          shortCircuit: true,
          source: `export default ${JSON.stringify(NodeFS.readFileSync(new URL(url), "utf8"))}`,
        }
      : next(url, context),
});

const BODY = Buffer.from("sample,value\n".repeat(20_000));

/** Serves a page of links. Files under /held/ stop halfway until released. */
async function startSite() {
  const held = new Map();
  const server = NodeHttp.createServer((request, response) => {
    const [, kind, name] = request.url.split("/");
    if (kind === "embedded") {
      response.setHeader("content-type", "text/html");
      return response.end(
        '<a style="position:fixed;inset:0" href="/file/frame.csv" download>Save file</a>',
      );
    }
    if (kind === "viewer") {
      response.setHeader("content-type", "text/html");
      return response.end('<iframe style="position:fixed;inset:0" src="/embedded"></iframe>');
    }
    if (!name) {
      response.setHeader("content-type", "text/html");
      return response.end("<!doctype html><title>Files</title>");
    }
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${name}"`,
      "content-length": BODY.length,
    });
    if (kind !== "held") return response.end(BODY);
    response.write(BODY.subarray(0, BODY.length / 2));
    held.set(name, () => response.end(BODY.subarray(BODY.length / 2)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    release: (name) => held.get(name)(),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function run() {
  const state = process.env[STATE_ENV];
  NodeAssert.ok(state, `Missing ${STATE_ENV}`);
  const folder = (name) => {
    const path = NodePath.join(state, name);
    NodeFS.mkdirSync(path);
    return path;
  };
  const downloads = folder("downloads");
  const stateDir = folder("state");
  app.setPath("userData", folder("user-data"));
  app.setPath("downloads", downloads);
  app.dock?.hide();
  app.on("window-all-closed", () => {});
  await app.whenReady();

  const Effect = await import("effect/Effect");
  const Layer = await import("effect/Layer");
  const NodeServices = await import("@effect/platform-node/NodeServices");
  const { DesktopEnvironment } = await import("../src/app/DesktopEnvironment.ts");
  const HostProcess = await import("@t3tools/shared/HostProcess");
  const BrowserHost = await import("../src/preview/DesktopBrowserHost.ts");
  const Downloads = await import("../src/scient/browser/BrowserDownloads.ts");

  const site = await startSite();
  const owner = { key: "smoke", persistent: true };
  const partition = session.fromPartition("scient-browser-download-smoke");
  let phase = "starting";

  const checks = Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    const host = yield* BrowserHost.DesktopBrowserHost;
    const { list, follow } = yield* Downloads.BrowserDownloads;
    follow(partition, owner, host);

    const rows = async () => (await list.request(owner, { action: "list" })).downloads;
    /** Resolves with the row for `name` once it `matches`. */
    const row = (name, matches) =>
      withTimeoutAfter(
        new Promise((resolve) => {
          const look = async () => {
            const found = (await rows()).find((entry) => entry.name === name && matches(entry));
            if (!found) return;
            stop();
            resolve(found);
          };
          const stop = list.onChange(() => void look());
          void look();
        }),
        STEP_TIMEOUT_MS,
        () => `Timed out waiting for ${name}`,
      );
    const reached = (name, state_) => row(name, (entry) => entry.state === state_);
    const staged = () =>
      NodeFS.readdirSync(NodePath.join(stateDir, "browser-downloads"), { recursive: true }).filter(
        (path) => path.includes(NodePath.sep),
      );

    /** A tab the server's Playwright connection has told where it expects downloads. */
    const openTab = async (tabId) => {
      const window = new BrowserWindow({ show: false, webPreferences: { session: partition } });
      const { webContents } = window;
      await window.loadURL(site.url);
      webContents.debugger.attach("1.3");
      const key = { threadId: "smoke", tabId };
      host.attach(key, { webContents, debugger: webContents.debugger });
      await webContents.debugger.sendCommand("Page.enable");
      const expected = folder(`playwright-${tabId}`);
      await Effect.runPromise(
        host.handleCommandLine(
          JSON.stringify({
            type: "cdp",
            ...key,
            message: JSON.stringify({
              id: 1,
              method: "Browser.setDownloadBehavior",
              params: { behavior: "allowAndName", downloadPath: expected, eventsEnabled: true },
            }),
          }),
        ),
      );
      return {
        expected,
        key,
        webContents,
        click: (path) =>
          webContents.executeJavaScript(
            `Object.assign(document.createElement("a"), { href: ${JSON.stringify(path)} }).click()`,
            true,
          ),
        close: () => {
          host.detach(key);
          window.destroy();
        },
      };
    };

    yield* Effect.promise(async () => {
      const tab = await openTab("one");

      phase = "a file whose name is taken";
      NodeFS.writeFileSync(NodePath.join(downloads, "report.csv"), "already here");
      await tab.click("/file/report.csv");
      const saved = await reached("report (1).csv", "saved");
      NodeAssert.equal(saved.receivedBytes, BODY.length);
      NodeAssert.deepEqual(NodeFS.readdirSync(downloads).sort(), ["report (1).csv", "report.csv"]);
      NodeAssert.ok(NodeFS.readFileSync(NodePath.join(downloads, "report (1).csv")).equals(BODY));
      NodeAssert.equal(
        NodeFS.readFileSync(NodePath.join(downloads, "report.csv"), "utf8"),
        "already here",
      );
      const [handedOver, ...others] = NodeFS.readdirSync(tab.expected);
      NodeAssert.deepEqual(others, []);
      NodeAssert.ok(
        NodeFS.readFileSync(NodePath.join(tab.expected, handedOver)).equals(BODY),
        "the agent's side did not get the file",
      );

      phase = "previewing the numbered copy";
      NodeAssert.equal(saved.canPreview, true);
      const preview = await list.request(owner, { action: "preview", id: saved.id });
      NodeAssert.equal(preview.previewPath, NodePath.join(downloads, "report (1).csv"));
      const apps = await list.request(owner, { action: "apps", id: saved.id });
      NodeAssert.equal(apps.offered?.chooser, platform === "win32");

      phase = "a cancelled file";
      await tab.click("/held/cancelled.zip");
      const { id } = await row("cancelled.zip", (entry) => entry.receivedBytes > 0);
      await list.request(owner, { action: "cancel", id });
      await reached("cancelled.zip", "cancelled");

      phase = "a file whose tab closes";
      await tab.click("/held/kept.zip");
      await row("kept.zip", (entry) => entry.receivedBytes > 0);
      tab.close();
      // Playwright deletes its folder when a tab's connection ends.
      NodeFS.rmSync(tab.expected, { recursive: true, force: true });
      site.release("kept.zip");
      await reached("kept.zip", "saved");
      NodeAssert.ok(NodeFS.readFileSync(NodePath.join(downloads, "kept.zip")).equals(BODY));

      phase = "cleaning up";
      NodeAssert.deepEqual(NodeFS.readdirSync(downloads).sort(), [
        "kept.zip",
        "report (1).csv",
        "report.csv",
      ]);
      for (let wait = 0; staged().length > 0 && wait < 50; wait += 1)
        await new Promise((resolve) => setTimeout(resolve, 100));
      NodeAssert.deepEqual(staged(), [], "a partial file was left behind");
      await list.settled();
      const history = JSON.parse(
        NodeFS.readFileSync(NodePath.join(stateDir, "browser-downloads.json"), "utf8"),
      );
      NodeAssert.deepEqual(
        history.lists.smoke.map((entry) => [entry.name, entry.state]),
        [
          ["kept.zip", "saved"],
          ["cancelled.zip", "cancelled"],
          ["report (1).csv", "saved"],
        ],
      );

      phase = "the person's first click in an embedded viewer after agent navigation";
      const viewer = await openTab("viewer");
      const { webContents } = viewer;
      const loaded = new Promise((resolve) => webContents.once("did-finish-load", resolve));
      await Effect.runPromise(
        host.handleCommandLine(
          JSON.stringify({
            type: "cdp",
            ...viewer.key,
            message: JSON.stringify({
              id: 2,
              sessionId: "t3-preview-page",
              method: "Page.navigate",
              params: { url: site.url + "viewer" },
            }),
          }),
        ),
      );
      await withTimeoutAfter(loaded, STEP_TIMEOUT_MS, () => "Embedded viewer did not load");
      const link = { getURLChain: () => [site.url + "file/frame.csv"] };
      NodeAssert.equal(host.humanStartedDownload(webContents, link), false);
      // Send directly to the guest to simulate a native press outside the agent relay.
      // A pointerdown in the child frame never bubbles to the parent's preload.
      for (const type of ["mousePressed", "mouseReleased"]) {
        await webContents.debugger.sendCommand("Input.dispatchMouseEvent", {
          type,
          x: 30,
          y: 30,
          button: "left",
          clickCount: 1,
        });
      }
      NodeAssert.equal(host.humanStartedDownload(webContents, link), true);
      await reached("frame.csv", "saved");
      NodeAssert.ok(NodeFS.readFileSync(NodePath.join(downloads, "frame.csv")).equals(BODY));
      viewer.close();
      await list.settled();
    });
  });

  try {
    await Effect.runPromise(
      checks.pipe(
        Effect.provide(
          Layer.mergeAll(BrowserHost.layer, Downloads.layer).pipe(
            Layer.provide(Layer.succeed(DesktopEnvironment, { stateDir, path: NodePath })),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
        Effect.scoped,
      ),
    );
    console.log("[scient-browser-download-smoke] passed");
  } catch (error) {
    throw new Error(`Failed during ${phase}`, { cause: error });
  } finally {
    site.close();
  }
}

void run().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
