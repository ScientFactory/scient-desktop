import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  AccountId,
  type AccountSummary,
  BrowserProfileId,
  defaultBrowserProfileRecord,
  EnvironmentId,
  type PreviewAutomationStatus,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { Effect } from "effect";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { vi } from "vite-plus/test";
import { McpInvocationContext } from "../../mcp/McpInvocationContext.ts";
import * as Preview from "../../mcp/PreviewAutomationBroker.ts";
import { fakeAccounts } from "../accounts/Accounts.testkit.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { guardedSignIn } from "../accounts/agent/guardedSignIn.ts";
import { previewProfileFallback } from "../accounts/agent/previewProfileFallback.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { BrowserActivity } from "./BrowserActivity.ts";
import { connectChrome, sharedChrome } from "./ChromeRelay.ts";

// Replace only discovery and the installed-browser transport. The production broker routes the
// engine's requests through ChromeTabs, including permission to use the isolated Accounts world.
vi.mock(import("./ChromeRelay.ts"), () => ({
  chromeRegistries: vi.fn(async () => []),
  sharedChrome: vi.fn(),
  connectChrome: vi.fn(),
}));

const scope = {
  threadId: ThreadId.make("synthetic-thread"),
  projectId: ProjectId.make("synthetic-project"),
  environmentId: EnvironmentId.make("synthetic-environment"),
  providerSessionId: "synthetic-session",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(["preview", "accounts"] as const),
  unattended: false,
  issuedAt: 1,
};
const profileId = BrowserProfileId.make("chrome-0123456789abcdef0123456789abcdef");
const origin = "https://example.test";
const url = origin + "/login";
const username = "lab@example.test";
const password = "synthetic-form-value";

function account(profile = profileId, site = "example.test"): AccountSummary {
  return {
    accountId: AccountId.make("acc_chromefixture"),
    name: "Lab account",
    details: { kind: "website", sites: [site], profileId: profile, username },
    secrets: { password: { source: { type: "scient" } } },
    controls: {
      access: "allowed",
      permission: "full",
      visibility: "hidden",
      scope: { type: "all-projects" },
    },
    status: "ready",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

// The installed relay stamps every Playwright mouse press. A direct locator.click() would
// bypass it and the real activity listener would correctly attribute the press to a person.
function stampClicks(page: Page, cdp: CDPSession, activity: BrowserActivity) {
  const locate = page.locator.bind(page);
  page.locator = (...args) => {
    const locator = locate(...args);
    locator.click = async () => {
      const box = await locator.boundingBox();
      if (!box) throw new Error("Missing submit control");
      for (const type of ["mousePressed", "mouseReleased"] as const) {
        const event = {
          type,
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          button: "left",
          clickCount: 1,
        } as const;
        let params;
        try {
          params = activity.command("Input.dispatchMouseEvent", event);
        } catch (error) {
          // The relay's reply carries the message alone.
          throw new Error("Protocol error (Input.dispatchMouseEvent)", { cause: error });
        }
        await cdp.send("Input.dispatchMouseEvent", { ...event, ...params });
      }
    };
    return locator;
  };
}

async function loan(identity: string) {
  const browser = await chromium.launch({
    headless: true,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  const lifetime = new AbortController();
  const close = async () => {
    lifetime.abort();
    await browser.close();
  };
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    const submissions: boolean[] = [];
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (request.url() === url)
        return route.fulfill({
          contentType: "text/html",
          body: `<form action="/session" method="post" oninput="this.dataset.edited='yes'">
          <label>Email<input type="email" name="username" autocomplete="username" required></label>
          <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
          <button type="submit">Sign in</button>
        </form>`,
        });
      if (request.url() === origin + "/session" && request.method() === "POST") {
        const body = new URLSearchParams(request.postData() ?? "");
        const accepted = body.get("username") === username && body.get("password") === password;
        submissions.push(accepted);
        return route.fulfill({
          contentType: "text/html",
          body: accepted ? '<script>location.replace("/report")</script>' : "Invalid password",
        });
      }
      if (request.url() === origin + "/report")
        return route.fulfill({
          contentType: "text/html",
          body: `<meta name="user-login" content="${identity}"><main>Report</main><button>Sign out</button>`,
        });
      return route.abort("blockedbyclient");
    });
    await page.goto(url);
    const cdp = await page.context().newCDPSession(page);
    const tab = { targetId: "synthetic", title: "Lab", url, active: true, windowId: 1 };
    vi.mocked(sharedChrome).mockResolvedValue([
      { port: 123, profile: { id: profileId, name: "Lab", grant: "test", tabs: [tab] } },
    ]);
    vi.mocked(connectChrome)
      .mockReset()
      .mockImplementation(
        async (_port, _profile, _target, _grant, _foreground, lease, _download, _stop, watch) => {
          const activity = new BrowserActivity();
          await watch!(page, cdp, activity);
          stampClicks(page, cdp, activity);
          return { ...tab, page, cdp, release: async () => lease.abort() };
        },
      );
    return { page, submissions, lifetime, close };
  } catch (error) {
    await close();
    throw error;
  }
}

const openTab = (identity: string) =>
  Effect.gen(function* () {
    const { page, submissions, lifetime } = yield* Effect.acquireRelease(
      Effect.promise(() => loan(identity)),
      (fixture) => Effect.promise(fixture.close),
    );
    const broker = yield* Preview.make.pipe(
      Effect.provide(NodeCrypto.layer),
      Effect.provideService(HostProcess.HomeDirectory, "/synthetic"),
      Effect.provideService(HostProcess.Environment, {}),
    );
    const listing = yield* broker.invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: { browser: "chrome" },
    });
    const opened = yield* broker.invoke<PreviewAutomationStatus>({
      scope,
      operation: "open",
      input: { profileId },
      tabId: listing.tabs![0]!.tabId,
      chromeLifetime: lifetime,
    });
    const tabId = opened.tabId!;
    expect(tabId).toMatch(/^chrome:/);
    return { page, submissions, broker, opened, tabId };
  });

const run = (
  identity: string,
  {
    row = account(),
    caller = scope,
    navigate = false,
  }: {
    row?: AccountSummary;
    caller?: typeof scope;
    navigate?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const { page, submissions, broker, opened, tabId } = yield* openTab(identity);
    const fake = fakeAccounts({
      accounts: [row],
      profiles: [defaultBrowserProfileRecord(profileId)],
      values: { password },
    });
    const result = yield* Effect.gen(function* () {
      if (navigate)
        return yield* previewProfileFallback(caller, opened, {
          operation: "navigate",
          requestedUrl: origin + "/report",
          profileId,
          targetsExistingTab: true,
        }).pipe(
          Effect.provideService(McpInvocationContext, {
            ...caller,
            thread: caller,
            client: undefined,
            requestNamespace: "synthetic",
          }),
        );
      return yield* guardedSignIn({
        page: { tabId },
        signIn: row,
        caller: { kind: "page", scope: caller },
      });
    }).pipe(
      Effect.provideService(AccountsService, fake.service),
      Effect.provideService(Preview.PreviewAutomationBroker, broker),
      Effect.provideService(AgentInvocationContext, caller),
    );
    expect(connectChrome).toHaveBeenCalledTimes(1);
    const edits = yield* Effect.promise(() => page.locator("form[data-edited]").count());
    const after = yield* broker.invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      tabId,
      input: {},
    });
    expect(after.control).toEqual(opened.control);
    expect(JSON.stringify({ result, after, uses: fake.uses, checks: fake.checks })).not.toContain(
      password,
    );
    return { result, submissions, tabId, current: page.url(), edits, uses: fake.uses };
  }).pipe(Effect.scoped);

it.live("fills and submits on the caller's Chrome tab and confirms the returned account", () =>
  Effect.gen(function* () {
    const { result, submissions, tabId, current, uses } = yield* run(username);
    expect(result).toMatchObject({ outcome: "signed-in", accountId: "acc_chromefixture", tabId });
    expect(uses).toContainEqual(
      expect.objectContaining({ action: "sign-in", signInOutcome: "signed-in", profileId }),
    );
    expect(submissions).toEqual([true]);
    expect(current).toBe(origin + "/report");
  }),
);

it.live("does not accept a different Chrome identity after a successful form submission", () =>
  Effect.gen(function* () {
    const { result, submissions, current, uses } = yield* run("personal@example.test");
    expect(submissions).toEqual([true]);
    expect(current).toBe(origin + "/report");
    expect(result).toMatchObject({
      outcome: "needs-user",
      message: expect.stringContaining("shows another account"),
    });
    expect(JSON.stringify(result)).not.toContain("personal@example.test");
    expect(uses).not.toContainEqual(expect.objectContaining({ signInOutcome: "signed-in" }));
  }),
);

it.live("reports the confirmed sign-in to the caller navigating to the protected page", () =>
  Effect.gen(function* () {
    const { result, submissions, tabId } = yield* run(username, { navigate: true });
    expect(result).toMatchObject({
      tabId,
      url: origin + "/report",
      accountsNote: expect.stringContaining("Signed in with Lab account."),
    });
    expect(submissions).toEqual([true]);
  }),
);

it.live.each([
  {
    mismatch: "profile",
    options: { row: account(BrowserProfileId.make("chrome-" + "a".repeat(32))) },
    reason: "profile",
  },
  { mismatch: "site", options: { row: account(profileId, "another.test") }, reason: "site" },
  {
    mismatch: "caller",
    options: { caller: { ...scope, providerSessionId: "another-session" } },
    reason: "unavailable",
  },
])("refuses the wrong Chrome $mismatch before touching the form", ({ options, reason }) =>
  Effect.gen(function* () {
    const { result, submissions, current, edits } = yield* run(username, options);
    expect(result).toMatchObject({
      outcome: "failed",
      message: expect.stringContaining(reason),
    });
    expect(submissions).toEqual([]);
    expect(edits).toBe(0);
    expect(current).toBe(url);
  }),
);

it.live("a person using the Chrome tab is told apart from a failed step", () =>
  Effect.gen(function* () {
    const { page, broker, tabId } = yield* openTab(username);
    // Nothing stamps this press, so it is the person's.
    yield* Effect.promise(() => page.mouse.click(5, 5));
    const refused = yield* Effect.flip(
      broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "accountType",
        tabId,
        guardedSignIn: true,
        input: { text: "123456" },
      }),
    );
    // regression: a generic failure ended the sign-in and cleared what the person typed.
    expect(refused).toMatchObject({
      _tag: "PreviewAutomationControlInterruptedError",
      reason: "humanControl",
      tabId,
    });
  }).pipe(Effect.scoped),
);

it.live("a person who arrives while Chrome still waits to click is told apart too", () =>
  Effect.gen(function* () {
    const { page, broker, tabId, submissions } = yield* openTab(username);
    const locate = page.locator.bind(page);
    page.locator = (...args) => {
      const locator = locate(...args);
      const click = locator.click.bind(locator);
      // The button takes a moment to be ready, and the person presses meanwhile.
      locator.click = async () => {
        await page.mouse.click(5, 5);
        await click();
      };
      return locator;
    };
    const refused = yield* Effect.flip(
      broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "click",
        tabId,
        guardedSignIn: true,
        input: { selector: "button" },
      }),
    );
    // regression: only the relay's message came back, so the sign-in failed and cleared the code.
    expect(refused).toMatchObject({
      _tag: "PreviewAutomationControlInterruptedError",
      reason: "humanControl",
      tabId,
    });
    expect(submissions).toEqual([]);
  }).pipe(Effect.scoped),
);
