// oxlint-disable effecttsgo/node-builtin-import -- Local relay registry and Playwright event fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import * as NodeEvents from "node:events";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { chromeRegistries, connectChrome, type ChromeProfile } from "./ChromeRelay.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { makeHarness } from "../accounts/Accounts.testkit.ts";
import { vi } from "vite-plus/test";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import { chromium, type Page, type CDPSession } from "playwright-core";
import type { PreviewAutomationInvokeInput } from "../../mcp/PreviewAutomationBroker.ts";
import { SessionControl } from "../../preview/SessionControl.ts";
import { BrowserActivity } from "./BrowserActivity.ts";
import { typeAndObserve } from "./BrowserActivity.testkit.ts";
import { HumanControl } from "./HumanControl.ts";
import { ChromeTabs, newChromeLifetime, targetsChrome } from "./ChromeTabs.ts";

const scope = {
  environmentId: EnvironmentId.make("test"),
  threadId: ThreadId.make("test"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerSessionId: "session",
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};

const chromeId = "chrome-0123456789abcdef0123456789abcdef";

function fixture(chromeLifetime?: AbortController, cancelOnConnect?: AbortController) {
  const base = { title: "Same", url: "https://example.test/", active: true, windowId: 1 };
  const profiles: Array<{ port: number; profile: ChromeProfile }> = ["first", "second"].map(
    (id) => ({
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
    }),
  );
  const page = Object.assign(new NodeEvents.EventEmitter(), {
    url: () => base.url,
    frames: () => [{}],
    evaluate: async () => false,
    locator: () => ({ count: async () => 0 }),
    // A page with nothing to scroll under the wheel.
    evaluateHandle: async () => ({
      evaluate: async (read: (scrollers: unknown) => unknown) =>
        read({ at: { x: 0, y: 0 }, elements: [] }),
      [Symbol.asyncDispose]: async () => {},
    }),
    mouse: { move: async () => {}, wheel: async () => {} },
  });
  const commands: string[] = [];
  const cdp = Object.assign(new NodeEvents.EventEmitter(), {
    send: async (method: string) => {
      commands.push(method);
    },
  });
  const borrowed: string[] = [];
  const created: string[] = [];
  const releases: string[] = [];
  const loans: AbortController[] = [];
  const tabs = new ChromeTabs(
    async () => profiles,
    "linux",
    async (port, profile, target, grant, foreground, lifetime) => {
      loans.push(lifetime);
      cancelOnConnect?.abort();
      const targetId = "targetId" in target ? target.targetId : "PAGEtest.created";
      if ("url" in target) created.push([port, profile, target.url, grant, foreground].join("/"));
      else borrowed.push([port, profile, targetId, grant, foreground].join("/"));
      return {
        targetId,
        title: base.title,
        page: page as unknown as Page,
        cdp: cdp as unknown as CDPSession,
        release: async (close) => {
          lifetime.abort();
          releases.push(close ? "close:" + targetId : targetId);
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
      {
        ...(operation === "open" && chromeLifetime ? { chromeLifetime } : {}),
        scope: caller,
        operation,
        input,
        timeoutMs,
        ...(tabId ? { tabId } : {}),
      },
      cancelOnConnect?.signal ?? new AbortController().signal,
    )) as PreviewAutomationStatus;
  const choose = async () =>
    (await invoke("status", undefined, { browser: "chrome" })).tabs![3]!.tabId;
  const list = () => invoke("status", undefined, { browser: "chrome" });
  const preflight = async (caller = scope) => {
    const { chromeListing } = (await invoke(
      "status",
      undefined,
      { browser: "chrome", profileId: chromeId },
      caller,
    )) as PreviewAutomationStatus & { chromeListing: string };
    return { profileId: chromeId, url: base.url, chromeListing };
  };
  const create = async () => invoke("open", undefined, await preflight());
  return {
    invoke,
    choose,
    list,
    preflight,
    create,
    profiles,
    borrowed,
    created,
    loans,
    releases,
    page,
    cdp,
    commands,
  };
}

it("keeps ordinary status, opens and account checks entirely on the existing broker path", () => {
  expect(targetsChrome({ scope, operation: "status", input: {} })).toBe(false);
  expect(targetsChrome({ scope, operation: "open", input: { url: "https://example.test/" } })).toBe(
    false,
  );
  expect(targetsChrome({ scope, operation: "status", input: { browser: "chrome" } })).toBe(true);
  for (const profileId of [
    "chrome-work",
    chromeId.toUpperCase(),
    chromeId.slice(0, -1),
    chromeId + "0",
  ])
    expect(targetsChrome({ scope, operation: "open", input: { profileId } })).toBe(false);
  expect(targetsChrome({ scope, operation: "open", input: { profileId: chromeId } })).toBe(true);
  expect(targetsChrome({ scope, operation: "click", input: {}, tabId: "chrome:tab:test" })).toBe(
    true,
  );
});

it("creates in the exact listed profile without an existing tab and closes only its own page", async () => {
  const { invoke, profiles, list, preflight, borrowed, created, releases } = fixture();
  const profile = profiles[1]!.profile;
  Object.assign(profile, { id: chromeId, tabs: [], canCreate: true });
  await expect(preflight()).rejects.toThrow("preview_status");
  const inventory = await list();
  expect(inventory.profiles).toContainEqual({ id: chromeId, name: "Lab" });
  expect(inventory.accountsNote).toContain("preview_open(url, profileId)");
  expect(JSON.stringify(inventory)).not.toContain("initial");
  const input = { ...(await preflight()), open: false };
  const other = { ...scope, providerSessionId: "other" };
  await expect(invoke("open", undefined, input, other)).rejects.toThrow("preview_status");
  await expect(invoke("open", undefined, { ...input, url: undefined })).rejects.toThrow("URL");
  await expect(invoke("open", undefined, { ...input, url: "file:///private" })).rejects.toThrow();
  const { tabId } = await invoke("open", undefined, input);
  expect(created).toEqual(["123/" + chromeId + "/https://example.test//initial/false"]);
  expect(borrowed).toHaveLength(0);
  expect(tabId).toMatch(/^chrome:tab:/);
  profile.tabs.push({ ...profiles[0]!.profile.tabs[0]!, targetId: "PAGEtest.created" });
  expect((await list()).tabs?.filter((tab) => tab.profileId === chromeId)).toMatchObject([
    { tabId, ownedByCaller: true },
  ]);
  await expect(invoke("close", tabId!, {}, other)).rejects.toThrow("unavailable");
  expect(releases).toEqual([]);
  await invoke("close", tabId!);
  expect(releases).toEqual(["close:PAGEtest.created"]);
});

it("rejects stale, revoked, ambiguous and borrow-only listings without switching profiles", async () => {
  const { invoke, list, preflight, create, profiles, created, borrowed } = fixture();
  const relay = profiles[1]!;
  relay.profile.id = chromeId;
  expect((await list()).accountsNote).toContain("Update Scient Agent");
  await expect(create()).rejects.toThrow("Update");
  relay.profile.canCreate = true;
  await list();
  const beforeAsk = await preflight();
  relay.profile.grant = "new";
  await expect(create()).rejects.toThrow("changed");
  await list();
  await expect(invoke("open", undefined, beforeAsk)).rejects.toThrow("preview_status");
  relay.port++;
  await expect(create()).rejects.toThrow("changed");
  await list();
  relay.profile.canCreate = false;
  await expect(create()).rejects.toThrow("changed");
  relay.profile.canCreate = true;
  profiles.push(relay);
  await expect(create()).rejects.toThrow("changed");
  profiles.pop();
  profiles.pop();
  await expect(create()).rejects.toThrow("changed");
  expect(created).toEqual([]);
  expect(borrowed).toEqual([]);
});

it("closes only a created tab when cancelled between connecting and issuing its handle", async () => {
  for (const created of [true, false]) {
    const { profiles, list, create, choose, invoke, releases, loans } = fixture(
      undefined,
      new AbortController(),
    );
    Object.assign(profiles[1]!.profile, { id: chromeId, canCreate: true });
    await list();
    await expect(created ? create() : invoke("open", await choose())).rejects.toThrow();
    expect(loans[0]?.signal.aborted).toBe(true);
    expect(releases).toEqual(created ? ["close:PAGEtest.created"] : []);
  }
});

it("drops active Chrome handles on Accounts revocation without closing the user's page", async () => {
  for (const created of [true, false]) {
    const lifetime = new AbortController();
    const { profiles, list, create, choose, invoke, loans, releases } = fixture(lifetime);
    Object.assign(profiles[1]!.profile, { id: chromeId, canCreate: true });
    await list();
    const { tabId } = created ? await create() : await invoke("open", await choose());
    lifetime.abort();
    expect(loans[0]?.signal.aborted).toBe(true);
    await expect(invoke("status", tabId!)).rejects.toThrow("unavailable");
    expect(releases).toEqual([]);
  }
});

it("drops created handles on disconnect and idle expiry without closing their pages", async () => {
  vi.useFakeTimers();
  try {
    const { invoke, list, create, profiles, loans, releases } = fixture();
    Object.assign(profiles[1]!.profile, { id: chromeId, canCreate: true });
    await list();
    const first = await create();
    loans[0]!.abort();
    await expect(invoke("close", first.tabId!)).rejects.toThrow("unavailable");
    const second = await create();
    await vi.advanceTimersByTimeAsync(600000);
    await expect(invoke("close", second.tabId!)).rejects.toThrow("unavailable");
    expect(releases).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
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
      scrollIntoViewIfNeeded: async (options: { timeout: number }) => {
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

/** A real disposable page. All navigation is fulfilled in-process and the loan
 * receives the same CDP activity observer as the installed-Chrome relay. */
async function localChromeLoan() {
  const browser = await chromium.launch({ headless: true });
  const lifetime = new AbortController();
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<input id="name"><p>Next</p>',
      }),
    );
    const url = "https://example.test/entry";
    await page.goto(url);
    const cdp = await page.context().newCDPSession(page);
    const activity = new BrowserActivity();
    const released: boolean[] = [];
    const tabs = new ChromeTabs(
      async () => [
        {
          port: 123,
          profile: { name: "Lab", id: chromeId, grant: "grant", canCreate: true, tabs: [] },
        },
      ],
      "linux",
      async (_port, _profile, _target, _grant, _foreground, lease, _download, _stop, watch) => {
        await watch!(page, cdp, activity);
        return {
          page,
          cdp,
          title: "Example",
          targetId: "synthetic",
          release: async (close) => {
            released.push(close);
            lease.abort();
          },
        };
      },
    );
    const call = (
      request: Omit<PreviewAutomationInvokeInput, "scope">,
      caller = scope,
      signal = new AbortController().signal,
    ) => tabs.invoke({ ...request, scope: caller }, signal) as Promise<PreviewAutomationStatus>;
    const list = () => call({ operation: "status", input: { browser: "chrome" } });
    await list();
    const listing = (await call({
      operation: "status",
      input: { browser: "chrome", profileId: chromeId },
    })) as PreviewAutomationStatus & { chromeListing: string };
    const tabId = (
      await call({
        operation: "open",
        chromeLifetime: lifetime,
        input: { url, profileId: chromeId, chromeListing: listing.chromeListing },
      })
    ).tabId!;
    const invoke = (operation: PreviewAutomationInvokeInput["operation"], input = {}) =>
      call({ operation, input, tabId });
    return {
      invoke,
      list,
      call,
      page,
      cdp,
      released,
      tabId,
      lifetime,
      [Symbol.asyncDispose]: async () => {
        lifetime.abort();
        await browser.close();
      },
    };
  } catch (error) {
    lifetime.abort();
    await browser.close();
    throw error;
  }
}

it("a Chrome write waits while the person types, masks their edit, and goes on once they pause", async () => {
  await using loan = await localChromeLoan();
  const { page, invoke, list, call, tabId, released } = loan;
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  await page.locator("#name").click();
  await typeAndObserve(loan.cdp, () => page.keyboard.type("a"));
  // While they type, the tab is theirs, and its page is not shown to agents.
  const status = await invoke("status");
  expect(status.control).toMatchObject({ owner: "human", ownedByCaller: false });
  expect(status.url).toBeNull();
  expect((await list()).tabs).toMatchObject([{ tabId, owner: "human", url: null }]);
  const press = vi.spyOn(page.keyboard, "press");
  let pressed = false;
  const running = invoke("press", { key: "Enter" }).then((result) => {
    pressed = true;
    return result;
  });
  // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- a short window that shows the step still waits for the person; nothing marks waiting
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(pressed).toBe(false);
  expect(press).not.toHaveBeenCalled();
  clock.mockReturnValue(3_000);
  await running;
  expect(press).toHaveBeenCalledTimes(1);
  // After a long use the agent looks before it acts.
  for (let typed = 4_000; typed <= 16_000; typed += 900) {
    clock.mockReturnValue(typed);
    await typeAndObserve(loan.cdp, () => page.keyboard.type("b"));
  }
  clock.mockReturnValue(20_000);
  const act = () => invoke("evaluate", { expression: "1 + 1" });
  await expect(act()).rejects.toThrow("person");
  await expect(
    call({ operation: "snapshot", tabId, input: {} }, { ...scope, providerSessionId: "other" }),
  ).rejects.toThrow("unavailable");
  await invoke("snapshot", { pixelsRequired: false });
  expect((await invoke("status")).control?.owner).toBe("agent");
  await expect(act()).resolves.toBe(2);
  await invoke("close");
  expect(released).toEqual([false]);
});

it("waits outside Chrome's queue and returns a fresh snapshot with the person's focused draft intact", async () => {
  await using loan = await localChromeLoan();
  const { page, invoke, released } = loan;
  using clock = vi.spyOn(performance, "now").mockReturnValue(0);
  await page.locator("#name").click();
  for (const [index, letter] of [..."draft"].entries()) {
    clock.mockReturnValue(index * 2_500);
    await typeAndObserve(loan.cdp, () => page.keyboard.type(letter));
  }
  const waiting = invoke("status", { waitForQuiet: true });
  await page.mouse.move(150, 120);
  clock.mockReturnValue(12_999);
  expect((await invoke("status")).control?.intervention).toBe("waiting");
  await expect(
    invoke("snapshot", { pixelsRequired: false, resumeAfterGesture: true }),
  ).rejects.toThrow("control");
  clock.mockReturnValue(13_000);
  expect((await waiting).control?.intervention).toBe("ready");
  const fresh = await invoke("snapshot", { pixelsRequired: false, resumeAfterGesture: true });
  expect(fresh).toMatchObject({ accessibilityTree: expect.stringContaining("draft") });
  expect(await page.locator("#name").inputValue()).toBe("draft");
  expect(await page.evaluate("document.activeElement.id")).toBe("name");
  expect((await invoke("status")).control?.owner).toBe("agent");
  await invoke("close");
  expect(released).toEqual([false]);
});

it("a Chrome click stays on the item it chose, and its reply says when that changed", async () => {
  await using loan = await localChromeLoan();
  const { page, invoke } = loan;
  const show = () =>
    page.evaluate(`{
      globalThis.sent = [];
      document.body.innerHTML = '<button id="mark" data-item="A">Save item A</button>';
      globalThis.draw = (item, label) => {
        const next = document.getElementById("mark").cloneNode(true);
        next.dataset.item = item;
        next.textContent = label;
        document.getElementById("mark").replaceWith(next);
      };
      document.onclick = (event) => sent.push(event.target.dataset.item);
    }`);
  const changing = (change: string) =>
    page.evaluate(`document.getElementById("mark").addEventListener("mousemove", () => ${change})`);

  await show();
  await changing(`draw("B", "Save item A")`);
  await expect(invoke("click", { selector: "#mark" })).rejects.toThrow(/was (?:not sent|stopped)/);
  await page.mouse.move(700, 500);

  await show();
  const { accessibilityTree } = (await invoke("snapshot", {
    pixelsRequired: false,
  })) as unknown as { accessibilityTree: string };
  await changing(`{ event.target.textContent = "Save item B"; event.target.dataset.item = "B"; }`);
  const ref = /\[ref=(\S+?)\]/.exec(accessibilityTree)![1]!;
  await expect(invoke("click", { locator: `aria-ref=${ref}` })).rejects.toMatchObject({
    detail: { targetChanged: true },
  });
  expect(await page.evaluate("sent")).toEqual([]);

  await invoke("click", { selector: "#mark" });
  expect(await page.evaluate("sent")).toEqual(["B"]);
});

it("a Chrome click that was sent is never reported as one to try again", async () => {
  await using loan = await localChromeLoan();
  const { page, call, tabId } = loan;
  const answer = Promise.withResolvers<void>();
  let orders = 0;
  await page.route("**/order", async (route) => {
    orders += 1;
    await answer.promise;
    await route.fulfill({ contentType: "text/html", body: "<p>Ordered</p>" });
  });
  await page.evaluate(
    `document.body.innerHTML = '<form method=post action=/order><button>Order</button></form>'`,
  );
  expect(
    await call({ operation: "click", tabId, timeoutMs: 2_000, input: { selector: "button" } }),
  ).toMatchObject({ observationWarning: expect.stringContaining("Do not click again") });
  answer.resolve();
  await page.waitForURL("**/order");
  expect(orders).toBe(1);
});

it("Stop ends a running loan without pressing a key or closing its page", async () => {
  await using loan = await localChromeLoan();
  const { page, invoke, call, tabId, lifetime, released } = loan;
  const stop = new AbortController();
  const checked = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const press = vi.spyOn(page.keyboard, "press");
  vi.spyOn(page, "evaluate").mockImplementationOnce(async () => {
    checked.resolve();
    await resume.promise;
    return false;
  });
  const running = call({ operation: "press", tabId, input: { key: "Enter" } }, scope, stop.signal);
  await checked.promise;
  stop.abort();
  resume.resolve();
  await expect(running).rejects.toThrow();
  expect(press).not.toHaveBeenCalled();
  expect(lifetime.signal.aborted).toBe(true);
  expect(page.isClosed()).toBe(false);
  expect(released).toEqual([]);
  await expect(invoke("status")).rejects.toThrow("unavailable");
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

function relayFixture() {
  const server = new NodeWS.WebSocketServer({ host: "127.0.0.1", port: 0 });
  const behavior: { failArm?: boolean; onArm?: () => void } = {};
  const commands: { method: string; params: Record<string, unknown> }[][] = [];
  const url = "https://example.test/";
  const frame = {
    id: "MAIN",
    loaderId: "loader",
    url,
    securityOrigin: "https://example.test",
    mimeType: "text/html",
  };
  server.on("connection", (socket) => {
    const calls: (typeof commands)[number] = [];
    commands.push(calls);
    socket.on("message", (data) => {
      const { id, method, params } = JSON.parse(String(data));
      calls.push({ method, params });
      if (behavior.onArm && method === "OMP.armDownloads") {
        behavior.onArm();
        return;
      }
      if (behavior.failArm && method === "OMP.armDownloads") {
        socket.send(JSON.stringify({ id, error: { message: "failed to arm" } }));
        return;
      }
      const result =
        method === "Scient.send"
          ? { value: params.method === "Page.getFrameTree" ? { frameTree: { frame } } : {} }
          : {
              title: "Example",
              url,
              userAgent: "Chrome/140.0.0.0",
              ...(method === "Scient.create" ? { targetId: "PAGEtest.3" } : {}),
            };
      socket.send(JSON.stringify({ id, result }));
    });
  });
  const listening = new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", resolve);
  });
  const close = async () => {
    for (const socket of server.clients) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { server, commands, url, behavior, listening, close };
}

it("stamps each injected Chrome press and holds later writes while a person types", async () => {
  const { server, commands, listening, close } = relayFixture();
  const lifetime = new AbortController();
  try {
    await listening;
    const address = server.address();
    if (!address || typeof address !== "object") throw new Error("No relay address.");
    const human = new HumanControl(new SessionControl("owner"));
    const lease = await connectChrome(
      address.port,
      chromeId,
      { targetId: "PAGEtest.2" },
      "grant",
      false,
      lifetime,
      () => {},
      undefined,
      (page, cdp, activity) => activity.watch(page, cdp, human, lifetime.signal),
    );
    const send = (stamp: number) => {
      for (const client of server.clients)
        client.send(
          JSON.stringify({
            method: "Scient.event",
            params: {
              method: "Runtime.bindingCalled",
              params: {
                name: "__scientBrowserActivity",
                payload: JSON.stringify(["keydown", stamp, false, false]),
              },
            },
          }),
        );
    };
    const key = { key: "a", type: "rawKeyDown" } as const;
    await lease.cdp.send("Input.dispatchKeyEvent", key);
    const sent = commands[0]!.findLast((entry) => entry.params.method === "Input.dispatchKeyEvent");
    if (!sent) throw new Error("The relay did not receive the key.");
    const stamp = (sent.params.params as { timestamp: number }).timestamp;
    expect(stamp).toBeGreaterThan(0);
    send(stamp * 1000);
    await lease.cdp.send("Page.getFrameTree");
    expect(human.paused).toBe(false);
    send(stamp * 1000 + 1);
    await lease.cdp.send("Page.getFrameTree");
    expect(human.paused).toBe(true);
    const keys = () =>
      commands[0]!.filter((entry) => entry.params.method === "Input.dispatchKeyEvent").length;
    // The agent's next key waits for the person to pause, then goes.
    const held = lease.cdp.send("Input.dispatchKeyEvent", key);
    // oxlint-disable-next-line t3code/no-real-time-wait-in-tests, effecttsgo/global-timers -- a short window that shows the step still waits for the person; nothing marks waiting
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(keys()).toBe(1);
    await held;
    await lease.cdp.send("Input.dispatchKeyEvent", { ...key, type: "keyUp" });
    expect(keys()).toBe(3);
    await lease.release(false);
    expect(lifetime.signal.aborted).toBe(true);
  } finally {
    lifetime.abort();
    await close();
  }
});

it("cancellation during activity setup preserves a page the person has begun editing", async () => {
  const { server, commands, url, listening, close } = relayFixture();
  try {
    await listening;
    const address = server.address();
    if (!address || typeof address !== "object") throw new Error("No relay address.");
    for (const editing of [false, true]) {
      const lifetime = new AbortController();
      const stop = new AbortController();
      const human = new HumanControl(new SessionControl("owner"));
      await expect(
        connectChrome(
          address.port,
          chromeId,
          { url },
          "grant",
          false,
          lifetime,
          () => {},
          stop.signal,
          async (page, cdp, activity) => {
            await activity.watch(page, cdp, human, lifetime.signal);
            if (editing) human.input({ editable: true });
            stop.abort();
          },
        ),
      ).rejects.toThrow();
      expect(lifetime.signal.aborted).toBe(true);
      expect(commands.at(-1)?.filter((call) => call.method === "Scient.release")).toEqual(
        editing ? [] : [{ method: "Scient.release", params: { close: true } }],
      );
    }
  } finally {
    await close();
  }
});

it("uses one dedicated relay connection per Chrome loan and only closes its created target", async () => {
  const { server, commands, url, behavior, listening, close } = relayFixture();
  try {
    await listening;
    const address = server.address();
    if (!address || typeof address !== "object") throw new Error("No relay address.");
    const profileId = chromeId,
      grant = "example";
    for (const target of [{ url }, { targetId: "PAGEtest.2" }]) {
      const lifetime = new AbortController();
      const lease = await connectChrome(
        address.port,
        profileId,
        target,
        grant,
        false,
        lifetime,
        () => {},
      );
      expect(lease.page.url()).toBe(url);
      await lease.release(true);
    }
    expect(commands.map((calls) => calls.filter((call) => call.method !== "Scient.send"))).toEqual([
      [
        { method: "Scient.create", params: { profileId, grant, url, active: false } },
        {
          method: "OMP.armDownloads",
          params: { armed: true, targetId: "PAGEtest.3", frames: [url] },
        },
        { method: "Scient.release", params: { close: true } },
      ],
      [
        { method: "Scient.borrow", params: { profileId, grant, targetId: "PAGEtest.2" } },
        {
          method: "OMP.armDownloads",
          params: { armed: true, targetId: "PAGEtest.2", frames: [url] },
        },
        { method: "Scient.release", params: {} },
      ],
    ]);
    expect(commands.flat().some((call) => call.params.method === "Page.bringToFront")).toBe(false);
    behavior.failArm = true;
    for (const target of [{ url }, { targetId: "PAGEtest.2" }]) {
      const lifetime = new AbortController();
      await expect(
        connectChrome(address.port, profileId, target, grant, false, lifetime, () => {}),
      ).rejects.toThrow("failed to arm");
      expect(lifetime.signal.aborted).toBe(true);
      const released = commands.at(-1)?.filter((c) => c.method === "Scient.release");
      expect(released).toEqual(
        "url" in target ? [{ method: "Scient.release", params: { close: true } }] : [],
      );
    }
    for (const revoke of [false, true]) {
      const lifetime = new AbortController();
      const stop = new AbortController();
      behavior.onArm = () => (revoke ? lifetime : stop).abort();
      await expect(
        connectChrome(
          address.port,
          profileId,
          { url },
          grant,
          false,
          lifetime,
          () => {},
          stop.signal,
        ),
      ).rejects.toThrow();
      expect(lifetime.signal.aborted).toBe(true);
      expect(commands.at(-1)?.filter((c) => c.method === "Scient.release")).toEqual(
        revoke ? [] : [{ method: "Scient.release", params: { close: true } }],
      );
    }
  } finally {
    await close();
  }
});

it.effect("queues the close before Accounts ends an interrupted Chrome open", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { server, commands, url, behavior, listening, close } = relayFixture();
    yield* Effect.addFinalizer(() => Effect.promise(close));
    yield* Effect.promise(() => listening);
    const address = server.address();
    if (!address || typeof address !== "object") throw new Error("No relay address.");
    const lifetime = newChromeLifetime({ profileId: chromeId, url })!;
    const armed = new Promise<void>((resolve) => {
      behavior.onArm = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      server.once("connection", (socket) => socket.once("close", () => resolve()));
    });
    // Interrupt the broker's Effect.tryPromise while the connection is alive.
    // Accounts finalizes admission without waiting for the connect promise to settle.
    const open = Effect.tryPromise({
      try: (signal) =>
        connectChrome(
          address.port,
          chromeId,
          { url },
          "example",
          false,
          lifetime,
          () => {},
          signal,
        ),
      catch: (cause) => ({ _tag: "ChromeSetupFailure" as const, cause }),
    });
    const fiber = yield* service
      .admitProfileTab(BrowserProfileId.make(chromeId), scope.threadId, open, {
        scope: { threadId: scope.threadId, projectId: undefined, unattended: false },
        lifetime,
      })
      .pipe(Effect.forkChild);
    yield* Effect.promise(() => armed);
    yield* Fiber.interrupt(fiber);
    expect(lifetime.signal.aborted).toBe(true);
    yield* Effect.promise(() => closed);
    expect(commands.at(-1)?.filter((c) => c.method === "Scient.release")).toEqual([
      { method: "Scient.release", params: { close: true } },
    ]);
  }),
);

it("keeps a loan with the thread's agent across a reissued credential and provider", async () => {
  const { invoke, profiles, preflight, releases } = fixture();
  Object.assign(profiles[1]!.profile, { id: chromeId, tabs: [], canCreate: true });
  const agent = { ...scope, browserOwner: "thread-agent" };
  await invoke("status", undefined, { browser: "chrome" }, agent);
  const { tabId } = await invoke(
    "open",
    undefined,
    { ...(await preflight(agent)), open: false },
    agent,
  );
  profiles[1]!.profile.tabs.push({
    ...profiles[0]!.profile.tabs[0]!,
    targetId: "PAGEtest.created",
  });
  const reissued = {
    ...agent,
    providerSessionId: "reissued",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  };
  await invoke("close", tabId!, {}, reissued);
  expect(releases).toEqual(["close:PAGEtest.created"]);
});

it("rejects a stale Docs selection in shared Chrome after the person clicks elsewhere", async () => {
  await using loan = await localChromeLoan();
  const { page, invoke } = loan;
  using clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const scientSelectionSince = 100;
  clock.mockReturnValue(120);
  await page.locator("#name").click();
  expect((await invoke("status")).control?.owner).toBe("human");
  clock.mockReturnValue(4000);
  const press = vi.spyOn(page.keyboard, "press");
  await expect(invoke("press", { key: "Enter", scientSelectionSince })).rejects.toThrow(
    "selection",
  );
  await expect(invoke("evaluate", { expression: "1 + 1", scientSelectionSince })).rejects.toThrow(
    "selection",
  );
  expect(press).not.toHaveBeenCalled();
  await invoke("press", { key: "ArrowRight", scientSelectionSince: 4000 });
  expect(press).toHaveBeenCalledOnce();
});
