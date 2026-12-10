// @effect-diagnostics nodeBuiltinImport:off - Exercises the real loopback listener.
import * as NodeHttp from "node:http";
import * as Electron from "electron";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { handlers, emit } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  emit: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown) => unknown) => {
      if (handlers.has(channel)) throw new Error(`second handler for ${channel}`);
      handlers.set(channel, handler);
    },
    removeHandler: (channel: string) => handlers.delete(channel),
  },
  app: { emit },
}));

import {
  CLERK_ATTEMPT_PARAM,
  CLERK_OPEN_CHANNEL,
  CLERK_REDIRECT_URL_CHANNEL,
  clerkDeepLinkForCallback,
  clerkSignInReturnUrl,
  createClerkBridgeWithSignInReturn,
  isTopLevelNavigation,
} from "./ClerkSignInReturn.ts";

const navigate = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
const windowEvent = {};

/** A request with browser fetch-metadata headers, which Node's fetch does not let callers set. */
const visit = (url: string, headers: Record<string, string> = navigate) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    NodeHttp.get(url, { headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    }).on("error", reject);
  });

/** Stands in for @clerk/electron 0.1.10: it tags each sign-in with a fresh attempt id. */
const createBridge = (scheme: string) => () => {
  let attempt = 0;
  const { ipcMain } = Electron;
  ipcMain.handle(CLERK_REDIRECT_URL_CHANNEL, () => {
    attempt += 1;
    return `${scheme}://app/?${CLERK_ATTEMPT_PARAM}=attempt-${attempt}`;
  });
  ipcMain.handle(CLERK_OPEN_CHANNEL, (_event: unknown, url: unknown) => `opened ${String(url)}`);
  return { cleanup: vi.fn(() => ipcMain.removeHandler(CLERK_REDIRECT_URL_CHANNEL)) };
};

const redirectUrl = async () =>
  String(await handlers.get(CLERK_REDIRECT_URL_CHANNEL)!(windowEvent));

describe("ClerkSignInReturn", () => {
  let bridge: { cleanup(): void } | undefined;
  afterEach(() => {
    bridge?.cleanup();
    bridge = undefined;
    handlers.clear();
    emit.mockReset();
  });

  const install = (isDevelopment = true) => {
    const scheme = isDevelopment ? "scient-next-dev" : "scient";
    bridge = createClerkBridgeWithSignInReturn(createBridge(scheme), {
      scheme,
      host: "app",
      isDevelopment,
    });
    return bridge;
  };

  it("turns the browser callback into the deep link the bridge expects", () => {
    expect(
      clerkDeepLinkForCallback("/clerk/callback?rotating_token_nonce=abc&x=1", "scient", "app"),
    ).toBe("scient://app/?rotating_token_nonce=abc&x=1");
    expect(clerkDeepLinkForCallback("/elsewhere?rotating_token_nonce=abc", "scient", "app")).toBe(
      null,
    );
  });

  it("accepts browser navigations only", () => {
    expect(isTopLevelNavigation(navigate)).toBe(true);
    expect(isTopLevelNavigation({})).toBe(true);
    expect(isTopLevelNavigation({ "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" })).toBe(
      false,
    );
    expect(isTopLevelNavigation({ "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" })).toBe(
      false,
    );
  });

  it("forwards each issued attempt once and ignores the rest", async () => {
    install();
    const first = await redirectUrl();
    const second = await redirectUrl();
    const forged = await visit(`${clerkSignInReturnUrl(true)}?rotating_token_nonce=forged`);
    expect(forged.body).toContain("Sign-in didn't finish");
    const unknown = await visit(
      `${clerkSignInReturnUrl(true)}?${CLERK_ATTEMPT_PARAM}=attempt-9&rotating_token_nonce=x`,
    );
    expect(unknown.body).toContain("Sign-in didn't finish");
    expect(emit).not.toHaveBeenCalled();

    // Another window's attempt still reaches the bridge, which decides which one it awaits.
    expect((await visit(`${first}&rotating_token_nonce=one`)).body).toContain("You're signed in");
    expect(emit).toHaveBeenLastCalledWith(
      "open-url",
      expect.anything(),
      `scient-next-dev://app/?${CLERK_ATTEMPT_PARAM}=attempt-1&rotating_token_nonce=one`,
    );
    expect((await visit(`${first}&rotating_token_nonce=again`)).body).toContain(
      "Sign-in didn't finish",
    );
    await visit(`${second}&rotating_token_nonce=two`);
    expect(emit).toHaveBeenLastCalledWith(
      "open-url",
      expect.anything(),
      `scient-next-dev://app/?${CLERK_ATTEMPT_PARAM}=attempt-2&rotating_token_nonce=two`,
    );
    expect(emit).toHaveBeenCalledTimes(2);
    await expect(visit(`${second}&rotating_token_nonce=late`)).rejects.toThrow();
  });
});
