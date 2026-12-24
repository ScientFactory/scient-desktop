import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  AccountId,
  type AccountSummary,
  defaultBrowserProfileRecord,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { chromium, type CDPSession, type Page } from "playwright-core";
import { vi } from "vite-plus/test";
import * as Preview from "../../mcp/PreviewAutomationBroker.ts";
import { fakeAccounts } from "../accounts/Accounts.testkit.ts";
import { AccountsService } from "../accounts/AccountsService.ts";
import { fillField } from "../accounts/agent/fillField.ts";
import { guardedSignIn } from "../accounts/agent/guardedSignIn.ts";
import { AgentInvocationContext } from "../operations/AgentInvocationContext.ts";
import { BrowserActivity } from "./BrowserActivity.ts";
import { connectChrome, sharedChrome } from "./ChromeRelay.ts";

// Replace only discovery and the installed-browser transport.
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

const account: AccountSummary = {
  accountId: AccountId.make("acc_chromefixture"),
  name: "Lab account",
  details: {
    kind: "website",
    sites: ["example.test"],
    profileId,
    username: "lab@example.test",
  },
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

// The installed relay holds and stamps every Playwright mouse press. A direct locator.click()
// would bypass it and the real activity listener would correctly attribute the press to a person.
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
          await activity.hold("Input.dispatchMouseEvent", event);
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

async function loan() {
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
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<input type="password"><button onclick="this.dataset.pressed='yes'">Sign in</button>`,
      }),
    );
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
    return { page, lifetime, close };
  } catch (error) {
    await close();
    throw error;
  }
}

const openTab = Effect.gen(function* () {
  const { page, lifetime } = yield* Effect.acquireRelease(Effect.promise(loan), (fixture) =>
    Effect.promise(fixture.close),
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
  const click = broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "click",
    tabId,
    input: { selector: "button" },
  });
  return { page, broker, tabId, click };
});

it.live("a saved sign-in never reaches a Chrome tab", () =>
  Effect.gen(function* () {
    const { page, broker, tabId } = yield* openTab;
    const fake = fakeAccounts({
      accounts: [account],
      profiles: [defaultBrowserProfileRecord(profileId)],
      values: { password: "synthetic-form-value" },
    });
    const refuses = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        expect(yield* Effect.flip(work)).toMatchObject({
          _tag: "AccountsError",
          reason: "denied",
          message: expect.stringContaining("only in its own browser"),
        });
      });
    const caller = { kind: "agent", scope } as const;
    yield* refuses(guardedSignIn({ page: { tabId }, signIn: account, caller })).pipe(
      Effect.andThen(refuses(fillField(scope, account, { field: "password", tabId }, {}))),
      Effect.provideService(AccountsService, fake.service),
      Effect.provideService(Preview.PreviewAutomationBroker, broker),
      Effect.provideService(AgentInvocationContext, scope),
    );
    // Even asked for directly, Chrome has no way to type one.
    yield* Effect.flip(
      broker.invoke<PreviewAutomationStatus>({
        scope,
        operation: "accountType",
        tabId,
        guardedSignIn: true,
        input: { origin, selector: "input", text: "synthetic-form-value" },
      }),
    );
    expect(yield* Effect.promise(() => page.locator("input").inputValue())).toBe("");
    expect(fake.attempts.size).toBe(0);
  }).pipe(Effect.scoped),
);

it.live("a person using the Chrome tab makes the agent's click wait, not fail", () =>
  Effect.gen(function* () {
    const { page, click } = yield* openTab;
    // Nothing stamps this press, so it is the person's.
    yield* Effect.promise(() => page.mouse.click(5, 5));
    // regression: the agent was told its step failed.
    yield* click;
    expect(yield* Effect.promise(() => page.locator("button").getAttribute("data-pressed"))).toBe(
      "yes",
    );
  }).pipe(Effect.scoped),
);

it.live(
  "a person who arrives while Chrome still waits to click holds the click until they pause",
  () =>
    Effect.gen(function* () {
      const { page, click } = yield* openTab;
      const locate = page.locator.bind(page);
      page.locator = (...args) => {
        const locator = locate(...args);
        const press = locator.click.bind(locator);
        // The button takes a moment to be ready, and the person presses meanwhile.
        locator.click = async () => {
          await page.mouse.click(5, 5);
          await press();
        };
        return locator;
      };
      yield* click;
      expect(yield* Effect.promise(() => page.locator("button").getAttribute("data-pressed"))).toBe(
        "yes",
      );
    }).pipe(Effect.scoped),
);
