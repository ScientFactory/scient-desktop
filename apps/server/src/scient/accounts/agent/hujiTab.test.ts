import {
  AccountId,
  EnvironmentId,
  PreviewTabId,
  ProviderInstanceId,
  ThreadId,
  defaultAccountControls,
  type AccountSignInAttempt,
  type AccountSummary,
  type AccountsSnapshot,
} from "@t3tools/contracts";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import { hujiTabRefusal } from "./hujiTab.ts";

const threadId = ThreadId.make("thread-fixture");
const tabId = PreviewTabId.make("tab-fixture");
const page = "https://idp.cc.huji.ac.il/simplesaml/module.php/hujicc/login?AuthState=x";
const field = { source: { type: "scient" as const } };
const proven = { ...field, verifiedAt: "2026-12-18T00:00:00.000Z" };
/** The university connected in Main with HUJI's code setup, as `id` with `username`. */
const university = (id: string, username: string, patch: Partial<AccountSummary> = {}) =>
  ({
    accountId: AccountId.make(`acc_huji_${id}`),
    name: "Hebrew University of Jerusalem",
    details: {
      kind: "website",
      sites: ["huji.ac.il", "https://idp.cc.huji.ac.il"],
      institution: { name: "HUJI", domain: "huji.ac.il", entityId: "https://idp.cc.huji.ac.il/e" },
      profileId: "default",
      username,
      hujiOtp: 60,
    },
    secrets: { hujiId: field, hujiPin: field, hujiKey: proven },
    controls: defaultAccountControls("website"),
    status: "ready",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  }) as AccountSummary;
const ada = university("ada01", "ada@mail.huji.ac.il");

/** Whether `rows` let the person's tab, as `tab` shows it, sign in to `accountId` by itself. */
const refusal = (
  rows: ReadonlyArray<AccountSummary>,
  options: {
    readonly tab?: Record<string, unknown> | undefined;
    readonly attempts?: ReadonlyArray<Partial<AccountSignInAttempt>>;
    readonly change?: Partial<AccountsService["Service"]>;
    readonly accountId?: AccountId;
  } = {},
) => {
  const fake = fakeAccounts({ accounts: [...rows] });
  const service = AccountsService.of({
    ...fake.service,
    snapshot: Effect.succeed({ accounts: rows, agentAccess: true } as unknown as AccountsSnapshot),
    attempts: Effect.succeed((options.attempts ?? []) as ReadonlyArray<AccountSignInAttempt>),
    ...options.change,
  });
  const shown = "tab" in options ? options.tab : { tabId, url: page, profileId: "lab" };
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>() => Effect.succeed({ tabId, tabs: shown ? [shown] : [] } as A),
  });
  return hujiTabRefusal({ accountId: options.accountId ?? ada.accountId, threadId, tabId }).pipe(
    Effect.provideService(AccountsService, service),
    Effect.provideService(PreviewAutomationBroker, broker),
    Effect.provideService(AgentInvocationContext, {
      threadId,
      environmentId: EnvironmentId.make("env-fixture"),
      providerSessionId: `user-run:${threadId}`,
      providerInstanceId: ProviderInstanceId.make("scient"),
      capabilities: new Set(["preview", "accounts"] as const),
      issuedAt: 0,
    }),
  );
};

it.effect("lets the person's HUJI tab in any profile sign in with proven codes alone", () =>
  Effect.gen(function* () {
    expect(yield* refusal([ada])).toBeUndefined();
    // A sign-in already running in the tab types there itself: busy, never the ID beside it.
    expect(
      yield* refusal([ada], { attempts: [{ threadId, tabId, state: "person" }] }),
    ).toMatchObject({ reason: "busy" });
    // Not the person's tab on HUJI's sign-in any more, or a private one: nothing starts.
    for (const tab of [
      undefined,
      { tabId, url: page, profileId: "lab", owner: "agent" },
      { tabId, url: "https://moodle.example.org/login", profileId: "lab" },
      { tabId, url: page, profileId: "incognito" },
    ])
      expect(yield* refusal([ada], { tab })).toMatchObject({ reason: "denied" });
  }),
);

it.effect("asks the rule every sign-in by itself asks, and never signs in another person", () =>
  Effect.gen(function* () {
    const denied = { reason: "denied" };
    // Unproven, or refused, codes: the person types them.
    for (const hujiKey of [field, { ...proven, refusedAt: proven.verifiedAt }])
      expect(
        yield* refusal([{ ...ada, secrets: { ...ada.secrets, hujiKey } } as AccountSummary]),
      ).toMatchObject(denied);
    // Renewal off, a failed sign-in on the site within the hour, a sign-out on purpose, one session.
    expect(
      yield* refusal([ada], { change: { renewAutomatically: Effect.succeed(false) } }),
    ).toMatchObject(denied);
    expect(
      yield* refusal([ada], { change: { signInBudget: () => Effect.succeed("site-failed") } }),
    ).toMatchObject(denied);
    expect(
      yield* refusal([
        { ...ada, signIn: { state: "signed-out", at: proven.verifiedAt, by: "action" } },
      ]),
    ).toMatchObject(denied);
    const one = { ...ada, details: { ...ada.details, oneSession: true } } as AccountSummary;
    expect(yield* refusal([one])).toMatchObject(denied);
    // The lab's own person, whose codes aren't proven: Main's proven login never signs in there.
    const theirs = university("bo01", "bo@mail.huji.ac.il", {
      details: { ...ada.details, profileId: "lab", username: "bo@mail.huji.ac.il" },
      secrets: { hujiId: field, hujiPin: field, hujiKey: field },
    } as Partial<AccountSummary>);
    expect(yield* refusal([ada, theirs])).toMatchObject(denied);
    expect(yield* refusal([ada, theirs], { accountId: theirs.accountId })).toMatchObject(denied);
  }),
);
