// @effect-diagnostics nodeBuiltinImport:off -- Synthetic desktop window events only.
import * as NodeBuffer from "node:buffer";
import { AccountId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { enrollHuji, finishHujiTrial, hujiClosedAt, type HujiStage } from "./hujiEnrollment.ts";

const fixture = vi.hoisted(() => ({
  focusPage: vi.fn(),
  openMessages: vi.fn(async () => ""),
  uri: "",
  now: 10000,
  pin: true,
  waiting: false,
  check: undefined as (() => Promise<unknown>) | undefined,
  current: undefined as
    | undefined
    | {
        messagesLink: () => void;
        guide: string;
        emit: (event: "focus") => boolean;
        proceed: () => void;
        dismiss: (escape: boolean) => void;
        destroy: () => void;
        closed: boolean;
        messages: string[];
      },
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
    isLoadingMainFrame = () => false;
    isDestroyed = () => false;
    setWindowOpenHandler = vi.fn();
    close = vi.fn();
    executeJavaScriptInIsolatedWorld = async () =>
      fixture.check
        ? fixture.check()
        : fixture.waiting
          ? "manual-reveal"
          : {
              setup: { uris: [], images: [{ width: 1, height: 1, bits: "0" }] },
              ...(fixture.pin ? { pin: "1234" } : {}),
            };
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
    isFocused = () => true;
    guide = "";
    loadURL = async (url: string) => {
      this.guide = decodeURIComponent(url.split(",").slice(1).join(","));
    };
    show() {
      fixture.current = this;
    }
    messagesLink() {
      this.webContents.emit(
        "will-navigate",
        { preventDefault: vi.fn() },
        "https://scient.invalid/messages",
      );
    }
    proceed() {
      this.webContents.emit(
        "will-navigate",
        { preventDefault: vi.fn() },
        "https://scient.invalid/continue",
      );
    }
    dismiss(escape: boolean) {
      if (escape) {
        this.webContents.emit(
          "before-input-event",
          { preventDefault: vi.fn() },
          { key: "Escape", type: "keyDown" },
        );
        return;
      }
      this.webContents.emit(
        "will-navigate",
        { preventDefault: vi.fn() },
        "https://scient.invalid/close",
      );
    }
    destroy() {
      this.closed = true;
      this.emit("closed");
    }
  }
  return {
    shell: { openPath: fixture.openMessages },
    BrowserWindow,
    WebContentsView: class {
      webContents = Object.assign(new Contents(), { focus: fixture.focusPage });
      setBounds = vi.fn();
    },
  };
});
const open = async (period: string, platform: NodeJS.Platform = "darwin") => {
  fixture.current = undefined;
  fixture.now = 10000;
  fixture.pin = true;
  fixture.uri = "otpauth://totp/Synthetic?secret=JBSWY3DPEHPK3PXP" + period;
  const owner = { webContents: { id: 22 } } as Parameters<typeof enrollHuji>[0];
  const stages = new Set<HujiStage>();
  const result = enrollHuji(
    owner,
    {
      id: "123456789",
      email: "reader@example.org",
      updatedAt: "2026-12-01T00:00:00.000Z",
      accountId: AccountId.make("acc_synthetic01"),
    },
    NodeBuffer.Buffer.alloc(32, 42),
    () => fixture.now,
    (stage) => stages.add(stage),
    platform,
  );
  await vi.waitFor(() => expect(fixture.current).toBeDefined());
  const host = fixture.current as (typeof fixture)["current"];
  if (!host) throw Error("Missing window");
  return { host, result, stages };
};
it.each([true, false])(
  "keeps the QR available until the owner reports trial success (%s)",
  async (success) => {
    const { host, result } = await open("&period=60");
    try {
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
      if (!success) {
        expect(host.messages.at(-1)).toContain("wasn’t confirmed");
        expect(host.messages.at(-1)).toContain("Close this window for details");
      }
    } finally {
      if (!host.closed) host.destroy();
    }
  },
);
it("starts one trial without a scan or click when the HUJI QR omits timing", async () => {
  const { host, result } = await open("");
  try {
    const data = await result;
    expect(data).toMatchObject({ needsSample: false, hasPin: true, reveal: "visible" });
    expect(data?.trialId).toBeDefined();
    expect(host.messages).toHaveLength(1);
    expect(host.messages[0]).toContain("Testing sign-in");
    finishHujiTrial(22, { trialId: data!.trialId!, success: true });
    expect(host.closed).toBe(true);
  } finally {
    if (!host.closed) host.destroy();
  }
});
it.each([true, false])("lets the person leave before import (Escape %s)", async (escape) => {
  const { host, result } = await open("");
  host.dismiss(escape);
  expect(await result).toBeNull();
  expect(host.closed).toBe(true);
  expect(host.messages).toHaveLength(0);
});
it.each(["unreadable", "missing PIN", "late PIN", "late QR"])(
  "allows a delayed setup to finish (%s)",
  async (scenario) => {
    vi.useFakeTimers();
    try {
      const { host, result } = await open("");
      const uri = fixture.uri;
      if (scenario.endsWith("PIN")) fixture.pin = false;
      else fixture.uri = "not a setup";
      await vi.advanceTimersByTimeAsync(450);
      fixture.now += 5000;
      await vi.advanceTimersByTimeAsync(5000);
      expect(host.closed).toBe(false);
      expect(host.messages).toHaveLength(0);
      if (scenario.startsWith("late")) {
        fixture.pin = true;
        fixture.uri = uri;
        await vi.advanceTimersByTimeAsync(500);
        const data = await result;
        expect(data?.trialId).toBeDefined();
        finishHujiTrial(22, { trialId: data!.trialId!, success: true });
      } else {
        fixture.now += 4500;
        await vi.advanceTimersByTimeAsync(500);
        expect(host.closed).toBe(false);
        if (scenario === "missing PIN") {
          expect(host.messages[0]).toContain("Note the PIN");
          host.proceed();
          expect(await result).toMatchObject({ hasPin: false });
        } else {
          expect(host.messages[0]).toContain("Couldn’t read");
          host.dismiss(false);
          expect(await result).toBeNull();
        }
      }
      expect(host.closed).toBe(true);
    } finally {
      if (fixture.current && !fixture.current.closed) fixture.current.destroy();
      vi.useRealTimers();
    }
  },
);

it("guides a manual reveal without repeating the SMS prompt or abandoning the trial", async () => {
  vi.useFakeTimers();
  try {
    fixture.waiting = true;
    fixture.check = async () => "verification";
    const { host, result, stages } = await open("");
    await vi.advanceTimersByTimeAsync(900);
    expect(host.messages).toHaveLength(1);
    expect(host.messages[0]).toContain("Enter your verification code");
    expect(host.messages[0]).toContain("phone or email");
    fixture.check = undefined;
    await vi.advanceTimersByTimeAsync(450);
    expect(host.messages.at(-1)).toContain("Scroll down and click “Show QR”");
    expect([...stages]).toEqual(["verification", "manual-reveal"]);
    fixture.now += 2000;
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.messages).toHaveLength(2);
    expect(host.messages[1]).toContain("Show QR");
    fixture.now += 8000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.messages).toHaveLength(2);
    expect(host.messages[1]).toContain("Scroll down");
    fixture.waiting = false;
    await vi.advanceTimersByTimeAsync(1800);
    expect(host.messages).toHaveLength(3);
    expect(host.messages[2]).toContain("Testing sign-in");
    const data = await result;
    expect(data?.reveal).toBe("prompted");
    finishHujiTrial(22, { trialId: data!.trialId!, success: true });
    expect(host.closed).toBe(true);
  } finally {
    fixture.waiting = false;
    fixture.check = undefined;
    fixture.current?.destroy();
    vi.useRealTimers();
  }
});

it.each(["throws", "stalls"])(
  "reports a page check that %s, then accepts a late result once",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const pending = Promise.withResolvers<unknown>();
      fixture.check = vi.fn(async () => {
        if (mode === "throws") throw new Error("private page text");
        return pending.promise;
      });
      const { host, result, stages } = await open("");
      await vi.advanceTimersByTimeAsync(450);
      fixture.now += 9500;
      await vi.advanceTimersByTimeAsync(1800);
      expect(host.messages).toHaveLength(1);
      expect(host.messages[0]).toContain("can’t read this page");
      expect([...stages]).toEqual([mode === "throws" ? "page-error" : "page-stalled"]);
      if (mode === "stalls") expect(fixture.check).toHaveBeenCalledTimes(1);
      fixture.check = undefined;
      pending.resolve({
        setup: { uris: [], images: [{ width: 1, height: 1, bits: "0" }] },
        pin: "1234",
      });
      await vi.advanceTimersByTimeAsync(1500);
      expect(host.messages).toHaveLength(2);
      expect(host.messages[1]).toContain("Testing sign-in");
      expect([...stages].slice(1)).toEqual(["image", "trial"]);
      const data = await result;
      finishHujiTrial(22, { trialId: data!.trialId!, success: true });
      expect(host.closed).toBe(true);
    } finally {
      fixture.check = undefined;
      fixture.current?.destroy();
      vi.useRealTimers();
    }
  },
);
it("keeps listening for the owner after a slow trial", async () => {
  vi.useFakeTimers();
  try {
    const { host, result } = await open("");
    await vi.advanceTimersByTimeAsync(500);
    const trialId = (await result)!.trialId!;
    await vi.advanceTimersByTimeAsync(75_000);
    expect(host.messages.at(-1)).toContain("Still waiting");
    expect(host.closed).toBe(false);
    finishHujiTrial(23, { trialId, success: true });
    expect(host.closed).toBe(false);
    finishHujiTrial(22, { trialId, success: true });
    expect(host.closed).toBe(true);
  } finally {
    fixture.current?.destroy();
    vi.useRealTimers();
  }
});
it("distinguishes a stopped test from a rejected code and keeps the setup page open", async () => {
  const { host, result } = await open("");
  try {
    const trialId = (await result)!.trialId!;
    finishHujiTrial(22, { trialId, success: false, stop: "form" });
    expect(host.closed).toBe(false);
    expect(host.messages.at(-1)).toContain("With OTP");
    expect(host.messages.at(-1)).toContain("No code was sent");
  } finally {
    host.destroy();
  }
});

it("never puts page responses into diagnostics", async () => {
  vi.useFakeTimers();
  try {
    fixture.check = async () => "private page response";
    const { host, result, stages } = await open("");
    await vi.advanceTimersByTimeAsync(1800);
    expect([...stages]).toEqual(["unrecognized"]);
    expect(host.messages).toHaveLength(0);
    fixture.now += 9500;
    await vi.advanceTimersByTimeAsync(900);
    expect(host.messages).toHaveLength(1);
    expect(host.messages[0]).toContain("Follow HUJI’s instructions");
    expect(host.messages[0]).not.toContain("private");
    fixture.check = async () => "details";
    await vi.advanceTimersByTimeAsync(900);
    expect(host.messages.at(-1)).toContain("Verify your identity with HUJI");
    expect(host.messages.at(-1)).toContain("Send verification code");
    expect([...stages]).toEqual(["unrecognized", "details"]);
    host.dismiss(false);
    expect(await result).toBeNull();
  } finally {
    fixture.check = undefined;
    vi.useRealTimers();
  }
});

it.each([
  ["capture-invalid", { setup: "private response" }],
  ["no-pixels", { setup: { uris: [], images: [] }, pin: "1234" }],
  [
    "unreadable",
    { setup: { uris: [], images: [{ width: 1, height: 1, bits: "0" }] }, pin: "1234" },
  ],
] as const)(
  "identifies %s without exposing the page response or starting a trial",
  async (reason, response) => {
    vi.useFakeTimers();
    try {
      fixture.check = async () => response;
      const { host, result, stages } = await open("");
      fixture.uri = "";
      await vi.advanceTimersByTimeAsync(450);
      fixture.now += 9500;
      await vi.advanceTimersByTimeAsync(900);
      expect([...stages]).toEqual(["image", reason]);
      expect(host.messages).toHaveLength(1);
      expect(host.messages[0]).toContain("Couldn’t read the setup");
      host.dismiss(false);
      expect(await result).toBeNull();
    } finally {
      fixture.check = undefined;
      fixture.current?.destroy();
      vi.useRealTimers();
    }
  },
);

it("groups early exits by the step reached without any page data", () => {
  expect(hujiClosedAt(undefined)).toBe("starting");
  expect(hujiClosedAt("details")).toBe("details");
  expect(hujiClosedAt("verification")).toBe("verification");
  expect(hujiClosedAt("manual-reveal")).toBe("reveal");
  expect(hujiClosedAt("unreadable")).toBe("capture");
  expect(hujiClosedAt("manual-pin")).toBe("manual_pin");
  expect(hujiClosedAt("page-error")).toBe("page_issue");
  expect(hujiClosedAt("loading")).toBe("loading");
  expect(hujiClosedAt("page-changed")).toBe("loading");
  expect(hujiClosedAt("fill-error")).toBe("internal");
});

it.each(["darwin", "linux"] as const)(
  "only opens Messages from the Mac verification guide on request (%s)",
  async (platform) => {
    vi.useFakeTimers();
    fixture.openMessages.mockClear();
    fixture.focusPage.mockClear();
    try {
      fixture.check = async () => "verification";
      const { host, result } = await open("", platform);
      host.messagesLink();
      await vi.advanceTimersByTimeAsync(500);
      expect(host.guide).toContain('id="messages"');
      expect(host.guide).not.toContain("scient.invalid/paste");
      expect(host.messages[0]).toContain(
        `querySelector("#messages").hidden=${platform !== "darwin"}`,
      );
      expect(fixture.openMessages).not.toHaveBeenCalled();
      expect(fixture.focusPage).not.toHaveBeenCalled();
      host.messagesLink();
      if (platform === "darwin") {
        expect(fixture.openMessages).toHaveBeenCalledWith("/System/Applications/Messages.app");
        expect(fixture.focusPage).not.toHaveBeenCalled();
        host.emit("focus");
        expect(fixture.focusPage).toHaveBeenCalledOnce();
        expect(host.messages.at(-1)).toContain("Enter your verification code");
        expect(host.messages).toHaveLength(1);
        host.emit("focus");
        expect(fixture.focusPage).toHaveBeenCalledOnce();
        // If HUJI advances while Messages is open, leave the new step alone.
        host.messagesLink();
      } else expect(fixture.openMessages).not.toHaveBeenCalled();
      fixture.check = async () => "reveal-requested";
      await vi.advanceTimersByTimeAsync(500);
      expect(host.messages.at(-1)).toContain("Looking for the QR code");
      host.messagesLink();
      host.emit("focus");
      expect(fixture.focusPage).toHaveBeenCalledTimes(platform === "darwin" ? 1 : 0);
      fixture.check = undefined;
      await vi.advanceTimersByTimeAsync(500);
      host.messagesLink();
      host.emit("focus");
      expect(fixture.openMessages).toHaveBeenCalledTimes(platform === "darwin" ? 2 : 0);
      expect(fixture.focusPage).toHaveBeenCalledTimes(platform === "darwin" ? 1 : 0);
      const data = await result;
      expect(data?.reveal).toBe("requested");
      finishHujiTrial(22, { trialId: data!.trialId!, success: true });
    } finally {
      fixture.check = undefined;
      if (fixture.current && !fixture.current.closed) fixture.current.destroy();
      vi.useRealTimers();
    }
  },
);

it("offers manual entry if macOS cannot open Messages", async () => {
  vi.useFakeTimers();
  fixture.focusPage.mockClear();
  try {
    fixture.check = async () => "verification";
    const { host, result } = await open("");
    await vi.advanceTimersByTimeAsync(500);
    fixture.openMessages.mockResolvedValueOnce("private error");
    host.messagesLink();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.messages.at(-1)).toContain("Can’t open Messages");
    expect(host.messages.at(-1)).not.toContain("private error");
    host.emit("focus");
    expect(fixture.focusPage).not.toHaveBeenCalled();
    host.destroy();
    expect(await result).toBeNull();
  } finally {
    fixture.check = undefined;
    vi.useRealTimers();
  }
});
