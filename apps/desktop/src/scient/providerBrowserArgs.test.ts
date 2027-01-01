// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-fetch -- Exercise real browser navigation headers, non-navigation fetches and loopback expiry.
import * as NodeHttp from "node:http";
import * as NodeTimers from "node:timers";
import { expect, it, vi } from "vite-plus/test";
import {
  signInProfiles,
  signInChromeArgs,
  isDefaultChrome,
  raiseSignInChrome,
} from "./providerBrowserArgs.ts";
import { listenForReturn, createProviderReturns } from "./providerReturn.ts";

it("uses only offered Chrome directories, excludes account data and centers the sign-in window", () => {
  const profiles = signInProfiles(
    JSON.stringify({
      profile: {
        info_cache: {
          Default: { name: "Home", user_name: "private@example.org" },
          "Profile 1": { name: "Work" },
          "../other": {},
          "--switch": {},
        },
      },
    }),
  );
  expect(profiles).toEqual([
    { directory: "Default", name: "Home" },
    { directory: "Profile 1", name: "Work" },
  ]);
  const bounds = { x: 10, y: 20, width: 960, height: 800 };
  const url = "https://example.org/login";
  expect(signInChromeArgs(url, "Profile 1", profiles, bounds)).toEqual([
    "--profile-directory=Profile 1",
    "--new-window",
    "--window-size=520,680",
    "--window-position=230,80",
    url,
  ]);
  expect(signInChromeArgs(url, "Profile 2", profiles, bounds)).toBeNull();
  expect(signInChromeArgs("file:///etc", null, profiles, bounds)).toBeNull();
  expect(signInChromeArgs("https://name@example.org/", null, profiles, bounds)).toBeNull();
});
it("only accepts a matching return navigation once", async () => {
  const reveal = vi.fn();
  const { url, close } = await listenForReturn(reveal);
  try {
    expect((await fetch(url)).status).toBe(404);
    expect((await fetch(url + "x", { method: "POST" })).status).toBe(404);
    expect(reveal).not.toHaveBeenCalled();
    expect((await fetch(url, { method: "POST" })).status).toBe(404);
    const response = await new Promise<number | undefined>((resolve, reject) => {
      const req = NodeHttp.request(
        url,
        { method: "POST", headers: { "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate" } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(response).toBe(200);
    expect(reveal).toHaveBeenCalledTimes(1);
    await expect(fetch(url)).rejects.toThrow();
  } finally {
    close();
  }
});
it("expires without raising the window", async () => {
  const reveal = vi.fn();
  const { url, close } = await listenForReturn(reveal, 5);
  try {
    await new Promise((r) => NodeTimers.setTimeout(r, 40));
    await expect(fetch(url)).rejects.toThrow();
    expect(reveal).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

const statusHeaders = { Origin: "http://localhost:1455" };

it("returns a verified result once, keeping manual return separate", async () => {
  const reveal = vi.fn();
  const listener = await listenForReturn(reveal);
  try {
    const status = listener.url + "/status";
    expect((await fetch(status, { headers: { Origin: "https://example.org" } })).status).toBe(404);
    const result = fetch(status, { headers: statusHeaders });
    listener.complete(true);
    listener.complete(false);
    const response = await result;
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(statusHeaders.Origin);
    expect(await response.text()).toBe("connected");
    expect((await fetch(status, { headers: statusHeaders })).status).toBe(404);
    expect(reveal).not.toHaveBeenCalled();
  } finally {
    listener.close();
  }
});

it("answers an open browser wait with failure if verification fails", async () => {
  const listener = await listenForReturn(vi.fn());
  try {
    const result = fetch(listener.url + "/status", { headers: statusHeaders });
    NodeTimers.setTimeout(() => listener.complete(false), 30);
    expect(await (await result).text()).toBe("failed");
  } finally {
    listener.close();
  }
});

it("recognizes stable Chrome display names and Linux desktop IDs only", () => {
  for (const item of [
    "Google Chrome",
    "Chrome",
    "Google Chrome.app",
    "google-chrome.desktop",
    "google-chrome-stable.desktop",
  ])
    expect(isDefaultChrome(item)).toBe(true);
  for (const item of ["Chromium", "google-chrome-beta.desktop", "Firefox", ""])
    expect(isDefaultChrome(item)).toBe(false);
});

it("resolves only the matching window and attempt, then disposes all listeners on close", async () => {
  const owner = createProviderReturns(vi.fn());
  const other = createProviderReturns(vi.fn());
  try {
    const a = await owner.prepare();
    const b = await owner.prepare();
    if (!a || !b) throw new Error("Missing browser returns");
    const status = (url: string) =>
      fetch(url + "/status", { headers: statusHeaders }).then((r) => r.text());
    other.complete(a, false);
    owner.complete(b, false);
    owner.complete(a, true);
    expect(await status(a)).toBe("connected");
    expect(await status(b)).toBe("failed");
    const late = owner.prepare();
    owner.close();
    expect(await late).toBeNull();
    await expect(fetch(a)).rejects.toThrow();
    await expect(fetch(b)).rejects.toThrow();
  } finally {
    owner.close();
    other.close();
  }
});

it("keeps the Mac focus helper optional and off other platforms", () => {
  const run = vi.fn(() => {
    throw new Error("Unavailable");
  });
  raiseSignInChrome("win32", run);
  raiseSignInChrome("linux", run);
  expect(run).not.toHaveBeenCalled();
  expect(() => raiseSignInChrome("darwin", run)).not.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});
