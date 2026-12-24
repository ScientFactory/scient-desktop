import {
  AccountId,
  AccountsError,
  defaultAccountControls,
  defaultBrowserProfileRecord,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PreviewAutomationStatus } from "@t3tools/contracts/previewAutomation";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { signInDetectionScript } from "./detection.ts";
import { signIn, type SignInOptions } from "./engine.ts";

it.effect("handles sequential login steps and bounds retries without returning filled values", () =>
  Effect.gen(function* () {
    const profileId = BrowserProfileId.make("default");
    const scope = {
      threadId: ThreadId.make("thread-fixture"),
      projectId: ProjectId.make("project-fixture"),
      unattended: false,
    };
    const account: AccountSummary = {
      accountId: AccountId.make("acc_fixture1"),
      name: "Fixture",
      details: {
        kind: "website",
        sites: ["example.com"],
        username: "fixture-user",
        loginUrl: "https://login.example.com",
      },
      secrets: { password: { source: { type: "scient" } }, totp: { source: { type: "scient" } } },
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
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: "tab-fixture",
      url: "https://login.example.com",
      title: null,
      loading: false,
      defaultProfileId: profileId,
      profiles: [{ id: profileId, name: "Default" }],
      tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
    };
    let steps = 0;
    let stuck = false;
    let fills = 0;
    let rejected = false;
    let pending = 0;
    let settles = 0;
    /** The code page stays as it is until the code is sent. */
    let atCode = false;
    const cleared: unknown[] = [];
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          expect(request.scope.threadId).toBe(scope.threadId);
          let result: unknown = {};
          if (request.operation === "status" || request.operation === "open") result = status;
          // The key's steadiness reads wait half a second each; they are not counted here.
          if (
            request.operation === "accountWaitForLoad" &&
            (request.input as { settleMs?: number }).settleMs &&
            (request.input as { settleMs?: number }).settleMs !== 500
          )
            settles++;
          if (request.operation === "click" || request.operation === "press") atCode = false;
          if (request.operation === "accountType") {
            if ((request.input as { text: string }).text === "") cleared.push(request.input);
            else fills++;
          }
          // The page changes only between full looks; a look right before a submit isn't one.
          if (
            request.operation === "evaluate" &&
            (request.input as { expression?: string }).expression === signInDetectionScript
          ) {
            // A run starts over at the first page.
            if (steps === 0) atCode = false;
            const step = stuck ? 0 : atCode ? 2 : steps;
            if (!atCode) steps++;
            result = {
              origin: "https://login.example.com",
              username: step === 0 ? "#user" : null,
              password:
                rejected || step === 1 || (step === 2 && pending-- > 0) ? "#password" : null,
              otp: step === 2 ? "#otp" : null,
              // An authenticator's code box: the saved key answers it.
              ...(step === 2 ? { otpApp: true } : {}),
              submit: "button",
              challenge: null,
              signedIn: step === 3 && !rejected,
              refused: rejected && step > 0,
            };
            if (step === 2 && (result as { password: string | null }).password === null)
              atCode = true;
          }
          return result as A;
        }),
    });
    const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
    const run = (otp = "123456") =>
      signIn(scope, account, {
        password: Redacted.make("synthetic-password"),
        totp: Redacted.make(otp),
      }).pipe(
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
    // Scient typed the saved password, so the sign-in vouches for it.
    expect(yield* run()).toMatchObject({ outcome: "signed-in", savedPasswordUsed: true });
    expect(fills).toBe(3);
    stuck = true;
    steps = 0;
    expect((yield* run()).outcome).toBe("failed");
    // A site that keeps asking for the username is left alone after the second time.
    expect(steps).toBe(3);
    expect(cleared).toHaveLength(1);
    cleared.length = 0;
    stuck = false;
    rejected = true;
    steps = 0;
    settles = 0;
    const before = fills;
    expect((yield* run()).outcome).toBe("password-rejected");
    expect(fills - before).toBe(2);
    // One inspection, then five more while the page settles; one wait follows the submission.
    expect(steps).toBe(7);
    expect(settles).toBe(6);
    expect(cleared).toEqual([
      {
        origin: "https://login.example.com",
        selector: "#user",
        text: "",
        clear: true,
        expected: "fixture-user",
      },
      {
        origin: "https://login.example.com",
        selector: "#password",
        text: "",
        clear: true,
        expected: "synthetic-password",
      },
    ]);
    rejected = false;
    steps = 0;
    cleared.length = 0;
    expect((yield* run("invalid:totp")).outcome).toBe("failed");
    expect(cleared).toEqual([
      {
        origin: "https://login.example.com",
        selector: "#password",
        text: "",
        clear: true,
        expected: "synthetic-password",
      },
    ]);
    // A script-submitted password whose answer arrives after "load" is not a rejection.
    steps = 0;
    settles = 0;
    pending = 1;
    const beforeSlow = fills;
    expect((yield* run()).outcome).toBe("signed-in");
    // A wait after each submission, and one for the answer that arrives late.
    expect(settles).toBe(3);
    // The password was typed once, not resubmitted while the answer was pending.
    expect(fills - beforeSlow).toBe(2);
  }),
);

it.effect(
  "signs in on the agent's tab on the site, or opens the account's site, never a blank tab",
  () =>
    Effect.gen(function* () {
      const main = BrowserProfileId.make("default");
      const work = BrowserProfileId.make("work");
      const scope = {
        threadId: ThreadId.make("thread-fixture"),
        projectId: ProjectId.make("project-fixture"),
        unattended: false,
      };
      const account: AccountSummary = {
        accountId: AccountId.make("acc_fixture2"),
        name: "Fixture",
        details: { kind: "website", sites: ["example.com"], profileId: work },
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
      let status: PreviewAutomationStatus = {
        available: true,
        visible: false,
        tabId: "tab-main",
        url: "https://example.com/login",
        title: null,
        loading: false,
        defaultProfileId: main,
        profiles: [
          { id: main, name: "Main" },
          { id: work, name: "Work" },
        ],
        tabs: [
          {
            tabId: "tab-main",
            url: "https://example.com/login",
            profileId: main,
            ownedByCaller: true,
          },
        ],
      };
      const opens: unknown[] = [];
      const boundOperations: unknown[] = [];
      const broker = PreviewAutomationBroker.of({
        connect: () => Effect.succeed(Stream.empty),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
          Effect.sync(() => {
            if (request.operation === "open") opens.push(request.input);
            if (request.operation !== "status") boundOperations.push(request.input);
            if (request.operation === "evaluate")
              return {
                origin: "https://example.com",
                username: null,
                password: null,
                otp: null,
                submit: null,
                challenge: null,
                signedIn: true,
              } as A;
            return status as A;
          }),
      });
      const run = (tabId?: string, options?: SignInOptions, row = account) =>
        signIn(scope, row, { password: Redacted.make("synthetic-password") }, tabId, options).pipe(
          Effect.provideService(
            AccountsService,
            fakeAccounts({
              profiles: [defaultBrowserProfileRecord(main), defaultBrowserProfileRecord(work)],
            }).service,
          ),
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
      yield* run("tab-main");
      expect(opens[0]).toMatchObject({ reuseExistingTab: true, tabId: "tab-main" });
      expect(opens[0]).not.toHaveProperty("url");
      status = {
        ...status,
        tabs: [
          {
            tabId: "tab-main",
            url: "https://other.example.org",
            profileId: main,
            ownedByCaller: true,
          },
        ],
      };
      yield* run();
      expect(opens[1]).toMatchObject({
        url: "https://example.com",
        profileId: work,
        reuseExistingTab: false,
      });
      // The agent's own tab in the account's profile, on another site, is sent to the account's site.
      status = { ...status, tabs: [{ ...status.tabs![0]!, profileId: work }] };
      yield* run();
      expect(opens[2]).toMatchObject({ url: "https://example.com", reuseExistingTab: true });
      // The person's own tab on the site, which no agent owns: signed in right there.
      status = {
        ...status,
        tabs: [
          {
            tabId: "tab-person",
            url: "https://example.com/login",
            profileId: main,
            ownedByCaller: false,
          },
        ],
      };
      yield* run("tab-person", { personTab: true });
      expect(opens[3]).toMatchObject({ reuseExistingTab: true, tabId: "tab-person" });
      // No profile saved on this login. The chosen tab, not Main, determines its store.
      boundOperations.length = 0;
      status = {
        ...status,
        tabId: "tab-work",
        tabs: [
          {
            tabId: "tab-work",
            url: "https://example.com/login",
            profileId: work,
            ownedByCaller: true,
          },
        ],
      };
      yield* run(
        "tab-work",
        {
          strictProfile: true,
          persistentFor: (id) => Effect.succeed({ scientPersistentKey: "task:" + id }),
        },
        { ...account, details: { kind: "website", sites: ["example.com"] } },
      );
      expect(opens[4]).toMatchObject({ tabId: "tab-work", profileId: work });
      expect(boundOperations.length).toBeGreaterThan(1);
      for (const input of boundOperations)
        expect(input).toMatchObject({ scientPersistentKey: "task:work" });
      // A later self-chat run in the same thread may still see the preceding run's tab.
      yield* run(undefined, {
        strictProfile: true,
        persistentFor: (id) => Effect.succeed({ scientPersistentKey: "next:" + id }),
      });
      expect(opens[5]).toMatchObject({
        reuseExistingTab: false,
        profileId: work,
        scientPersistentKey: "next:work",
        url: "https://example.com",
      });
      expect(opens[5]).not.toHaveProperty("tabId");
    }),
);

it.effect(
  "tries the site when a saved sign-in address is dead, and stays on a page already open",
  () =>
    Effect.gen(function* () {
      const profileId = BrowserProfileId.make("default");
      const scope = {
        threadId: ThreadId.make("thread-fixture"),
        projectId: ProjectId.make("project-fixture"),
        unattended: true,
      };
      const account: AccountSummary = {
        accountId: AccountId.make("acc_fixture4"),
        name: "Fixture",
        details: {
          kind: "website",
          sites: ["example.com"],
          username: "fixture-user",
          loginUrl: "https://example.com/signin/old-step?token=expired",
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
      const tab = {
        tabId: "tab-fixture",
        url: "https://other.example.org",
        profileId,
        ownedByCaller: true,
      };
      let status: PreviewAutomationStatus = {
        available: true,
        visible: false,
        tabId: tab.tabId,
        url: tab.url,
        title: null,
        loading: false,
        defaultProfileId: profileId,
        profiles: [{ id: profileId, name: "Default" }],
        tabs: [tab],
      };
      let address = tab.url;
      const opened: Array<string | undefined> = [];
      const broker = PreviewAutomationBroker.of({
        connect: () => Effect.succeed(Stream.empty),
        focusHost: () => Effect.void,
        respond: () => Effect.void,
        invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
          Effect.sync(() => {
            if (request.operation === "open") {
              const { url } = request.input as { url?: string };
              opened.push(url);
              if (url) address = url;
            }
            if (request.operation !== "evaluate") return status as A;
            const dead = address.includes("old-step");
            return {
              origin: "https://example.com",
              username: null,
              password: null,
              otp: null,
              submit: null,
              challenge: null,
              ...(dead ? { broken: true } : {}),
              signedIn: !dead,
            } as A;
          }),
      });
      const run = signIn(scope, account, { password: Redacted.make("synthetic-password") }).pipe(
        Effect.provideService(
          AccountsService,
          fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] }).service,
        ),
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
      const passedThrough = yield* run;
      expect(passedThrough.outcome).toBe("signed-in");
      // Already signed in: no password was typed, so nothing is vouched for.
      expect(passedThrough).not.toHaveProperty("savedPasswordUsed");
      expect(opened).toEqual([
        account.details.kind === "website" ? account.details.loginUrl : "",
        "https://example.com",
      ]);

      opened.length = 0;
      address = "https://example.com/account-chooser";
      status = { ...status, tabs: [{ ...tab, url: address }] };
      expect((yield* run).outcome).toBe("signed-in");
      expect(opened).toEqual([undefined]);
    }),
);

it.effect("treats a library that sends the reader on to a publisher as signed in", () =>
  Effect.gen(function* () {
    // A two-step page on another site is still the sign-in, not the publisher.
    const twoStep = yield* librarySignIn({ origin: "https://api.duosecurity.com", otp: "#code" });
    expect(twoStep.outcome).toBe("needs-user");
    const publisher = yield* librarySignIn({ origin: "https://www.nature.com" });
    expect(publisher.outcome).toBe("signed-in");
  }),
);

const librarySignIn = (landing: { readonly origin: string; readonly otp?: string }) =>
  Effect.gen(function* () {
    const library: AccountSummary = {
      accountId: AccountId.make("acc_fixture5"),
      name: "Library",
      details: {
        kind: "website",
        sites: ["library.example.edu"],
        username: "fixture-user",
        proxyUrl: "https://library.example.edu/go?url={url}",
      },
      secrets: { password: { source: { type: "scient" } } },
      controls: defaultAccountControls("website"),
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const profileId = BrowserProfileId.make("default");
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: "tab-fixture",
      url: "https://library.example.edu",
      title: null,
      loading: false,
      defaultProfileId: profileId,
      profiles: [{ id: profileId, name: "Default" }],
      tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
    };
    let submitted = false;
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          if (request.operation === "click") submitted = true;
          if (request.operation !== "evaluate") return status as A;
          return {
            origin: submitted ? landing.origin : "https://library.example.edu",
            username: submitted ? null : "#user",
            password: submitted ? null : "#password",
            otp: submitted ? (landing.otp ?? null) : null,
            submit: submitted ? null : "button",
            challenge: null,
            signedIn: false,
          } as A;
        }),
    });
    const scope = {
      threadId: ThreadId.make("thread-fixture"),
      projectId: ProjectId.make("project-fixture"),
      unattended: true,
    };
    const result = yield* signIn(scope, library, {
      password: Redacted.make("synthetic-password"),
    }).pipe(
      Effect.provideService(
        AccountsService,
        fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] }).service,
      ),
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
    return result;
  });

const universitySignIn = (page: { readonly origin: string; readonly password?: string }) =>
  Effect.gen(function* () {
    const university: AccountSummary = {
      accountId: AccountId.make("acc_fixture6"),
      name: "Example University",
      details: {
        kind: "website",
        sites: ["example.edu"],
        username: "fixture-user",
        institution: {
          name: "Example University",
          entityId: "https://idp.example.edu/shibboleth",
          domain: "example.edu",
        },
      },
      secrets: { password: { source: { type: "scient" } } },
      controls: defaultAccountControls("website"),
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const profileId = BrowserProfileId.make("default");
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: "tab-fixture",
      url: null,
      title: null,
      loading: false,
      defaultProfileId: profileId,
      profiles: [{ id: profileId, name: "Default" }],
      tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
    };
    const opened: Array<unknown> = [];
    const typed: Array<unknown> = [];
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          if (request.operation === "open") opened.push(request.input);
          if (request.operation === "accountType") typed.push(request.input);
          if (request.operation !== "evaluate") return status as A;
          return {
            origin: page.origin,
            username: null,
            password: page.password ?? null,
            otp: null,
            submit: null,
            challenge: null,
            signedIn: false,
          } as A;
        }),
    });
    const scope = {
      threadId: ThreadId.make("thread-fixture"),
      projectId: ProjectId.make("project-fixture"),
      unattended: true,
    };
    const result = yield* signIn(scope, university, {
      password: Redacted.make("synthetic-password"),
    }).pipe(
      Effect.provideService(
        AccountsService,
        fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] }).service,
      ),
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
    return { result, opened, typed };
  });

it.effect("starts a university's sign-in from its link, and a live session passes through", () =>
  Effect.gen(function* () {
    const { result, opened } = yield* universitySignIn({ origin: "https://www.nature.com" });
    expect(result.outcome).toBe("signed-in");
    expect(JSON.stringify(opened)).toContain("fsso.springer.com");
  }),
);

it.effect("never types a saved password on a page the person hasn't signed in on", () =>
  Effect.gen(function* () {
    const { result, typed } = yield* universitySignIn({
      origin: "https://login.unknown.example",
      password: "#password",
    });
    expect(result.outcome).toBe("needs-user");
    expect(typed).toEqual([]);
  }),
);

it.effect("types nothing for an agent's sign-in once the account changed since it was read", () =>
  Effect.gen(function* () {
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
      secrets: { password: { source: { type: "scient" } } },
      controls: defaultAccountControls("website"),
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: "tab-fixture",
      url: "https://example.com/login",
      title: null,
      loading: false,
      defaultProfileId: profileId,
      profiles: [{ id: profileId, name: "Default" }],
      tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
    };
    const typed: unknown[] = [];
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          if (request.operation === "accountType") typed.push(request.input);
          if (request.operation === "evaluate")
            return {
              origin: "https://example.com",
              username: "#user",
              password: "#password",
              otp: null,
              submit: "button",
              challenge: null,
              signedIn: false,
            } as A;
          return (
            request.operation === "status" || request.operation === "open" ? status : {}
          ) as A;
        }),
    });
    const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
    const result = yield* signIn(
      scope,
      account,
      { password: Redacted.make("synthetic-password") },
      undefined,
      {
        // Turned Off while its password store was read.
        beforeType: () =>
          Effect.fail(new AccountsError({ reason: "denied", message: "Turned Off." })),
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
    expect(result).toMatchObject({ outcome: "failed", message: "Turned Off." });
    expect(typed).toEqual([]);
  }),
);

it.effect("a limit page after the password is a limit, never a refused password", () =>
  Effect.gen(function* () {
    const profileId = BrowserProfileId.make("default");
    const scope = {
      threadId: ThreadId.make("thread-fixture"),
      projectId: ProjectId.make("project-fixture"),
      unattended: true,
    };
    const account: AccountSummary = {
      accountId: AccountId.make("acc_fixture1"),
      name: "Fixture",
      details: { kind: "website", sites: ["example.com"], username: "fixture-user" },
      secrets: { password: { source: { type: "scient" } } },
      controls: defaultAccountControls("website"),
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: "tab-fixture",
      url: "https://example.com",
      title: null,
      loading: false,
      defaultProfileId: profileId,
      profiles: [{ id: profileId, name: "Default" }],
      tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
    };
    let submitted = false;
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          if (request.operation === "click" || request.operation === "press") submitted = true;
          if (
            request.operation === "evaluate" &&
            (request.input as { expression?: string }).expression === signInDetectionScript
          )
            // The site answers the password with a 429 page that still shows the form.
            return {
              origin: "https://example.com",
              username: "#user",
              password: "#password",
              otp: null,
              submit: "button",
              challenge: null,
              signedIn: false,
              limited: submitted,
            } as A;
          return (request.operation === "evaluate" ? {} : status) as A;
        }),
    });
    const fake = fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] });
    const result = yield* signIn(scope, account, {
      password: Redacted.make("synthetic-password"),
    }).pipe(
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
    expect(submitted).toBe(true);
    expect(result.outcome).toBe("limited");
  }),
);

it.effect("stops pressing a sign-in link that keeps leading back to itself", () =>
  Effect.gen(function* () {
    const landing = { signInLink: "#link", signInLinkName: "log in" };
    const signedIn = { signedIn: true };
    // regression: Facebook's remembered-login page got ten presses of one link over a minute.
    expect(yield* pressesLinks([landing])).toEqual({ outcome: "failed", presses: 2 });
    // regression: the same loop behind a passkey prompt was never noticed.
    expect(
      yield* pressesLinks([
        { challenge: "passkey", signInLink: "#link", signInLinkName: "enter your password" },
      ]),
    ).toEqual({ outcome: "failed", presses: 2 });
    // One address and one place on the page, but another question each time: that goes on.
    expect(
      yield* pressesLinks([
        landing,
        landing,
        { signInLink: "#link", signInLinkName: "use another account" },
        signedIn,
      ]),
    ).toEqual({ outcome: "signed-in", presses: 3 });
  }),
);

/** A sign-in on pages that only ever offer links: each press shows the next, the last one stays. */
const pressesLinks = (pages: ReadonlyArray<object>) =>
  Effect.gen(function* () {
    const account: AccountSummary = {
      accountId: AccountId.make("acc_fixture7"),
      name: "Fixture",
      details: { kind: "website", sites: ["example.com"], username: "fixture-user" },
      secrets: { password: { source: { type: "scient" } } },
      controls: defaultAccountControls("website"),
      status: "ready",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const profileId = BrowserProfileId.make("default");
    const status: PreviewAutomationStatus = {
      available: true,
      visible: false,
      tabId: "tab-fixture",
      url: "https://example.com",
      title: null,
      loading: false,
      defaultProfileId: profileId,
      profiles: [{ id: profileId, name: "Default" }],
      tabs: [{ tabId: "tab-fixture", url: null, profileId, ownedByCaller: true }],
    };
    let presses = 0;
    const broker = PreviewAutomationBroker.of({
      connect: () => Effect.succeed(Stream.empty),
      focusHost: () => Effect.void,
      respond: () => Effect.void,
      invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
        Effect.sync(() => {
          if (request.operation === "click") presses++;
          if (request.operation !== "evaluate") return status as A;
          return {
            origin: "https://example.com",
            url: `https://example.com/?try=${presses}`,
            username: null,
            password: null,
            otp: null,
            submit: null,
            challenge: null,
            signedIn: false,
            ...pages[Math.min(presses, pages.length - 1)],
          } as A;
        }),
    });
    const scope = {
      threadId: ThreadId.make("thread-fixture"),
      projectId: ProjectId.make("project-fixture"),
      unattended: true,
    };
    const { outcome } = yield* signIn(scope, account, {
      password: Redacted.make("synthetic-password"),
    }).pipe(
      Effect.provideService(
        AccountsService,
        fakeAccounts({ profiles: [defaultBrowserProfileRecord(profileId)] }).service,
      ),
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
    return { outcome, presses };
  });
