// @effect-diagnostics nodeBuiltinImport:off -- Synthetic desktop window events only.
import * as NodeBuffer from "node:buffer";
import { AccountId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { enrollHuji, finishHujiTrial } from "./hujiEnrollment.ts";

const fixture = vi.hoisted(() => ({
  uri: "",
  current: undefined as
    | undefined
    | { importSetup: () => void; destroy: () => void; closed: boolean; messages: string[] },
}));
vi.mock("@t3tools/shared/scientSetupQr", () => ({ readQr: () => fixture.uri }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  class Contents extends EventEmitter {
    session = {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      on: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn() },
      clearStorageData: async () => undefined,
    };
    loadURL = async () => undefined;
    getURL = () => "https://gauth.huji.ac.il/";
    isDestroyed = () => false;
    setWindowOpenHandler = vi.fn();
    close = vi.fn();
    executeJavaScriptInIsolatedWorld = async () => ({
      setup: { uris: [], images: [{ width: 1, height: 1, bits: "0" }] },
      pin: "1234",
    });
  }
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new Contents(), {
      executeJavaScript: async (s: string) => {
        this.messages.push(s);
      },
    });
    messages: string[] = [];
    closed = false;
    contentView = { addChildView: vi.fn() };
    getContentBounds = () => ({ width: 680, height: 560 });
    isDestroyed = () => this.closed;
    loadURL = async () => undefined;
    show() {
      fixture.current = this;
    }
    importSetup() {
      this.webContents.emit(
        "will-navigate",
        { preventDefault: vi.fn() },
        "https://scient.invalid/import",
      );
    }
    destroy() {
      this.closed = true;
      this.emit("closed");
    }
  }
  return {
    BrowserWindow,
    WebContentsView: class {
      webContents = new Contents();
      setBounds = vi.fn();
    },
  };
});
const open = async (period: string) => {
  fixture.current = undefined;
  fixture.uri = "otpauth://totp/Synthetic?secret=JBSWY3DPEHPK3PXP" + period;
  const owner = { webContents: { id: 22 } } as Parameters<typeof enrollHuji>[0];
  const result = enrollHuji(
    owner,
    {
      id: "123456789",
      email: "reader@example.org",
      updatedAt: "2026-12-01T00:00:00.000Z",
      accountId: AccountId.make("acc_synthetic01"),
    },
    NodeBuffer.Buffer.alloc(32, 42),
    () => 10000,
  );
  await vi.waitFor(() => expect(fixture.current).toBeDefined());
  const host = fixture.current as (typeof fixture)["current"];
  if (!host) throw Error("Missing window");
  return { host, result };
};
it.each([true, false])(
  "keeps the QR available until the owner reports trial success (%s)",
  async (success) => {
    const { host, result } = await open("&period=60");
    try {
      host.importSetup();
      const data = await result;
      expect(data?.trialId).toBeDefined();
      expect(host.closed).toBe(false);
      const input = { trialId: data!.trialId!, success };
      finishHujiTrial(23, { ...input, success: true });
      expect(host.closed).toBe(false);
      finishHujiTrial(22, input);
      expect(host.closed).toBe(success);
      finishHujiTrial(22, { ...input, success: true });
      expect(host.closed).toBe(success);
      if (!success) expect(host.messages.at(-1)).toContain("backup");
    } finally {
      if (!host.closed) host.destroy();
    }
  },
);
it("waits for a phone scan before returning an ambiguous QR", async () => {
  const { host, result } = await open("");
  try {
    host.importSetup();
    await vi.waitFor(() => expect(host.messages.at(-1)).toContain("Scan it"));
    expect(host.closed).toBe(false);
    host.importSetup();
    expect(await result).toMatchObject({ needsSample: true, hasPin: true });
    expect(host.closed).toBe(true);
  } finally {
    if (!host.closed) host.destroy();
  }
});
