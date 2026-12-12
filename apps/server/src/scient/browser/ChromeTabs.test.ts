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
  const borrowed: string[] = [];
  const releases: string[] = [];
  const loans: AbortController[] = [];
  const tabs = new ChromeTabs(
    async () => profiles,
    async (port, profile, target, grant, foreground, lifetime) => {
      loans.push(lifetime);
      borrowed.push([port, profile, target, grant, foreground].join("/"));
      return {
        page: { url: () => base.url, on: () => {} } as unknown as Page,
        cdp: {} as CDPSession,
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
  ) =>
    (await tabs.invoke(
      { scope: caller, operation, input, ...(tabId ? { tabId } : {}) },
      new AbortController().signal,
    )) as PreviewAutomationStatus;
  const choose = async () =>
    (await invoke("status", undefined, { browser: "chrome" })).tabs![3]!.tabId;
  return { invoke, choose, profiles, borrowed, loans, releases };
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
  await expect(choose()).rejects.toThrow("Multiple relays");
});
