// oxlint-disable effecttsgo/node-builtin-import -- Full Chromium, which keeps pages for Back, is on some machines only.
import * as NodeFS from "node:fs";
import {
  AccountId,
  SAVED_KEY_CODE_ID,
  defaultBrowserProfileRecord,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PreviewAutomationTimeoutError,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterAll, beforeAll, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { chromium, type Browser, type CDPSession, type Dialog, type Page } from "playwright-core";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { AccountsService } from "../AccountsService.ts";
import {
  accountHistory,
  accountsOwnRequest,
  accountsWorldDispatch,
  accountsWorldEvaluation,
  outsidePrivateHistory,
  statusOffPrivateHistory,
  typeAccountValue,
  waitForAccountPage,
} from "../agent/browserOperations.ts";
import { authorizePreviewTab } from "../agent/previewProfileAccess.ts";
import { signIn } from "./engine.ts";
import { PrivacyRetryMs } from "./keepPrivate.ts";
import {
  detectionScriptFor,
  hujiDetectionScript,
  hujiSignInStopScript,
  signInDetectionScript,
} from "./detection.ts";
import { pageState, paperPageScript, type PaperPage } from "../../papers/paperPage.ts";
import { TOTP } from "otpauth";

const profileId = BrowserProfileId.make("default");
const scope = {
  threadId: ThreadId.make("thread-fixture"),
  projectId: ProjectId.make("project-fixture"),
  unattended: false,
};
const account: AccountSummary = {
  accountId: AccountId.make("acc_fixture1"),
  name: "Fixture",
  details: { kind: "website", sites: ["example.com"], username: "fixture-user" },
  secrets: { totp: { source: { type: "scient" } } },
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

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
afterAll(() => browser.close());

/** The server browser's operations on one real tab, as `ServerBrowser` runs them; no close works. */
const tabBroker = (
  page: Page,
  cdp: CDPSession,
  { waitForRedraw = false, locatorClickAvailable = true } = {},
) => {
  const status = (): PreviewAutomationStatus => ({
    available: true,
    visible: true,
    tabId: "tab-fixture",
    url: page.url(),
    title: null,
    loading: false,
    defaultProfileId: profileId,
    profiles: [{ id: profileId, name: "Default" }],
    tabs: [{ tabId: "tab-fixture", url: page.url(), profileId, ownedByCaller: false }],
  });
  const operate = async (operation: string, input: unknown, timeoutMs = 10_000) => {
    switch (operation) {
      case "status":
      case "open":
        return statusOffPrivateHistory([{ tabId: "tab-fixture", page, cdp }], async () => status());
      case "evaluate":
        return (
          accountsWorldEvaluation(cdp, input, timeoutMs) ??
          page.evaluate((input as { expression: string }).expression)
        );
      case "accountType":
        return typeAccountValue(page, cdp, input);
      case "accountWaitForLoad":
        // Our local form exposes its exact redraw boundary. Keep the real navigation wait,
        // but don't spend the live site's settling delay on each read. A modal dialog
        // blocks page evaluation, so the stalled-typing case keeps the real wait.
        if (!waitForRedraw) return waitForAccountPage(page, input, timeoutMs);
        await waitForAccountPage(page, { ...(input as object), settleMs: 0 }, timeoutMs);
        await page.evaluate("window.redrawDone");
        return {};
      case "accountHistory":
        return accountHistory(page, cdp, input);
      case "click":
      case "press": {
        const dispatch = accountsWorldDispatch(page, cdp, input);
        if (dispatch) return dispatch;
        if (operation === "press") return page.keyboard.press((input as { key: string }).key);
        if (!locatorClickAvailable) throw new Error("Background tab click timed out.");
        return page.locator((input as { selector: string }).selector).click();
      }
      default:
        throw new Error(`No ${operation} here.`);
    }
  };
  // As `ServerBrowser`: an agent's operation runs only outside the tab's private places.
  const run = (operation: string, input: unknown, timeoutMs?: number) =>
    operation === "status" || operation === "open" || accountsOwnRequest({ operation, input })
      ? operate(operation, input, timeoutMs)
      : outsidePrivateHistory({ page, cdp }, () => operate(operation, input, timeoutMs));
  return {
    status,
    operate,
    broker: PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.tryPromise({
          try: () => run(request.operation, request.input, request.timeoutMs) as Promise<A>,
          catch: () =>
            new PreviewAutomationTimeoutError({
              operation: request.operation,
              environmentId: EnvironmentId.make("env-fixture"),
              threadId: scope.threadId,
              clientId: "server-browser",
              connectionId: "fixture-connection",
              requestId: "fixture-request",
              timeoutMs: 1_000,
            }),
        }),
    }),
  };
};

/**
 * Typing's ten seconds end at once when a dialog of `page` stalls it, and not before: a slow page
 * keeps them all.
 */
const endTypingAtDialogs = (page: Page, dialogs: Dialog[]) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const { setTimeout, clearTimeout } = globalThis;
      const typing = new Map<unknown, () => void>();
      page.on("dialog", (dialog) => {
        dialogs.push(dialog);
        for (const [timer, end] of typing) {
          clearTimeout(timer as NodeJS.Timeout);
          end();
        }
        typing.clear();
      });
      const started = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        run: () => void,
        ms?: number,
      ) => {
        if (ms !== 10_000) return setTimeout(run, ms);
        const timer = setTimeout(run, dialogs.length ? 250 : ms);
        typing.set(timer, run);
        return timer;
      }) as typeof setTimeout);
      const stopped = vi.spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
        typing.delete(timer);
        clearTimeout(timer);
      });
      return () => {
        started.mockRestore();
        stopped.mockRestore();
      };
    }),
    (restore) => Effect.sync(restore),
  );

/**
 * The person taps "Insert authenticator code" in their own tab; the site takes it and redraws
 * "Stay signed in?" with no reload, doing `redraw` to the code box. `script` runs as the code page
 * loads; `/home` is a page with no code. Given `dialogs`, the page's dialogs wait there.
 */
const tapKeyIn = (
  redraw: string,
  {
    on = browser,
    script = "",
    dialogs,
  }: { on?: Browser; script?: string; dialogs?: Dialog[] } = {},
) =>
  Effect.gen(function* () {
    const page = yield* Effect.promise(() => on.newPage());
    if (dialogs) yield* endTypingAtDialogs(page, dialogs);
    const cdp = yield* Effect.promise(() => page.context().newCDPSession(page));
    yield* Effect.promise(() =>
      page.route("https://**/*", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 204 })
          : route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: route.request().url().endsWith("/home")
                ? "<main><h1>Welcome back</h1></main>"
                : `<main><form id="verify"><p>Enter the code from your authenticator app.</p><input id="code" autocomplete="one-time-code"><button>Verify</button></form></main>
<script>
${script}
document.getElementById("verify").addEventListener("submit", (event) => {
  event.preventDefault();
  window.redrawDone = fetch("/verify", { method: "POST" }).then(() => {
    const code = document.getElementById("code");
    ${redraw}
    document.querySelector("#verify p").remove();
    document.querySelector("#verify button").remove();
    const stay = document.createElement("section");
    stay.innerHTML = "<h1>Stay signed in?</h1><a href='/home'>Yes</a>";
    document.querySelector("main").append(stay);
  });
});
</script>`,
            }),
      ),
    );
    yield* Effect.promise(() => page.goto("https://example.com/verify"));
    const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
    /** One item each time a privacy hold takes the tab, and each time one lets it go. */
    const held = yield* Queue.unbounded<void>();
    const released = yield* Queue.unbounded<void>();
    const service = AccountsService.of({
      ...fake.service,
      setAttempt: (attempt) =>
        fake.service
          .setAttempt(attempt)
          .pipe(
            Effect.andThen(
              attempt.attemptId.startsWith("held:") ? Queue.offer(held, undefined) : Effect.void,
            ),
          ),
      removeAttempt: (id) =>
        fake.service
          .removeAttempt(id)
          .pipe(
            Effect.andThen(id.startsWith("held:") ? Queue.offer(released, undefined) : Effect.void),
          ),
    });
    const { broker, status, operate } = tabBroker(page, cdp, { waitForRedraw: !dialogs });
    const invocation = {
      ...scope,
      environmentId: EnvironmentId.make("env-fixture"),
      providerSessionId: "session-fixture",
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview", "accounts"] as const),
      issuedAt: 0,
    };
    const result = yield* signIn(scope, account, {}, "tab-fixture", {
      codeOnly: true,
      userRun: true,
      personTab: true,
      person: { waitMs: 60_000, lookGapMs: 300, learnOrigins: false },
      resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
      codes: {
        enabled: Effect.succeed(true),
        used: () => Effect.void,
        look: () =>
          Effect.sync(() => {
            const [handoffId] = fake.handoffs.keys();
            if (handoffId !== undefined) fake.chosen.set(handoffId, SAVED_KEY_CODE_ID);
            return { automatic: undefined, offered: [] };
          }),
      },
      offerKey: Effect.succeed(Redacted.make("JBSWY3DPEHPK3PXP")),
    }).pipe(
      Effect.provideService(PrivacyRetryMs, 50),
      Effect.provideService(AccountsService, service),
      Effect.provideService(PreviewAutomationBroker, broker),
      Effect.provideService(AgentInvocationContext, invocation),
    );
    const privateTab = () =>
      [...fake.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
    const shows = (code: string) =>
      page.evaluate(
        `document.documentElement.textContent.includes(${JSON.stringify(code)}) || [...document.querySelectorAll("input")].some(({ value }) => value.includes(${JSON.stringify(code)}))`,
      );
    /** An agent's read of the tab through the browser, as `preview_evaluate` does it. */
    const agentReads = (expression: string) =>
      broker
        .invoke<unknown>({ scope: invocation, operation: "evaluate", input: { expression } })
        .pipe(Effect.exit);
    /** The account check before an agent's read of the tab, asked at the time of the read. */
    const agentMayRead = broker
      .invoke<PreviewAutomationStatus>({ scope: invocation, operation: "status", input: {} })
      .pipe(
        Effect.flatMap((status) => authorizePreviewTab(scope, status, "tab-fixture")),
        Effect.provideService(PrivacyRetryMs, 50),
        Effect.provideService(AccountsService, service),
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.exit,
        Effect.map((exit) => exit._tag === "Success"),
      );
    return {
      page,
      cdp,
      fake,
      service,
      broker,
      status,
      operate,
      result,
      privateTab,
      shows,
      held,
      released,
      agentReads,
      agentMayRead,
    };
  });

it.live(
  "university correction clears only Scient's unchanged password and keeps the same form editable",
  () =>
    Effect.gen(function* () {
      const page = yield* Effect.promise(() => browser.newPage());
      const cdp = yield* Effect.promise(() => page.context().newCDPSession(page));
      yield* Effect.promise(async () => {
        await page.route("**/*", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: `
        <main><form><input id="name" autocomplete="username"><input id="pw" type="password">
        <button>Sign in</button><p role="alert"></p></form></main>
        <script>let presses=0;
        document.querySelector("form").onsubmit = event => {
          event.preventDefault();
          document.querySelector("p").textContent = ++presses === 1 ? "Incorrect username or password." : "Repeated";
        };</script>`,
          }),
        );
        await page.goto("https://example.com/login");
      });
      const { broker } = tabBroker(page, cdp);
      const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
      const service = AccountsService.of({
        ...fake.service,
        setHandoff: (card) =>
          Effect.gen(function* () {
            expect(card.refused).toBe("password");
            yield* Effect.promise(async () => {
              expect(await page.locator("#pw").inputValue()).toBe("");
              expect(await page.locator("#name").inputValue()).toBe("fixture-user");
              await page.locator("#pw").fill("local-edit");
              expect(await page.locator("p").textContent()).toBe("Incorrect username or password.");
            });
            yield* fake.service.cancelHandoff(card.handoffId);
          }),
      });
      const result = yield* signIn(
        scope,
        {
          ...account,
          details: {
            kind: "website",
            sites: ["example.com", "https://example.com"],
            username: "fixture-user",
            institution: {
              name: "Example",
              domain: "example.com",
              entityId: "https://example.com/idp",
            },
          },
        },
        { password: Redacted.make("synthetic-password") },
        "tab-fixture",
        {
          userRun: true,
          personTab: true,
          person: { waitMs: 8_000, lookGapMs: 200, learnOrigins: true },
        },
      ).pipe(
        Effect.provideService(AccountsService, service),
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.provideService(AgentInvocationContext, {
          ...scope,
          environmentId: EnvironmentId.make("env-fixture"),
          providerSessionId: "session-fixture",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["preview", "accounts"] as const),
          issuedAt: 0,
        }),
      );
      expect(result).toMatchObject({ ended: "cancelled" });
      expect(yield* Effect.promise(() => page.locator("#pw").inputValue())).toBe("local-edit");
      yield* Effect.promise(() => page.close());
    }),
);

it.live(
  "the authenticator code tapped into the person's tab is cleared, the tab private until it is",
  () =>
    Effect.gen(function* () {
      // regression: the box hidden with the code in it; no clear was asked, and the tab was
      // released with the code readable.
      const hidden = yield* tapKeyIn(`code.hidden = true;`);
      const typed = yield* Effect.promise(() => hidden.page.locator("#code").inputValue());
      expect(typed).toMatch(/^\d{6}$/);
      expect(hidden.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
      expect("message" in hidden.result && hidden.result.message).toContain("stays with the user");
      expect(hidden.privateTab()).toBe(true);
      expect([...hidden.fake.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
      // The box shows again: the next try clears it, and the tab is released.
      yield* Effect.promise(() =>
        hidden.page.evaluate(`document.getElementById("code").hidden = false`),
      );
      yield* Queue.take(hidden.released);
      expect(yield* Effect.promise(() => hidden.shows(typed))).toBe(false);
      expect(hidden.privateTab()).toBe(false);
      expect(hidden.fake.handoffs.size).toBe(0);
      // The page drops the box as it redraws: nothing shows the code, so nothing is held.
      const removed = yield* tapKeyIn(`code.remove();`);
      expect(removed.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
      expect("message" in removed.result && removed.result.message).not.toContain(
        "stays with the user",
      );
      expect(removed.privateTab()).toBe(false);
    }),
);

it.live(
  "a code whose typing a page's dialog stalled after it landed keeps the person's tab private until it clears",
  () =>
    Effect.gen(function* () {
      // The page answers the code going in with alert(): the typing times out, the code in the box.
      const dialogs: Dialog[] = [];
      const stalled = yield* tapKeyIn("", {
        dialogs,
        script: `document.getElementById("code").addEventListener("input", ({ target }) => { if (target.value) { window.landed = target.value; alert("Checking your code"); } });`,
      });
      // regression: the failed typing noted nothing, so the tab went back with the code in it.
      expect("codeTaken" in stalled.result).toBe(false);
      expect("message" in stalled.result && stalled.result.message).toContain(
        "stays with the user",
      );
      expect(stalled.privateTab()).toBe(true);
      expect([...stalled.fake.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
      expect(yield* stalled.agentMayRead).toBe(false);
      expect(dialogs.length).toBeGreaterThan(0);
      // The person dismisses it: the next try clears the box and shows the code gone.
      yield* Effect.promise(() => Promise.all(dialogs.splice(0).map((dialog) => dialog.dismiss())));
      yield* Queue.take(stalled.released);
      const landed = yield* Effect.promise(() => stalled.page.evaluate<string>("window.landed"));
      expect(landed).toMatch(/^\d{6}$/);
      expect(yield* Effect.promise(() => stalled.shows(landed))).toBe(false);
      expect(stalled.privateTab()).toBe(false);
      expect(yield* stalled.agentMayRead).toBe(true);
    }),
);

it.live("past the step the person's tab goes back only once nothing in it shows the code", () =>
  Effect.gen(function* () {
    const copy = (shown: string) =>
      `const out = document.createElement("output"); out.id = "copy"; out.textContent = "Your code: " + ${shown}; document.querySelector("main").append(out);`;
    for (const [name, redraw] of [
      // regression: the box emptied and hidden, the code copied into an <output>.
      ["copied", `${copy("code.value")} code.value = ""; code.hidden = true;`],
      // regression: the box removed, the code printed formatted, or in full-width digits.
      ["spaced", `${copy(`code.value.slice(0, 3) + " " + code.value.slice(3)`)} code.remove();`],
      [
        "full-width",
        `${copy(`code.value.replace(/[0-9]/g, (digit) => String.fromCharCode(0xff10 + Number(digit)))`)} code.remove();`,
      ],
      // regression: the box removed, the code in a closed shadow root page script can't see.
      [
        "closed",
        `const out = document.createElement("div"); out.id = "copy"; out.attachShadow({ mode: "closed" }).innerHTML = "<p>" + code.value + "</p>"; document.querySelector("main").append(out); code.remove();`,
      ],
    ] as const) {
      const tapped = yield* tapKeyIn(redraw);
      expect([name, tapped.result]).toMatchObject([
        name,
        { outcome: "needs-user", codeTaken: true },
      ]);
      expect([name, "message" in tapped.result && tapped.result.message]).toEqual([
        name,
        expect.stringContaining("stays with the user"),
      ]);
      expect([name, tapped.privateTab()]).toEqual([name, true]);
      // The copy goes: the next try finds nothing, and the tab is released.
      yield* Effect.promise(() => tapped.page.evaluate(`document.getElementById("copy").remove()`));
      yield* Queue.take(tapped.released);
      expect([name, tapped.privateTab(), tapped.fake.handoffs.size]).toEqual([name, false, 0]);
      yield* Effect.promise(() => tapped.page.close());
    }
  }),
);

it.live(
  "the person's tab held for a code is released when it goes to a new page, never closed",
  () =>
    Effect.gen(function* () {
      const spaced = `code.value.slice(0, 3) + " " + code.value.slice(3)`;
      for (const [name, redraw] of [
        // regression: a data attribute shown by CSS, formatted, was read as no code.
        [
          "data attribute",
          `const main = document.querySelector("main"); main.dataset.code = ${spaced}; document.head.insertAdjacentHTML("beforeend", "<style>main::after { content: attr(data-code) }</style>"); code.remove();`,
        ],
        // regression: a template's content was never read.
        [
          "template",
          `const kept = document.createElement("template"); kept.innerHTML = "<p>" + code.value + "</p>"; document.querySelector("main").append(kept); code.remove();`,
        ],
      ] as const) {
        const tapped = yield* tapKeyIn(redraw);
        expect([name, tapped.result]).toMatchObject([
          name,
          { outcome: "needs-user", codeTaken: true },
        ]);
        expect([name, tapped.privateTab()]).toEqual([name, true]);
        // The person goes on to the site's next page: the old one, and what it showed, is gone.
        yield* Effect.promise(() => tapped.page.goto("https://example.com/home"));
        yield* Queue.take(tapped.released);
        expect([name, tapped.privateTab(), tapped.fake.handoffs.size]).toEqual([name, false, 0]);
        expect([name, tapped.page.isClosed()]).toEqual([name, false]);
        yield* Effect.promise(() => tapped.page.close());
      }
    }),
);

/** Full Chromium keeps a page it leaves for Back; the headless shell, as the server browser, never. */
const fullChromium = NodeFS.existsSync(chromium.executablePath());

/**
 * The code goes in and the page hides its box with the code in it, so the tab is held; the person
 * goes on to a page with no code and the tab is released there.
 */
const releasedOnHome = (options: { on?: Browser; script?: string }) =>
  Effect.gen(function* () {
    const tapped = yield* tapKeyIn(`code.hidden = true;`, options);
    const typed = yield* Effect.promise(() => tapped.page.locator("#code").inputValue());
    expect(tapped.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
    expect(tapped.privateTab()).toBe(true);
    yield* Queue.take(tapped.held);
    yield* Effect.promise(() => tapped.page.goto("https://example.com/home"));
    yield* Queue.take(tapped.released);
    expect(tapped.privateTab()).toBe(false);
    expect(yield* tapped.agentMayRead).toBe(true);
    return { ...tapped, typed };
  });

/** As `releasedOnHome`, then an agent goes back. */
const releasedThenBack = (options: { on?: Browser; script?: string }) =>
  Effect.gen(function* () {
    const home = yield* releasedOnHome(options);
    yield* Effect.promise(() => home.cdp.send("Page.enable"));
    /** How the main frame came back: whole from the cache, or loaded again. */
    const restored = Promise.withResolvers<string>();
    home.cdp.on("Page.frameNavigated", ({ frame, type }) => {
      if (!frame.parentId) restored.resolve(type);
    });
    yield* home.agentReads("history.back()");
    const restore = yield* Effect.promise(() => restored.promise);
    const { privateHistory } = yield* home.service.signInAttempts;
    return { ...home, restore, privateHistory };
  });

it.live.skipIf(!fullChromium)(
  "back to a page kept whole for Back, with the code in it, the tab is private until it clears",
  () =>
    Effect.gen(function* () {
      const kept = yield* Effect.acquireRelease(
        Effect.promise(() =>
          chromium.launch({
            headless: true,
            channel: "chromium",
            ignoreDefaultArgs: ["--disable-back-forward-cache"],
          }),
        ),
        (opened) => Effect.promise(() => opened.close()),
      );
      const back = yield* releasedThenBack({ on: kept });
      // regression: the tab, released on the clean page, came back with the code in it.
      expect(back.restore).toBe("BackForwardCacheRestore");
      expect(yield* Effect.promise(() => back.page.locator("#code").inputValue())).toBe(back.typed);
      // The browser refuses an agent's read on that entry before anything else asks.
      expect((yield* back.agentReads(`document.getElementById("code").value`))._tag).toBe(
        "Failure",
      );
      // An agent asking holds the tab, with the person asked to clear the code.
      expect(yield* back.agentMayRead).toBe(false);
      yield* Queue.take(back.held);
      expect(back.privateTab()).toBe(true);
      expect([...back.fake.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
      expect(yield* back.agentMayRead).toBe(false);
      // The box shows again: the next try clears it, and the tab goes back to agents.
      yield* Effect.promise(() =>
        back.page.evaluate(`document.getElementById("code").hidden = false`),
      );
      yield* Queue.take(back.released);
      expect(back.privateTab()).toBe(false);
      expect(back.privateHistory.has("tab-fixture")).toBe(false);
      expect(yield* back.agentMayRead).toBe(true);
      expect(yield* back.agentReads(`document.getElementById("code").value`)).toMatchObject({
        _tag: "Success",
        value: "",
      });
    }).pipe(Effect.scoped),
);

it.live(
  "back to a page the browser loads again and refills with the code, the code is cleared before any agent reads it",
  () =>
    Effect.gen(function* () {
      // Not kept for Back (an unload handler, and the server browser keeps none): loaded again,
      // and Chromium refills the box with what it held.
      const unload = `addEventListener("unload", () => {});`;
      const refilled = yield* releasedThenBack({ script: unload });
      yield* Effect.promise(() => refilled.page.waitForLoadState("load"));
      expect(refilled.restore).toBe("Navigation");
      expect(yield* Effect.promise(() => refilled.page.locator("#code").inputValue())).toBe(
        refilled.typed,
      );
      expect((yield* refilled.agentReads(`document.getElementById("code").value`))._tag).toBe(
        "Failure",
      );
      // Asked at the read: emptied and shown clear at once, so the read goes ahead, code gone.
      expect(yield* refilled.agentMayRead).toBe(true);
      expect(refilled.privateTab()).toBe(false);
      // The page the code went in on was loaded over, but history names no document to prove it
      // gone: its mark stays (the tab isn't private while it is elsewhere), the refill's goes.
      expect(yield* Effect.promise(() => refilled.operate("accountHistory", {}))).toMatchObject({
        private: false,
        marked: true,
      });
      expect(yield* refilled.agentReads(`document.getElementById("code").value`)).toMatchObject({
        _tag: "Success",
        value: "",
      });
      yield* Effect.promise(() => refilled.page.close());

      // The same, where the page won't let the refilled box be emptied: private until it does.
      const locked = yield* releasedThenBack({
        script: `${unload} addEventListener("pageshow", () => { if (performance.getEntriesByType("navigation")[0]?.type === "back_forward") document.getElementById("code").readOnly = true; });`,
      });
      yield* Effect.promise(() =>
        locked.page.waitForFunction(`document.getElementById("code").readOnly`),
      );
      expect(yield* Effect.promise(() => locked.page.locator("#code").inputValue())).toBe(
        locked.typed,
      );
      expect(yield* locked.agentMayRead).toBe(false);
      expect(locked.privateTab()).toBe(true);
      expect((yield* locked.agentReads(`document.getElementById("code").value`))._tag).toBe(
        "Failure",
      );
      yield* Effect.promise(() =>
        locked.page.evaluate(`document.getElementById("code").readOnly = false`),
      );
      yield* Queue.take(locked.released);
      expect(locked.privateTab()).toBe(false);
      expect(yield* locked.agentReads(`document.getElementById("code").value`)).toMatchObject({
        _tag: "Success",
        value: "",
      });
      yield* Effect.promise(() => locked.page.close());
    }),
);

/** The page pushes a history entry as Back shows it: the tab is then on an entry no code went in on. */
const pushOnBack = `addEventListener("pageshow", (event) => { if (event.persisted || performance.getEntriesByType("navigation")[0]?.type === "back_forward") history.pushState(null, "", "/verify?step=2"); });`;

it.live(
  "back to a refilled page that moves itself to a new history entry, the code is cleared before any agent reads it",
  () =>
    Effect.gen(function* () {
      const moved = yield* releasedThenBack({
        script: `addEventListener("unload", () => {}); ${pushOnBack}`,
      });
      yield* Effect.promise(() => moved.page.waitForURL("**/verify?step=2"));
      expect(moved.restore).toBe("Navigation");
      expect(yield* Effect.promise(() => moved.page.locator("#code").inputValue())).toBe(
        moved.typed,
      );
      // regression: both checks judged by the entry, a new one, so the read got the refilled code.
      expect((yield* moved.agentReads(`document.getElementById("code").value`))._tag).toBe(
        "Failure",
      );
      expect(yield* moved.agentMayRead).toBe(true);
      expect(moved.privateTab()).toBe(false);
      expect(yield* moved.agentReads(`document.getElementById("code").value`)).toMatchObject({
        _tag: "Success",
        value: "",
      });
      yield* Effect.promise(() => moved.page.close());
    }),
);

it.live.skipIf(!fullChromium)(
  "back to a page kept whole for Back that moves itself to a new history entry, the tab is private until it clears",
  () =>
    Effect.gen(function* () {
      const kept = yield* Effect.acquireRelease(
        Effect.promise(() =>
          chromium.launch({
            headless: true,
            channel: "chromium",
            ignoreDefaultArgs: ["--disable-back-forward-cache"],
          }),
        ),
        (opened) => Effect.promise(() => opened.close()),
      );
      const back = yield* releasedThenBack({ on: kept, script: pushOnBack });
      // The restored page's own pushState, not a load state: a page restored whole doesn't load.
      yield* Effect.promise(() =>
        back.page.waitForFunction(`location.pathname + location.search === "/verify?step=2"`),
      );
      expect(back.restore).toBe("BackForwardCacheRestore");
      expect(yield* Effect.promise(() => back.page.locator("#code").inputValue())).toBe(back.typed);
      // regression: the restored document, code and all, was on a new entry, so it wasn't private.
      expect((yield* back.agentReads(`document.getElementById("code").value`))._tag).toBe(
        "Failure",
      );
      expect(yield* back.agentMayRead).toBe(false);
      yield* Queue.take(back.held);
      expect(back.privateTab()).toBe(true);
      expect(yield* back.agentMayRead).toBe(false);
      // The box shows again: the next try clears it, and the document goes back to agents.
      yield* Effect.promise(() =>
        back.page.evaluate(`document.getElementById("code").hidden = false`),
      );
      yield* Queue.take(back.released);
      expect(back.privateTab()).toBe(false);
      expect(yield* back.agentMayRead).toBe(true);
      expect(yield* back.agentReads(`document.getElementById("code").value`)).toMatchObject({
        _tag: "Success",
        value: "",
      });
    }).pipe(Effect.scoped),
);

it.live(
  "a read the person's Back lands in the middle of gives the agent nothing from the page, a failure included",
  () =>
    Effect.gen(function* () {
      const home = yield* releasedOnHome({ script: `addEventListener("unload", () => {});` });
      const failure = (read: () => Promise<unknown>) =>
        Effect.promise(() =>
          read().then(
            () => "answered",
            (error: Error) => error.message,
          ),
        );
      const throwsBox = {
        expression: `(() => { throw new Error("box: " + (document.getElementById("code")?.value ?? "none")); })()`,
      };
      // Off the private entry, the page's own error reaches the agent as it is.
      expect(
        yield* failure(() =>
          outsidePrivateHistory(home, () => home.operate("evaluate", throwsBox)),
        ),
      ).toContain("box: none");
      // regression: Back lands after the browser's first look, and the evaluation then throws on
      // the page it restored, refilled with the code; the error went to the agent, code and all.
      const refused = yield* failure(() =>
        outsidePrivateHistory(home, async () => {
          await home.page.goBack();
          return home.operate("evaluate", throwsBox);
        }),
      );
      expect(refused).toBe("The user is signing in on this tab. Wait for scient_account_sign_in.");
      // Unguarded, the same evaluation there tells the code.
      expect(yield* failure(() => home.operate("evaluate", throwsBox))).toContain(home.typed);

      // A status read that the tab passed through that page in shows neither its address nor
      // title; read where it stays, they show.
      yield* Effect.promise(() => home.page.goForward());
      const tab = [{ tabId: "tab-fixture", page: home.page, cdp: home.cdp }];
      const stays = yield* Effect.promise(() =>
        statusOffPrivateHistory(tab, async () => ({ ...home.status(), title: "Home" })),
      );
      expect(stays).toMatchObject({
        url: "https://example.com/home",
        title: "Home",
        tabs: [{ url: "https://example.com/home" }],
      });
      const reads: Array<PreviewAutomationStatus> = [];
      const passed = yield* Effect.promise(() =>
        statusOffPrivateHistory(tab, async () => {
          await home.page.goBack();
          reads.push({ ...home.status(), title: "Verify" });
          await home.page.goForward();
          return reads[0]!;
        }),
      );
      expect(reads[0]?.url).toBe("https://example.com/verify");
      expect(passed).toMatchObject({ url: null, title: null, tabs: [{ url: null }] });
      yield* Effect.promise(() => home.page.close());
    }),
);

it.live("HUJI combines the private PIN with a fresh code only on the chosen sign-in form", () =>
  Effect.gen(function* () {
    const page = yield* Effect.promise(() => browser.newPage());
    const cdp = yield* Effect.promise(() => page.context().newCDPSession(page));
    const origin = "https://idp.cc.huji.ac.il";
    const fixture = `<div role="alert">Incorrect username or password</div>
  <button type="button" onclick="document.querySelectorAll('form').forEach(f=>f.hidden=f.id!=='codes')">With OTP</button>
  <iframe srcdoc="" src="https://www.google.com/recaptcha/api2/anchor?k=fixture&size=invisible"></iframe>
  <form hidden method="post" id="hujicc-form-sms-request"><input id="hujicc-tz9" type="password" aria-label="ID number (9 digits)"><input id="hujicc-sms-email" type="email"><button type="submit" data-sitekey="fixture" id="hujicc-captcha-btn-sms-request">Send code</button></form>
  <form method="post"><input id="hujicc-username"><input type="password" id="hujicc-password-input"><button>Sign in</button></form>
  <form method="post" id="codes"><input type="password" id="hujicc-otp-username"><input type="password" id="hujicc-otp-password"><button type="submit" id="hujicc-captcha-btn-otp" data-sitekey="fixture">Enter</button></form>
  <script>document.addEventListener("submit",e=>{e.preventDefault();document.title=document.getElementById("hujicc-otp-username").value==="123456789"&&!document.getElementById("hujicc-username").value?document.getElementById("hujicc-otp-password").value:"wrong login";document.body.innerHTML="<button>Sign out</button>"})</script>`;
    yield* Effect.promise(async () => {
      await page.route("**/*", (route) =>
        route.fulfill({ contentType: "text/html", body: fixture }),
      );
      for (const url of [
        "https://other.example/simplesaml/module.php/hujicc/login",
        origin + "/other",
      ]) {
        await page.goto(url);
        expect(await page.evaluate(detectionScriptFor("id"))).not.toHaveProperty("hujiForm");
      }
      await page.goto(origin + "/simplesaml/module.php/hujicc/login");
      expect(await page.evaluate(detectionScriptFor())).not.toHaveProperty("hujiForm");
      await page
        .locator("form")
        .last()
        .evaluate((form) => (form.hidden = true));
      expect(await page.evaluate(detectionScriptFor("id"))).not.toHaveProperty("hujiForm");
      await page
        .locator("form")
        .last()
        .evaluate((form) => (form.hidden = false));
      await page
        .locator("form")
        .last()
        .evaluate((form) => form.setAttribute("action", "https://other.example"));
      expect(await page.evaluate(detectionScriptFor("id"))).not.toHaveProperty("hujiForm");
      await page
        .locator("form")
        .last()
        .evaluate((form) => form.removeAttribute("action"));
      await page.locator("#codes").evaluate((form) => (form.hidden = true));
      expect(await page.evaluate(detectionScriptFor())).toMatchObject({
        password: expect.any(String),
      });
      await page.evaluate(
        "document.querySelector('#hujicc-username').form.hidden=true;document.querySelector('#hujicc-form-sms-request').hidden=false",
      );
      expect(await page.evaluate(detectionScriptFor())).toMatchObject({
        password: null,
        username: null,
        otp: null,
      });
      await page.evaluate("document.querySelector('button').type='submit'");
      const noTab = await page.evaluate(detectionScriptFor("id"));
      expect(noTab).not.toHaveProperty("hujiTab");
      expect(noTab).toMatchObject({ challenge: "captcha" });
      await page.evaluate("document.querySelector('button').type='button'");
      expect(await page.evaluate(detectionScriptFor("id"))).toMatchObject({
        hujiTab: true,
        challenge: null,
        username: null,
        password: null,
        otp: null,
      });
      const generic = await page.evaluate(detectionScriptFor());
      expect(generic).not.toHaveProperty("hujiTab");
      expect(generic).toMatchObject({ challenge: "captcha" });

      // A genuine check must still stop the trial on either tab, even if it
      // appears only after the initial inspection.
      await page.evaluate(
        `document.body.insertAdjacentHTML("beforeend", '<p dir="rtl" class="hujicc-recaptcha-disclosure">אתר זה מוגן על ידי reCAPTCHA וחלות עליו <a href="https://policies.google.com/privacy">מדיניות הפרטיות</a> ו- <a href="https://policies.google.com/terms">תנאי השימוש</a> של גוגל.</p>')`,
      );
      const notice = page.locator(".hujicc-recaptcha-disclosure");
      expect(await page.evaluate(detectionScriptFor("id"))).toMatchObject({ challenge: null });
      await notice.evaluate((element) => element.insertAdjacentHTML("beforeend", "<input>"));
      expect(await page.evaluate(detectionScriptFor("id"))).toMatchObject({ challenge: "captcha" });
      await notice.locator("input").evaluate((input) => input.remove());
      const request = page.locator("#hujicc-captcha-btn-sms-request");
      await request.evaluate((button) => button.setAttribute("data-sitekey", "unmatched"));
      expect(await page.evaluate(detectionScriptFor("id"))).toMatchObject({ challenge: "captcha" });
      await request.evaluate((button) => button.setAttribute("data-sitekey", "fixture"));
      await page.evaluate(
        'document.body.insertAdjacentHTML("beforeend", \'<iframe title="reCAPTCHA challenge" srcdoc="check"></iframe>\')',
      );
      expect(await page.evaluate(detectionScriptFor("id"))).toMatchObject({ challenge: "captcha" });
      await page.locator("button", { hasText: "With OTP" }).click();
      expect(await page.evaluate(hujiSignInStopScript)).toEqual({ limited: false, captcha: true });
      await page.locator("iframe[title]").evaluate((frame) => frame.remove());
      expect(await page.evaluate(hujiSignInStopScript)).toEqual({ limited: false, captcha: false });
      // A challenge or a replacement at the same selector after inspection must stop the click.
      await page.locator("#hujicc-otp-username").fill("123456789");
      await page.locator("#hujicc-otp-password").fill("fixture");
      const seen = await accountsWorldEvaluation(
        cdp,
        { world: "accounts", expression: hujiDetectionScript },
        10000,
      );
      expect(seen).toMatchObject({ hujiForm: true, submitInstance: expect.any(String) });
      const submit = () =>
        accountsWorldDispatch(page, cdp, {
          world: "accounts",
          mode: "huji",
          document: seen.document,
          instance: seen.submitInstance,
          selector: seen.submit,
        });
      await page.evaluate(
        'document.body.insertAdjacentHTML("beforeend", \'<iframe title="reCAPTCHA challenge" srcdoc="check"></iframe>\')',
      );
      await expect(submit()).resolves.toEqual({ hujiStop: "challenge" });
      await page.locator("iframe[title]").evaluate((frame) => frame.remove());
      // A persistent obstruction must not result in a blind click.
      const submitter = page.locator("#hujicc-captcha-btn-otp");
      await submitter.evaluate((button) => {
        button.style.pointerEvents = "none";
      });
      await expect(submit()).resolves.toEqual({ hujiStop: "covered" });
      await submitter.evaluate((button) => {
        button.style.pointerEvents = "";
      });
      await page.locator("#hujicc-otp-password").fill("");
      await expect(submit()).resolves.toEqual({ hujiStop: "empty" });
      await page.locator("#hujicc-otp-password").fill("fixture");
      // Hover can itself redraw the submitter between the initial hit test and the press.
      await submitter.evaluate((button) =>
        button.addEventListener("mouseenter", () => button.replaceWith(button.cloneNode(true)), {
          once: true,
        }),
      );
      await expect(submit()).resolves.toEqual({ hujiStop: "button" });
      expect(await page.title()).toBe("");
      await page.evaluate(`document.addEventListener("click", e => {
        if (e.target.id === "hujicc-captcha-btn-otp" && !e.isTrusted) e.preventDefault();
      })`);
      await page.locator("#hujicc-otp-username").fill("");
      await page.locator("#hujicc-otp-password").fill("");
      await page.evaluate(
        "document.querySelector('#codes').hidden=true;document.querySelector('#hujicc-form-sms-request').hidden=false",
      );
    });
    // A background tab can stall in the ordinary locator click.
    const { broker } = tabBroker(page, cdp, { locatorClickAvailable: false });
    const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
    const key = new TOTP({ period: 60 });
    let submissions = 0;
    let posts = 0;
    let corrections = 0;
    const run = (trial: boolean) =>
      signIn(
        scope,
        {
          ...account,
          details: {
            kind: "website",
            sites: ["huji.ac.il", origin],
            username: "reader@example.org",
            hujiOtp: 60,
            institution: { name: "Example", domain: "huji.ac.il", entityId: origin + "/entity" },
          },
        },
        {
          hujiId: Redacted.make("123456789"),
          hujiPin: Redacted.make("test-prefix"),
          hujiKey: Redacted.make(key.toString()),
        },
        trial ? undefined : "tab-fixture",
        trial
          ? {
              userRun: true,
              newTab: true,
              stopAtCode: true,
              codeWaitMs: 0,
              beforeHujiSubmit: Effect.sync(() => {
                submissions++;
              }),
            }
          : {
              userRun: true,
              personTab: true,
              onPasswordReturn: () =>
                Effect.sync(() => {
                  corrections++;
                }),
              person: { waitMs: 2000, lookGapMs: 100, learnOrigins: false },
            },
      ).pipe(
        Effect.provideService(AccountsService, fake.service),
        Effect.provideService(PreviewAutomationBroker, broker),
        Effect.provideService(AgentInvocationContext, {
          ...scope,
          environmentId: EnvironmentId.make("env-fixture"),
          providerSessionId: "session-fixture",
          providerInstanceId: ProviderInstanceId.make("codex"),
          capabilities: new Set(["preview", "accounts"] as const),
          issuedAt: 0,
        }),
      );
    for (const trial of [true, false]) {
      const before = key.generate();
      const result = yield* run(trial);
      const sent = yield* Effect.promise(() => page.title());
      expect(result.outcome).toBe("signed-in");
      expect(submissions).toBe(1);
      expect([before, key.generate()].some((code) => sent === "test-prefix" + code)).toBe(true);
      expect(result).not.toHaveProperty("savedPasswordUsed");
      expect(result).toHaveProperty("savedHujiUsed", true);
      if (trial)
        yield* Effect.promise(async () => {
          // The profile run uses a real POST to a local fixture. The old form still
          // shows an error from before the attempt until the response commits.
          await page.reload();
          await page.route("**/hujicc/login", async (route) => {
            if (route.request().method() !== "POST") return route.abort();
            posts++;
            const body = new URLSearchParams(route.request().postData() ?? "");
            await page.waitForTimeout(1800);
            const title = body.get("user") === "123456789" ? body.get("code") : "wrong login";
            await route.fulfill({
              contentType: "text/html",
              body: `<title>${title}</title><button>Sign out</button>`,
            });
          });
          await page.evaluate(`
            // On the next visit HUJI restores the OTP pane itself. Its controls
            // exist before the tab transition and late layout are finished.
            document.querySelectorAll('form').forEach(f => f.hidden = f.id !== 'codes');
            const button = document.getElementById('hujicc-captcha-btn-otp');
            setTimeout(() => {
              const restored = button.cloneNode(true);
              button.replaceWith(restored);
              restored.addEventListener('mouseenter', () => { restored.style.marginLeft='16px'; }, {once:true});
            }, 300);
            // The final animation starts on fill and leaves the button below the fold.
            document.getElementById('hujicc-otp-password').addEventListener('input', () => {
              const restored = document.getElementById('hujicc-captcha-btn-otp');
              restored.style.pointerEvents='none';
              setTimeout(() => {
                restored.style.marginTop='1300px';
                restored.style.pointerEvents='auto';
              }, 180);
            }, {once:true});
            document.getElementById('hujicc-otp-username').name='user';
            document.getElementById('hujicc-otp-password').name='code';
            document.getElementById('codes').onsubmit=e=>e.stopPropagation();
          `);
        });
    }
    expect(posts).toBe(1);
    expect(corrections).toBe(0);
    yield* Effect.promise(() => page.close());
  }),
);

it("a sign-in form that posts into a lost connection reached no site, and one answered did", async () => {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.route("https://www.example.edu/**", (route) =>
      route.request().url().endsWith("/reset")
        ? route.abort("connectionreset")
        : route.request().url().endsWith("/down")
          ? route.fulfill({ status: 503, contentType: "text/html", body: "<p>Down</p>" })
          : route.fulfill({
              contentType: "text/html",
              body: '<form method="post" action="/reset"></form><script>document.forms[0].submit()</script>',
            }),
    );
    await page.goto("https://www.example.edu/redirect").catch(() => undefined);
    await page.waitForURL(/^chrome-error:/u);
    expect(await page.evaluate(signInDetectionScript)).toMatchObject({
      broken: true,
      unreached: true,
    });
    expect(pageState(await page.evaluate<PaperPage>(paperPageScript))).toEqual({
      state: "unreachable",
    });
    await page.goto("https://www.example.edu/down");
    const down = await page.evaluate(signInDetectionScript);
    expect(down).toMatchObject({ broken: true });
    expect(down).not.toHaveProperty("unreached");
    expect(pageState(await page.evaluate<PaperPage>(paperPageScript))).toEqual({
      state: "unclear",
    });
  } finally {
    await context.close();
  }
});
