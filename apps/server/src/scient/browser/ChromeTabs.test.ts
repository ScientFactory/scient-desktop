// @effect-diagnostics nodeBuiltinImport:off -- Local relay registry and Playwright event fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeEvents from "node:events";
import { chromeRegistries } from "./ChromeRelay.ts";
import { expect, it } from "@effect/vitest";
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
  const cdp = new NodeEvents.EventEmitter();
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
  return { invoke, choose, profiles, borrowed, loans, releases, page, cdp };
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

it("answers a blocking dialog outside the action queue, drops an expired waiter and clears a human answer", async () => {
  const { invoke, choose, page, cdp, loans } = fixture();
  const { tabId } = await invoke("open", await choose());
  const started = Promise.withResolvers<void>();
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
        started.resolve();
        await accepted.promise;
      },
    },
  });
  const press = invoke("press", tabId!, { key: "Enter" });
  await started.promise;
  expect(page.listenerCount("filechooser")).toBe(1);
  await expect(invoke("press", tabId!, { key: "Enter" }, scope, 50)).rejects.toThrow("queue");
  expect(loans[0]?.signal.aborted).toBe(false);
  await invoke("dialog", tabId!, { accept: true });
  await press;
  expect(presses).toBe(1);
  expect(page.listenerCount("filechooser")).toBe(0);
  page.emit("dialog", { type: () => "alert", message: () => "Done", defaultValue: () => "" });
  expect((await invoke("status", tabId!)).dialog?.message).toBe("Done");
  cdp.emit("Page.javascriptDialogClosed");
  expect((await invoke("status", tabId!)).dialog).toBeNull();
  await invoke("close", tabId!);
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
