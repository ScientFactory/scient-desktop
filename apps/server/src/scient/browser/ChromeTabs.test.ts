// @effect-diagnostics nodeBuiltinImport:off -- Local relay registry and Playwright event fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeEvents from "node:events";
import { chromeRegistries } from "./ChromeRelay.ts";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import {
  EnvironmentId,
  ThreadId,
  ProviderInstanceId,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import type { Page, CDPSession } from "playwright-core";
import type { PreviewAutomationInvokeInput } from "../../mcp/PreviewAutomationBroker.ts";
import { ChromeTabs, targetsChrome } from "./ChromeTabs.ts";

const scope = {
  environmentId: EnvironmentId.make("test"),
  threadId: ThreadId.make("test"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerSessionId: "session",
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};

function fixture() {
  const base = { title: "Same", url: "https://example.test/", active: true, windowId: 1 };
  const profiles = ["first", "second"].map((id) => ({
    port: 123,
    profile: {
      name: "Lab",
      id,
      grant: "initial",
      tabs: [
        { ...base, targetId: "PAGEtest.1" },
        { ...base, targetId: "PAGEtest.2" },
      ],
    },
  }));
  const page = Object.assign(new NodeEvents.EventEmitter(), {
    url: () => base.url,
    evaluate: async () => false,
    locator: () => ({ count: async () => 0 }),
  });
  const commands: string[] = [];
  const cdp = Object.assign(new NodeEvents.EventEmitter(), {
    send: async (method: string) => {
      commands.push(method);
    },
  });
  const borrowed: string[] = [];
  const releases: string[] = [];
  const loans: AbortController[] = [];
  const tabs = new ChromeTabs(
    async () => profiles,
    async (port, profile, target, grant, foreground, lifetime) => {
      loans.push(lifetime);
      borrowed.push([port, profile, target, grant, foreground].join("/"));
      return {
        page: page as unknown as Page,
        cdp: cdp as unknown as CDPSession,
        release: async () => {
          lifetime.abort();
          releases.push(target);
        },
      };
    },
  );
  const invoke = async (
    operation: PreviewAutomationInvokeInput["operation"],
    tabId?: string,
    input: object = {},
    caller = scope,
    timeoutMs = 15000,
  ) =>
    (await tabs.invoke(
      { scope: caller, operation, input, timeoutMs, ...(tabId ? { tabId } : {}) },
      new AbortController().signal,
    )) as PreviewAutomationStatus;
  const choose = async () =>
    (await invoke("status", undefined, { browser: "chrome" })).tabs![3]!.tabId;
  return { invoke, choose, profiles, borrowed, loans, releases, page, cdp, commands };
}

it("keeps ordinary status, opens and account checks entirely on the existing broker path", () => {
  expect(targetsChrome({ scope, operation: "status", input: {} })).toBe(false);
  expect(targetsChrome({ scope, operation: "open", input: { url: "https://example.test/" } })).toBe(
    false,
  );
  expect(targetsChrome({ scope, operation: "status", input: { browser: "chrome" } })).toBe(true);
  expect(targetsChrome({ scope, operation: "click", input: {}, tabId: "chrome:tab:test" })).toBe(
    true,
  );
});

it("binds the exact selection and handle to one caller and releases without closing the page", async () => {
  const { choose, invoke, borrowed, releases } = fixture();
  const pick = await choose();
  expect((await invoke("status", pick)).tabs?.[0]?.profileId).toBe("second");
  await expect(invoke("open", pick, { profileId: "first" })).rejects.toThrow();
  await expect(invoke("open", pick, { url: "https://other.test/" })).rejects.toThrow();
  const { tabId } = await invoke("open", pick, { profileId: "second" });
  expect(borrowed).toEqual(["123/second/PAGEtest.2/initial/true"]);
  expect(tabId).not.toBe(pick);
  for (const other of [
    { ...scope, providerInstanceId: ProviderInstanceId.make("claude") },
    { ...scope, threadId: ThreadId.make("two") },
    { ...scope, providerSessionId: "two" },
  ]) {
    for (const operation of ["status", "click", "close"] as const)
      await expect(invoke(operation, tabId!, {}, other)).rejects.toThrow("unavailable");
  }
  await expect(invoke("open", pick)).rejects.toThrow("unavailable");
  await invoke("close", tabId!);
  expect(releases).toEqual(["PAGEtest.2"]);
  await expect(invoke("status", tabId!)).rejects.toThrow("unavailable");
});

it("invalidates a disconnected handle, a stale grant and an ambiguous relay", async () => {
  const { choose, profiles, invoke, loans, borrowed } = fixture();
  const { tabId } = await invoke("open", await choose(), { open: false });
  expect(borrowed).toEqual(["123/second/PAGEtest.2/initial/false"]);
  loans[0]!.abort();
  await expect(invoke("status", tabId!)).rejects.toThrow("unavailable");
  const pick = await choose();
  profiles[1]!.profile.grant = "new";
  await expect(invoke("status", pick)).rejects.toThrow("changed");
  await expect(invoke("open", pick)).rejects.toThrow("unavailable");
  profiles.push(profiles[1]!);
  const remaining = await invoke("status", undefined, { browser: "chrome" });
  expect(remaining.profiles?.map((p) => p.id)).toEqual(["first"]);
  expect(remaining.accountsNote).toContain("Multiple relays");
  expect(remaining.accountsNote).toContain("Preserve unsaved work");
  profiles.push(profiles[0]!);
  const ambiguous = await invoke("status", undefined, { browser: "chrome" });
  expect(ambiguous.profiles).toEqual([]);
  expect(ambiguous.accountsNote).toContain("Quit the extra");
  expect(ambiguous.accountsNote).not.toContain("No shared");
});

it("shows a background tab only when the owner requests it and bounds locator scrolls", async () => {
  const { invoke, choose, commands, page, borrowed } = fixture();
  const { tabId } = await invoke("open", await choose(), { open: false });
  page.evaluate = async () => true;
  await expect(invoke("scroll", tabId!, { deltaY: 10 })).rejects.toThrow("preview_open");
  await invoke("open", tabId!, { open: false });
  await expect(
    invoke("open", tabId!, {}, { ...scope, providerSessionId: "other" }),
  ).rejects.toThrow("unavailable");
  expect(commands).toEqual([]);
  expect((await invoke("open", tabId!)).tabId).toBe(tabId);
  expect(commands).toEqual(["Page.bringToFront"]);
  expect(borrowed).toHaveLength(1);
  let budget = 0;
  page.evaluate = async () => false;
  Object.assign(page, {
    locator: () => ({
      evaluate: async (_fn: unknown, _delta: unknown, options: { timeout: number }) => {
        budget = options.timeout;
        throw new Error("Locator timed out");
      },
    }),
  });
  await expect(
    invoke("scroll", tabId!, { locator: "#missing", deltaY: 1 }, scope, 100),
  ).rejects.toThrow("Locator timed out");
  expect(budget).toBeGreaterThan(0);
  expect(budget).toBeLessThanOrEqual(100);
  await invoke("close", tabId!);
});

it("allows a slow picker lookup to use the remaining action budget", async () => {
  vi.useFakeTimers();
  try {
    const { invoke, choose, page, cdp } = fixture();
    const { tabId } = await invoke("open", await choose());
    Object.assign(page, {
      keyboard: {
        press: async () => {
          cdp.emit("Page.fileChooserOpened");
        },
      },
    });
    const key = invoke("press", tabId!, { key: "Enter" }, scope, 2000);
    await vi.advanceTimersByTimeAsync(1500);
    page.emit("filechooser", { isMultiple: () => true });
    await key;
    expect((await invoke("status", tabId!)).fileChooser?.multiple).toBe(true);
    expect(page.listenerCount("filechooser")).toBe(0);
    expect(cdp.listenerCount("Page.fileChooserOpened")).toBe(0);
    await invoke("close", tabId!);
  } finally {
    vi.useRealTimers();
  }
});

it("expires a queued key without sending it or releasing the current action", async () => {
  const { invoke, choose, page, cdp } = fixture();
  const { tabId } = await invoke("open", await choose());
  const done = Promise.withResolvers<void>();
  let presses = 0;
  Object.assign(page, {
    keyboard: {
      press: async () => {
        presses++;
        await done.promise;
      },
    },
  });
  const key = invoke("press", tabId!, { key: "Enter" });
  await expect(invoke("press", tabId!, { key: "Enter" }, scope, 50)).rejects.toThrow("queue");
  done.resolve();
  await key;
  await invoke("scroll", tabId!, { deltaY: 1 });
  expect(presses).toBe(1);
  expect(page.listenerCount("filechooser")).toBe(0);
  expect(cdp.listenerCount("Page.fileChooserOpened")).toBe(0);
  await invoke("close", tabId!);
});

it("keeps the same tab after an ordinary wait timeout and recovers the caller's active handle", async () => {
  const { invoke, choose, page, loans } = fixture();
  const { tabId } = await invoke("open", await choose());
  await expect(invoke("waitFor", tabId!, { selector: "#missing" }, scope, 50)).rejects.toThrow(
    "Waited",
  );
  expect(loans[0]?.signal.aborted).toBe(false);
  expect(page.listenerCount("filechooser")).toBe(0);
  const listed = await invoke("status", undefined, { browser: "chrome" });
  expect(listed.tabs).toHaveLength(4);
  expect(listed.tabs?.find((tab) => tab.ownedByCaller)?.tabId).toBe(tabId);
  expect((await invoke("open", tabId!)).tabId).toBe(tabId);
  await invoke("close", tabId!);
});

it("reopens a dialog outside the action queue, rejects new input and clears a human answer", async () => {
  const { invoke, choose, page, cdp, loans } = fixture();
  const { tabId } = await invoke("open", await choose());
  const accepted = Promise.withResolvers<void>();
  let presses = 0;
  Object.assign(page, {
    keyboard: {
      press: async () => {
        presses++;
        page.emit("dialog", {
          type: () => "confirm",
          message: () => "Continue?",
          defaultValue: () => "",
          accept: () => accepted.resolve(),
        });
        await accepted.promise;
      },
    },
  });
  const press = await invoke("press", tabId!, { key: "Enter" });
  expect(press.dialog?.message).toBe("Continue?");
  expect(page.listenerCount("filechooser")).toBe(1);
  expect((await invoke("open", tabId!, {}, scope, 100)).dialog).toEqual(press.dialog);
  await expect(invoke("press", tabId!, { key: "Enter" }, scope, 100)).rejects.toThrow(
    "preview_dialog",
  );
  expect(loans[0]?.signal.aborted).toBe(false);
  await invoke("dialog", tabId!, { accept: true });
  await invoke("scroll", tabId!, { deltaY: 1 });
  expect(presses).toBe(1);
  expect(page.listenerCount("filechooser")).toBe(0);
  page.emit("dialog", { type: () => "alert", message: () => "Done", defaultValue: () => "" });
  expect((await invoke("status", tabId!)).dialog?.message).toBe("Done");
  cdp.emit("Page.javascriptDialogClosed");
  expect((await invoke("status", tabId!)).dialog).toBeNull();
  await invoke("close", tabId!);
});

it("restarts the stalled-action timer after a human answers a blocking dialog", async () => {
  vi.useFakeTimers();
  const done = Promise.withResolvers<void>();
  try {
    const { invoke, choose, page, cdp, loans } = fixture();
    const { tabId } = await invoke("open", await choose());
    Object.assign(page, {
      keyboard: {
        press: async () => {
          page.emit("dialog", {
            type: () => "alert",
            message: () => "Pause",
            defaultValue: () => "",
          });
          await done.promise;
        },
      },
    });
    await invoke("press", tabId!, { key: "Enter" }, scope, 100);
    await vi.advanceTimersByTimeAsync(6000);
    expect(loans[0]?.signal.aborted).toBe(false);
    cdp.emit("Page.javascriptDialogClosed");
    await vi.advanceTimersByTimeAsync(5100);
    expect(loans[0]?.signal.aborted).toBe(true);
  } finally {
    done.resolve();
    vi.useRealTimers();
  }
});

it("resolves configured standalone and managed Agent registries on the server only", async () => {
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "chrome-registry-"));
  try {
    const instance = NodePath.join(home, "state", "scient-agent", "instances", "work");
    await NodeFSP.mkdir(instance, { recursive: true });
    const endpoint = (root: string) => NodePath.join(root, "browser-relay", "endpoints");
    expect(
      await chromeRegistries(
        home,
        { SCIENT_AGENT_CONFIG_DIR: "alternate" },
        NodePath.join(home, "state"),
      ),
    ).toEqual([endpoint(NodePath.join(home, "alternate")), endpoint(instance)]);
    expect(
      await chromeRegistries(home, { SCIENT_AGENT_ROOT: instance }, NodePath.join(home, "state")),
    ).toEqual([endpoint(instance)]);
    expect(await chromeRegistries(home, { SCIENT_AGENT_ROOT: "relative" })).toEqual([
      endpoint(NodePath.join(home, ".scient-agent")),
    ]);
  } finally {
    await NodeFSP.rm(home, { recursive: true, force: true });
  }
});
