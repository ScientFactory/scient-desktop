// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A real browser against a local page, timed as a person waits.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "vite-plus/test";

import {
  canQuitWindow,
  endSignInWindow,
  installedChromiumBrowsers,
  signInInWindow,
  type ChromiumBrowser,
} from "./chromeWindow.ts";

const platform = HostProcess.Platform.defaultValue();
const env = HostProcess.Environment.defaultValue();
const browsers = installedChromiumBrowsers({ platform, env, home: NodeOS.homedir() });
const oneOfEach = [...new Map(browsers.map((found) => [found.name, found])).values()];

async function openSignInTestWindow(
  browser: ChromiumBrowser,
  signal: AbortSignal,
  onTestFinished: (cleanup: () => Promise<void>) => void,
  intent: "read" | "cancel",
) {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chrome-sign-in-"));
  const signed = Promise.withResolvers<void>();
  const requested: string[] = [];
  let firstPageOnTime: boolean | undefined;
  const server = NodeHttp.createServer((request, response) => {
    requested.push(request.url ?? "");
    if (request.url === "/login")
      response.setHeader("Set-Cookie", [
        "sid=window-sign-in; Max-Age=3600; Path=/; HttpOnly",
        "seen=1; Max-Age=3600; Path=/",
      ]);
    if (request.url === "/signed-in") signed.resolve();
    if (request.url === "/") {
      firstPageOnTime ??= !startupDeadline.aborted;
      response.setHeader("Content-Type", "text/html");
      response.end(
        "<p>Signing in</p><script>fetch('/login').then(() => fetch('/signed-in'))</script>",
      );
    } else response.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  // A throwaway folder: gone once read (round 6c keeps a profile's own folder by default).
  const startupDeadline = AbortSignal.timeout(45_000);
  const read = signInInWindow({ browser, folder, url, platform, remember: false });
  let pageReady = false;
  const aborted = () =>
    process.stderr.write(
      `Chrome window smoke aborted: ${browser.name}, first page on time: ${firstPageOnTime ?? "none"}, page ready: ${pageReady}, requests: ${
        requested.join(", ") || "none"
      }\n${describeBrowserWindows()}\n`,
    );
  // Once the Windows read-back case misses its first request budget, it cannot pass.
  // Capture the original window now instead of holding the runner until the test timeout.
  const missedStartup = () => {
    if (firstPageOnTime !== undefined) return;
    aborted();
    signed.reject(new Error(`${browser.name} did not request the page within 45 s`));
  };
  if (intent === "read" && platform === "win32") {
    startupDeadline.addEventListener("abort", missedStartup, { once: true });
  }
  signal.addEventListener("abort", aborted, { once: true });
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= (async () => {
      startupDeadline.removeEventListener("abort", missedStartup);
      signal.removeEventListener("abort", aborted);
      // Cancel is accepted until the result stands, so a timed-out case ends its own sign-in.
      endSignInWindow(false, platform);
      await read;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      NodeFS.rmSync(folder, { recursive: true, force: true });
    })();
    return closing;
  };
  onTestFinished(close);
  try {
    // Only the original launch may sign in. A diagnostic reload or second window would
    // obscure whether it succeeded. Keep the request trace and window capture on timeout.
    await Promise.race([
      signed.promise,
      read.then((outcome) => {
        throw new Error(`Sign-in ended before the page was ready: ${outcome.outcome}`);
      }),
    ]);
    pageReady = true;
    return { folder, read, firstPageOnTime, [Symbol.asyncDispose]: close };
  } catch (cause) {
    await close();
    throw cause;
  }
}

/**
 * What a stalled window shows, for the next failure to explain itself: on Windows each browser
 * window's title, and a screenshot of the screen into `SCIENT_CHROME_WINDOW_CAPTURE` when set.
 */
let captures = 0;
/** Best effort: a diagnostic that fails says so instead of failing the case. */
function describeBrowserWindows() {
  if (platform !== "win32") return "";
  const capture = env.SCIENT_CHROME_WINDOW_CAPTURE;
  const script = [
    "Get-Process chrome, msedge -ErrorAction SilentlyContinue | Where-Object MainWindowTitle |",
    '  ForEach-Object { "$($_.Name) $($_.Id): $($_.MainWindowTitle)" }',
    ...(capture
      ? [
          "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
          "$b = [System.Windows.Forms.SystemInformation]::VirtualScreen",
          "$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
          "[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Left, $b.Top, 0, 0, $i.Size)",
          "$i.Save($env:SCIENT_CAPTURE_FILE)",
        ]
      : []),
  ].join("\n");
  try {
    if (capture) NodeFS.mkdirSync(capture, { recursive: true });
    const result = NodeChildProcess.spawnSync("powershell", ["-NoProfile", "-Command", script], {
      encoding: "utf8",
      timeout: 15_000,
      env: capture
        ? {
            ...env,
            SCIENT_CAPTURE_FILE: NodePath.join(capture, `browser-window-${++captures}.png`),
          }
        : env,
    });
    if (result.error) return `Browser windows unreadable: ${result.error.message}`;
    const windows = result.stdout?.trim() || "none with a title";
    return `Browser windows:\n${windows}\n${result.stderr?.trim() ?? ""}`.trimEnd();
  } catch (cause) {
    return `Browser windows unreadable: ${String(cause)}`;
  }
}

// Opens visible browser windows: only CI's Windows job, or a person, asks for it. Linux has no
// Done, so the person closes the window there.
describe.runIf(env.SCIENT_CHROME_WINDOW_TEST === "1" && canQuitWindow(platform))(
  "a sign-in window of a real browser",
  () => {
    it("finds an installed Chromium browser, Edge always on Windows", () => {
      expect(browsers.length).toBeGreaterThan(0);
      if (platform === "win32") expect(browsers.map(({ name }) => name)).toContain("Edge");
    });

    it.for(oneOfEach)(
      "brings $name's sign-in back, read by $name itself",
      async (browser, { signal, onTestFinished }) => {
        await using window = await openSignInTestWindow(browser, signal, onTestFinished, "read");
        // The Windows startup budget covers only the first page request, before cookie read-back.
        if (platform === "win32") {
          expect(
            window.firstPageOnTime,
            `${browser.name} did not request the page within 45 s`,
          ).toBe(true);
        }
        const { folder, read } = window;
        expect(await endSignInWindow(true, platform)).toBe(true);
        const outcome = await read;
        expect(outcome.outcome).toBe("read");
        if (outcome.outcome !== "read") return;
        expect(outcome.units).toEqual([["127.0.0.1"]]);
        expect(outcome.cookies.map(({ name, value }) => `${name}=${value}`).toSorted()).toEqual([
          "seen=1",
          "sid=window-sign-in",
        ]);
        expect(NodeFS.existsSync(folder)).toBe(false);
      },
    );

    // Round 6m: the window never finishes by itself; Done does.
    it.for(oneOfEach)(
      "leaves $name's window open after the sign-in, until Done",
      async (browser) => {
        const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chrome-return-"));
        const landed = Promise.withResolvers<void>();
        const server = NodeHttp.createServer((request, response) => {
          response.setHeader("Content-Type", "text/html");
          if (request.url === "/login") {
            response.setHeader("Set-Cookie", "sid=window-sign-in; Max-Age=3600; Path=/; HttpOnly");
            response.end(
              "<p>Signing in</p><script>setTimeout(() => location.href = '/account/home', 1000)</script>",
            );
          } else {
            if (request.url === "/account/home") landed.resolve();
            response.end("<p>Signed in</p>");
          }
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/login`;
        try {
          const read = signInInWindow({
            browser,
            folder,
            url,
            platform,
            remember: false,
          });
          let ended = false;
          void read.then(() => (ended = true));
          await landed.promise;
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- the window must stay open after the person returns
          await new Promise((resolve) => setTimeout(resolve, 3000));
          // The sign-in's page loaded: the window is still the person's.
          expect(ended).toBe(false);
          expect(await endSignInWindow(true, platform)).toBe(true);
          const outcome = await read;
          expect(outcome.outcome).toBe("read");
          if (outcome.outcome === "read")
            expect(outcome.cookies.map(({ name }) => name)).toContain("sid");
        } finally {
          endSignInWindow(false, platform);
          server.closeAllConnections();
          server.close();
          NodeFS.rmSync(folder, { recursive: true, force: true });
        }
      },
    );

    it.for(oneOfEach)(
      "reads nothing when $name's window is cancelled",
      async (browser, { signal, onTestFinished }) => {
        await using window = await openSignInTestWindow(browser, signal, onTestFinished, "cancel");
        const { folder, read } = window;
        expect(await endSignInWindow(false, platform)).toBe(true);
        expect(await read).toEqual({ outcome: "cancelled" });
        expect(NodeFS.existsSync(folder)).toBe(false);
      },
    );
  },
);
