import {
  AccountId,
  AccountsError,
  defaultBrowserProfileRecord,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PreviewAutomationUnavailableError,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import type { TaskPin } from "../AccountPersistence.ts";
import { type ProfileDetection, profileDetectionScript } from "./profileDetection.ts";
import { signInOnPage } from "./signInOnPage.ts";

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
const requestedUrl = "https://example.com/report";
const input = {
  requestedUrl,
  pageUrl: "https://example.com/login",
  tabId: "tab-fixture",
  profileId: "default",
};

const run = (
  accounts: ReadonlyArray<AccountSummary>,
  options: {
    filled?: AccountId;
    pageUrl?: string;
    refused?: boolean;
    pin?: TaskPin | "unreadable";
    returnPage?: Partial<ProfileDetection>;
    navigationFailed?: boolean;
  } = {},
) => {
  const navigated: unknown[] = [];
  let submitted = false;
  const status: PreviewAutomationStatus = {
    available: true,
    visible: false,
    tabId: "tab-fixture",
    url: "https://example.com/home",
    title: null,
    loading: false,
    defaultProfileId: profileId,
    profiles: [{ id: profileId, name: "Default" }],
    tabs: [
      {
        tabId: "tab-fixture",
        url: options.pageUrl ?? input.pageUrl,
        profileId,
        ownedByCaller: true,
      },
    ],
  };
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) => {
      if (request.operation === "navigate" && options.navigationFailed)
        return Effect.fail(
          new PreviewAutomationUnavailableError({
            capability: "preview",
            environmentId: EnvironmentId.make("env-fixture"),
            threadId: scope.threadId,
          }),
        );
      return Effect.sync(() => {
        if (request.operation === "navigate") navigated.push(request.input);
        if (request.operation === "press" || request.operation === "click") submitted = true;
        if (
          request.operation === "evaluate" &&
          (request.input as { expression: string }).expression === profileDetectionScript
        )
          return {
            finalUrl: navigated.length ? requestedUrl : status.url,
            title: "Report",
            identity: "fixture-user",
            signOutLink: true,
            passwordField: false,
            deniedText: false,
            ...options.returnPage,
          } as A;
        const page = {
          origin: "https://example.com",
          username: submitted ? null : "#user",
          password: submitted ? null : "#password",
          otp: null,
          submit: "button",
          challenge: null,
          signedIn: submitted,
        };
        return (
          request.operation === "evaluate"
            ? page
            : navigated.length
              ? { ...status, url: options.returnPage?.finalUrl ?? requestedUrl }
              : status
        ) as A;
      });
    },
  });
  const fake = fakeAccounts({
    accounts,
    profiles: [defaultBrowserProfileRecord(profileId)],
    values: { password: "synthetic-password" },
    ...(options.filled ? { filledTab: { accountId: options.filled, url: input.pageUrl } } : {}),
  });
  const session = options.pin ? { ...scope, unattended: true, scheduledTaskId: "task" } : scope;
  return signInOnPage(session, { ...input, pageUrl: options.pageUrl ?? input.pageUrl }).pipe(
    Effect.provideService(AccountsService, {
      ...fake.service,
      taskPinOf: () => Effect.succeed(options.pin),
      ...(options.refused
        ? {
            authorizeUse: () =>
              Effect.fail(new AccountsError({ reason: "denied", message: "Turned Off." })),
          }
        : {}),
    }),
    Effect.provideService(PreviewAutomationBroker, broker),
    Effect.provideService(AgentInvocationContext, {
      ...scope,
      environmentId: EnvironmentId.make("env-fixture"),
      providerSessionId: "session-fixture",
      providerInstanceId: ProviderInstanceId.make("codex"),
      capabilities: new Set(["preview", "accounts"] as const),
      issuedAt: 0,
    }),
    Effect.map((result) => ({
      result,
      submitted,
      resolved: fake.calls.includes("resolve"),
      navigated,
      uses: fake.uses.filter((use) => use.target.type === "account"),
    })),
  );
};

it.effect("signs in with the Allowed saved sign-in and returns to the page the agent wanted", () =>
  Effect.gen(function* () {
    const { result, navigated, uses } = yield* run([account]);
    expect(result?.note).toBe("Signed in with Fixture.");
    expect(navigated).toEqual([{ url: requestedUrl }]);
    expect(uses[0]?.signInOutcome).toBe("signed-in");
  }),
);

const inProfile = (
  accountId: string,
  name: string,
  profileId: string | undefined,
): AccountSummary => ({
  ...account,
  accountId: AccountId.make(accountId),
  name,
  details: {
    kind: "website",
    sites: ["example.com"],
    username: name,
    ...(profileId ? { profileId } : {}),
  },
});

it.effect("uses the tab's profile's account, else the only one another profile has", () =>
  Effect.gen(function* () {
    const { result } = yield* run(
      [
        inProfile("acc_fixture2", "Personal", "personal"),
        inProfile("acc_fixture3", "Work", "default"),
      ],
      { returnPage: { identity: "Work" } },
    );
    expect(result?.note).toBe("Signed in with Work.");
    const only = yield* run([inProfile("acc_fixture2", "Personal", "personal")], {
      returnPage: { identity: "Personal" },
    });
    expect(only.result?.note).toBe("Signed in with Personal.");
    const two = yield* run([
      inProfile("acc_fixture2", "Personal", "personal"),
      inProfile("acc_fixture4", "Home", "home"),
    ]);
    expect(two.result).toBeUndefined();
  }),
);

it.effect("uses only the scheduled task's pinned login and stops when its identity changes", () =>
  Effect.gen(function* () {
    const pin: TaskPin = {
      scheduledTaskId: "task",
      accountId: account.accountId,
      profileId,
      environmentId: "env-fixture",
      username: "fixture-user",
      projectId: scope.projectId,
    };
    const other = inProfile("acc_fixture2", "Personal", "default");
    const selected = yield* run([other, account], { pin });
    expect(selected.navigated).toEqual([{ url: requestedUrl }]);
    expect(selected.uses[0]?.target).toEqual({ type: "account", accountId: account.accountId });
    expect(selected.result?.note).toBe("Signed in with Fixture.");
    const conflicting = yield* run([account, other], { pin, filled: other.accountId });
    expect(conflicting.resolved).toBe(false);
    expect(conflicting.submitted).toBe(false);
    const filled = yield* run([other, account], { filled: account.accountId });
    expect(filled.uses[0]?.target).toEqual({ type: "account", accountId: account.accountId });
    for (const stale of [
      pin,
      { ...pin, accountId: other.accountId },
      { ...pin, accountId: other.accountId, username: "Personal", profileId: "other" },
      "unreadable" as const,
    ]) {
      const blocked = yield* run([other], { pin: stale });
      expect(blocked.resolved).toBe(false);
      expect(blocked.submitted).toBe(false);
      expect(blocked.result?.note).not.toContain("Personal");
    }
  }),
);

it.effect("does not type a selected login on another tenant's sign-in page", () =>
  Effect.gen(function* () {
    const tenant = (name: string): AccountSummary => ({
      ...account,
      accountId: AccountId.make(`acc_fixture_${name}`),
      details: {
        kind: "website",
        sites: ["example.com"],
        username: "fixture-user",
        loginUrl: `https://example.com/t/${name}/login`,
      },
    });
    const work = tenant("work");
    const rows = [work, tenant("personal")];
    const other = yield* run(rows, {
      filled: work.accountId,
      pageUrl: "https://example.com/t/personal/login/?next=/report",
    });
    expect(other.resolved).toBe(false);
    expect(other.submitted).toBe(false);
    const own = yield* run(rows, {
      filled: work.accountId,
      pageUrl: "https://example.com/t/work/login",
    });
    expect(own.submitted).toBe(true);
  }),
);

it.effect("says it signed in, and what the requested page showed after", () =>
  Effect.gen(function* () {
    const done = "Signed in with Fixture.";
    for (const [options, note] of [
      // Most sites name nobody, and many send a sign-in on to another address.
      [{ returnPage: { identity: undefined } }, done],
      [{ returnPage: { finalUrl: "https://example.com/report/today" } }, done],
      [{ navigationFailed: true }, `${done} The requested page didn't load.`],
      [{ returnPage: { deniedText: true } }, `${done} The requested page shows access denied.`],
      [
        { returnPage: { passwordField: true } },
        `${done} The requested page still asks for a sign-in.`,
      ],
    ] as const) {
      const { result, submitted } = yield* run([account], options);
      expect(submitted).toBe(true);
      expect(result?.note).toBe(note);
    }
    const wrong = yield* run([account], { returnPage: { identity: "other-person" } });
    expect(wrong.result?.note).toContain("couldn't verify");
    expect(wrong.result?.note).not.toContain("other-person");
  }),
);

it.effect("leaves the choice to the agent when several accounts fit", () =>
  Effect.gen(function* () {
    const { result, uses } = yield* run([
      inProfile("acc_fixture2", "First", undefined),
      inProfile("acc_fixture3", "Second", undefined),
    ]);
    expect(result?.note).toContain("several saved accounts fit");
    expect(result?.note).toContain("acc_fixture2 (First)");
    expect(uses).toEqual([]);
  }),
);

it.effect("never retries a sign-in the site already rejected", () =>
  Effect.gen(function* () {
    const { result, uses } = yield* run([
      { ...account, signIn: { state: "password-rejected", at: "2026-01-01T00:00:00.000Z" } },
    ]);
    expect(result?.note).toContain("won't repeat it");
    expect(uses).toEqual([]);
  }),
);

it.effect("leaves Ask accounts to the agent's own sign-in call, and Off accounts alone", () =>
  Effect.gen(function* () {
    const ask = { ...account, controls: { ...account.controls, access: "ask" as const } };
    expect((yield* run([ask])).result?.note).toContain("scient_account_sign_in");
    const off = { ...account, controls: { ...account.controls, access: "off" as const } };
    expect((yield* run([off])).result).toBeUndefined();
  }),
);

it.effect("types nothing on the page once the account changed after the sign-in began", () =>
  Effect.gen(function* () {
    const { result, submitted } = yield* run([account], { refused: true });
    expect(result?.note).not.toBe("Signed in with Fixture.");
    expect(submitted).toBe(false);
  }),
);
