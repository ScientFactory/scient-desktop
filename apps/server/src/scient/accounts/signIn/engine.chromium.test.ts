import {
  AccountId,
  BrowserProfileId,
  EnvironmentId,
  PreviewAutomationTimeoutError,
  ProjectId,
  ProviderInstanceId,
  SAVED_KEY_CODE_ID,
  ThreadId,
  defaultBrowserProfileRecord,
  type AccountSummary,
  type PreviewAutomationStatus,
} from "@t3tools/contracts";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { AccountsService } from "../AccountsService.ts";
import {
  accountsWorldDispatch,
  accountsWorldEvaluation,
  typeAccountValue,
  waitForAccountPage,
} from "../agent/browserOperations.ts";
import { signIn } from "./engine.ts";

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
const tabBroker = (page: Page, cdp: CDPSession) => {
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
        return status();
      case "evaluate":
        return (
          accountsWorldEvaluation(cdp, input, timeoutMs) ??
          page.evaluate((input as { expression: string }).expression)
        );
      case "accountType":
        return typeAccountValue(page, cdp, input);
      case "accountWaitForLoad":
        return waitForAccountPage(page, input, timeoutMs);
      case "click":
      case "press":
        return accountsWorldDispatch(page, cdp, input) ?? null;
      default:
        throw new Error(`No ${operation} here.`);
    }
  };
  return PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.tryPromise({
        try: () => operate(request.operation, request.input, request.timeoutMs) as Promise<A>,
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
  });
};

/**
 * The person taps "Insert authenticator code" in their own tab; the site takes it and redraws
 * "Stay signed in?" with no reload, doing `redraw` to the code box.
 */
const tapKeyIn = (redraw: string) =>
  Effect.gen(function* () {
    const page = yield* Effect.promise(() => browser.newPage());
    const cdp = yield* Effect.promise(() => page.context().newCDPSession(page));
    yield* Effect.promise(() =>
      page.route("https://**/*", (route) =>
        route.request().method() === "POST"
          ? route.fulfill({ status: 204 })
          : route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: `<main><form id="verify"><p>Enter the code from your authenticator app.</p><input id="code" autocomplete="one-time-code"><button>Verify</button></form></main>
<script>
document.getElementById("verify").addEventListener("submit", (event) => {
  event.preventDefault();
  fetch("/verify", { method: "POST" }).then(() => {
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
    /** Done when a privacy hold lets the tab go. */
    const released = yield* Deferred.make<void>();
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
      Effect.provideService(AccountsService, {
        ...fake.service,
        removeAttempt: (id) =>
          fake.service
            .removeAttempt(id)
            .pipe(
              Effect.andThen(
                id.startsWith("held:") ? Deferred.succeed(released, undefined) : Effect.void,
              ),
            ),
      }),
      Effect.provideService(PreviewAutomationBroker, tabBroker(page, cdp)),
      Effect.provideService(AgentInvocationContext, {
        ...scope,
        environmentId: EnvironmentId.make("env-fixture"),
        providerSessionId: "session-fixture",
        providerInstanceId: ProviderInstanceId.make("codex"),
        capabilities: new Set(["preview", "accounts"] as const),
        issuedAt: 0,
      }),
    );
    const privateTab = () =>
      [...fake.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
    const shows = (code: string) =>
      page.evaluate(
        `document.documentElement.textContent.includes(${JSON.stringify(code)}) || [...document.querySelectorAll("input")].some(({ value }) => value.includes(${JSON.stringify(code)}))`,
      );
    return { page, fake, result, privateTab, shows, released };
  });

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
      yield* Deferred.await(hidden.released);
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
      yield* Deferred.await(tapped.released);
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
        yield* Deferred.await(tapped.released);
        expect([name, tapped.privateTab(), tapped.fake.handoffs.size]).toEqual([name, false, 0]);
        expect([name, tapped.page.isClosed()]).toEqual([name, false]);
        yield* Effect.promise(() => tapped.page.close());
      }
    }),
);
