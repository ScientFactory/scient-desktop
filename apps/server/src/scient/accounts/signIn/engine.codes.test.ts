import * as Redacted from "effect/Redacted";
import {
  AccountId,
  AccountsError,
  BACKUP_CODE_ID,
  SAVED_KEY_CODE_ID,
  defaultBrowserProfileRecord,
  type AccountHandoff,
  type AccountSummary,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  PreviewAutomationControlInterruptedError,
  PreviewAutomationTimeoutError,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { PreviewAutomationBroker } from "../../../mcp/PreviewAutomationBroker.ts";
import { AgentInvocationContext } from "../../operations/AgentInvocationContext.ts";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
import type { CodeCandidate } from "./messageCodes.ts";
import { signIn } from "./engine.ts";
import * as Deferred from "effect/Deferred";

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
const status: PreviewAutomationStatus = {
  available: true,
  visible: false,
  tabId: "tab-fixture",
  url: "https://example.com",
  title: null,
  loading: false,
  defaultProfileId: profileId,
  profiles: [{ id: profileId, name: "Default" }],
  tabs: [{ tabId: "tab-fixture", url: "https://example.com", profileId, ownedByCaller: true }],
};

const run = (
  options: Parameters<typeof signIn>[4],
  accepted: string,
  origin: () => string = () => "https://example.com",
  session = scope,
  onKit: (kit: ReturnType<typeof fakeAccounts>) => void = () => undefined,
  shown: (
    typed: ReadonlyArray<string>,
    /** The page as the sign-in reads it, not another script run on it. */
    detecting: boolean,
    /** Submits so far: a site moves on when the code is sent, not as it is typed. */
    submits: number,
  ) => {
    readonly limited?: boolean;
    readonly otp?: string | null;
    readonly otpApp?: boolean;
    readonly otpDelivery?: boolean;
    readonly otpOnly?: boolean;
    readonly otpContext?: boolean;
    readonly otpSent?: "text" | "email";
    readonly otpTouched?: boolean;
    readonly challenge?: "push";
    readonly origin?: string;
    readonly document?: number;
    readonly otpBox?: string;
    readonly otpField?: string;
    readonly otpContainer?: string;
    readonly submitInstance?: string;
    readonly signedIn?: boolean;
    readonly username?: string | null;
    readonly password?: string | null;
  } = () => ({}),
  /** Clears of a typed field that fail before one works (Infinity: none does), and closes. */
  trouble: {
    clearFails?: number;
    closeFails?: boolean;
    typeFails?: boolean;
    /** Typing a value lands it in the page, then fails: a handler stalled it past its deadline. */
    landsThenFails?: boolean;
    /** The accounts world refuses to send a typed key: the page changed at the send. */
    sendRefused?: boolean;
    /** The send ends with the site maybe still having the key: a request unanswered, or silence. */
    sendPending?: "in flight" | "silent";
    /** The typed box is gone from the document: a clear works only where that counts (`gone`). */
    removed?: boolean;
    /** The browser shows the tab gone: the person closed it. */
    tabGone?: boolean;
    /** A person is using the page, so it refuses this step. */
    inUse?: (operation: string, input: unknown) => boolean;
    /** How long the page takes to load after a send. */
    loads?: "2 seconds";
    onWait?: (settleMs: number | undefined) => void;
  } = {},
  /** The row's saved values, its authenticator key included. */
  values: Parameters<typeof signIn>[2] = {},
  signInAccount: AccountSummary = account,
) => {
  const typed: string[] = [];
  /** Every accountType request as sent. */
  const typedInputs: Array<Record<string, unknown>> = [];
  const pressed: string[] = [];
  /** The deadline each send from the accounts world was given, and what it was asked. */
  const sendDeadlines: Array<number | undefined> = [];
  const sendInputs: Array<Record<string, unknown>> = [];
  const closed: string[] = [];
  /** What waited for the person while a clear kept failing. */
  const heldBy: string[] = [];
  let kit: ReturnType<typeof fakeAccounts> | undefined;
  const broker = PreviewAutomationBroker.of({
    connect: () => Effect.succeed(Stream.empty),
    focusHost: () => Effect.void,
    respond: () => Effect.void,
    invoke: <A>(request: Parameters<PreviewAutomationBroker["Service"]["invoke"]>[0]) =>
      Effect.suspend<
        A,
        PreviewAutomationControlInterruptedError | PreviewAutomationTimeoutError,
        never
      >(() => {
        if (request.operation === "close") closed.push(String(request.tabId));
        const landed =
          request.operation === "accountType" &&
          trouble.landsThenFails === true &&
          (request.input as { text: string }).text !== "";
        if (landed) typed.push((request.input as { text: string }).text);
        const refused =
          (request.operation === "close" && trouble.closeFails === true) ||
          (request.operation === "accountType" &&
            (request.input as { text: string }).text === "" &&
            (trouble.clearFails ?? 0) > 0) ||
          (request.operation === "accountType" && trouble.typeFails === true) ||
          landed ||
          (request.operation === "accountType" &&
            trouble.removed === true &&
            (request.input as { text: string; gone?: true }).text === "" &&
            (request.input as { gone?: true }).gone !== true) ||
          ((request.operation === "click" || request.operation === "press") &&
            trouble.sendRefused === true &&
            (request.input as { world?: string }).world === "accounts");
        if (trouble.inUse?.(request.operation, request.input))
          return Effect.fail(
            new PreviewAutomationControlInterruptedError({
              operation: request.operation,
              environmentId: EnvironmentId.make("env-fixture"),
              threadId: scope.threadId,
              clientId: "server-browser",
              connectionId: "fixture-connection",
              requestId: "fixture-request",
              timeoutMs: 1_000,
              remoteTag: "BrowserControlInterrupted",
              remoteMessageLength: 0,
              cause: "in use",
              reason: "humanControl",
            }),
          );
        if (request.operation === "accountType" && refused)
          trouble.clearFails = (trouble.clearFails ?? 0) - 1;
        if (refused) {
          heldBy.push(...[...kit!.handoffs.values()].map(({ kind }) => kind));
          return Effect.fail(
            new PreviewAutomationTimeoutError({
              operation: request.operation,
              environmentId: EnvironmentId.make("env-fixture"),
              threadId: scope.threadId,
              clientId: "server-browser",
              connectionId: "fixture-connection",
              requestId: "fixture-request",
              timeoutMs: 1_000,
            }),
          );
        }
        if (request.operation === "accountWaitForLoad")
          trouble.onWait?.((request.input as { settleMs?: number }).settleMs);
        const loading =
          request.operation === "accountWaitForLoad" &&
          trouble.loads &&
          (request.input as { settleMs?: number }).settleMs !== 0
            ? Effect.sleep(trouble.loads)
            : Effect.void;
        const answer = Effect.sync(() => {
          if (request.operation === "accountType") {
            typed.push((request.input as { text: string }).text);
            typedInputs.push(request.input as Record<string, unknown>);
          }
          if (request.operation === "click" || request.operation === "press")
            pressed.push(request.operation);
          const worldSend =
            (request.operation === "click" || request.operation === "press") &&
            (request.input as { world?: string }).world === "accounts";
          if (worldSend) {
            sendDeadlines.push(request.timeoutMs);
            sendInputs.push(request.input as Record<string, unknown>);
          }
          if (worldSend && trouble.sendPending !== undefined)
            return { unanswered: trouble.sendPending } as A;
          const signedIn = typed.includes(accepted);
          return (
            request.operation === "evaluate"
              ? {
                  origin: origin(),
                  username: null,
                  password: null,
                  otp: signedIn ? null : "#otp",
                  submit: "button",
                  challenge: null,
                  signedIn,
                  ...shown(
                    typed,
                    (request.input as { world?: string }).world === "accounts",
                    pressed.length,
                  ),
                }
              : request.operation === "status" && trouble.tabGone === true
                ? { ...status, tabId: null, tabs: [] }
                : status
          ) as A;
        });
        return loading.pipe(Effect.andThen(answer));
      }),
  });
  const fake = fakeAccounts({
    profiles: [defaultBrowserProfileRecord(profileId)],
    realCodeDelay: !!trouble.loads,
  });
  kit = fake;
  onKit(fake);
  return signIn(session, signInAccount, values, undefined, options).pipe(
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
    Effect.map((result) => ({
      result,
      typed,
      typedInputs,
      pressed,
      sendDeadlines,
      sendInputs,
      closed,
      heldBy,
      handoffs: fake.handoffs,
    })),
  );
};

it.effect("a code from the private card goes into the page and finishes the sign-in", () =>
  Effect.gen(function* () {
    const stages: unknown[] = [];
    const { result, typed, handoffs } = yield* run(
      {
        askCode: () => Effect.succeed("654321"),
        codes: nothingFound,
        observeCode: (event) => stages.push(event),
      },
      "654321",
    );
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["654321"]);
    expect(stages).toContainEqual({ stage: "detected" });
    expect(stages).toContainEqual({ stage: "typed", via: "provided", source: "other" });
    expect(stages).not.toContainEqual({ stage: "offered" });
    expect(JSON.stringify(stages)).not.toContain("654321");
    expect(handoffs.size).toBe(0);
  }),
);

it.effect("a code waits while a person uses the page, whoever gave it, and then goes in", () =>
  Effect.gen(function* () {
    const busy = (times: number) => {
      let left = times;
      return (operation: string) => operation === "accountType" && left-- > 0;
    };
    const found = finding(sure("111222"));
    let kit: ReturnType<typeof fakeAccounts> | undefined;
    for (const options of [
      { codes: found.codes },
      {
        // Between real looks the page settles for a while; this fixture's page answers at once.
        codes: { ...nothingFound, look: () => Effect.delay(nothingFound.look(), "2 seconds") },
        askCode: () => Effect.succeed("111222"),
      },
      { codes: nothingFound, agentCode: "111222" },
      {
        codes: {
          ...nothingFound,
          look: () =>
            Effect.sync(() => {
              const [handoffId, card] = [...kit!.handoffs.entries()][0]!;
              const codeId = card.codes?.[0]?.codeId;
              if (codeId && !kit!.chosen.has(handoffId)) kit!.chosen.set(handoffId, codeId);
              return unsure("111222");
            }),
        },
      },
    ]) {
      const fiber = yield* run(
        options,
        "111222",
        undefined,
        scope,
        (made) => (kit = made),
        undefined,
        { inUse: busy(2) },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("30 seconds");
      const { result, typed } = yield* Fiber.join(fiber);
      // regression: the refused keystroke ended the whole sign-in.
      expect(result.outcome).toBe("signed-in");
      expect(typed).toEqual(["111222"]);
    }
    expect(found.used).toEqual(["messages:111222"]);
  }),
);

it.effect("the same code from the person and from Scient goes in once, on a slow site", () =>
  Effect.gen(function* () {
    let asked = 0;
    let busy = 4;
    let reads = 0;
    const fiber = yield* run(
      {
        codes: finding(sure("111222")).codes,
        askCode: () =>
          Effect.suspend(() => (asked++ === 0 ? Effect.succeed("111222") : Effect.never)),
      },
      "never",
      undefined,
      scope,
      undefined,
      // The site takes a while to answer: its code box stays for the next looks.
      (_typed, detecting, submits) => {
        if (detecting && submits > 0) reads += 1;
        return reads > 3 ? { otp: null, signedIn: true } : {};
      },
      { inUse: (operation) => operation === "accountType" && busy-- > 0, loads: "2 seconds" },
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("60 seconds");
    const { result, typed, pressed } = yield* Fiber.join(fiber);
    // regression: both waited out the person's touch, then each typed and sent it.
    expect({ typed, pressed }).toEqual({ typed: ["111222"], pressed: ["click"] });
    expect(result.outcome).toBe("signed-in");
  }),
);

it.effect("over a code left for the person, only what they give afterwards goes in", () =>
  Effect.gen(function* () {
    // Refused once or more first, so both wait and either one is the first to get in.
    for (const { busy, answer, tapped, sends } of [
      { busy: 2, answer: "0 seconds", tapped: false, sends: 1 },
      { busy: 3, answer: "0 seconds", tapped: false, sends: 1 },
      { busy: 4, answer: "0 seconds", tapped: true, sends: 1 },
      { busy: 3, answer: "0 seconds", tapped: true, sends: 1 },
      { busy: 0, answer: "20 seconds", tapped: false, sends: 2 },
    ] as const) {
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      let taps = 0;
      let fills = 0;
      let clicks = 0;
      let asked = 0;
      let budget = 0;
      const fiber = yield* run(
        {
          codes: {
            ...nothingFound,
            look: () =>
              Effect.sync(() => {
                if (!tapped) return sure("111222");
                const [handoffId, card] = [...kit!.handoffs.entries()][0]!;
                const codeId = card.codes?.[0]?.codeId;
                if (codeId && taps++ === 0) kit!.chosen.set(handoffId, codeId);
                return unsure("111222");
              }).pipe(Effect.delay("1 second")),
          },
          askCode: () =>
            Effect.suspend(() =>
              asked++ === 0 ? Effect.succeed("111222").pipe(Effect.delay(answer)) : Effect.never,
            ),
          fallback: () => Effect.sync(() => (budget += 1) > 0),
        },
        "never",
        undefined,
        scope,
        (made) => (kit = made),
        undefined,
        {
          inUse: (operation) =>
            operation === "accountType"
              ? ++fills <= busy
              : operation === "click"
                ? ++clicks === 1
                : false,
        },
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("15 minutes");
      const { typed, pressed } = yield* Fiber.join(fiber);
      // regression: the other answer typed over it and sent it, on the person's page.
      const went = { typed: typed.filter(Boolean).length, pressed: pressed.length };
      expect({ busy, tapped, taps: taps > 0, ...went }).toEqual({
        busy,
        tapped,
        taps: tapped,
        typed: sends,
        pressed: sends - 1,
      });
      if (sends === 1) expect(budget).toBe(0);
    }
  }),
);

it.effect(
  "a choice made before a code was left for the person is dropped, a later one counts",
  () =>
    Effect.gen(function* () {
      for (const { early, typedCodes } of [
        { early: true, typedCodes: ["111111"] },
        { early: false, typedCodes: ["111111", "222222"] },
      ]) {
        let kit: ReturnType<typeof fakeAccounts> | undefined;
        let clicks = 0;
        let looks = 0;
        const tap = Effect.suspend(() => {
          const [handoffId, card] = [...kit!.handoffs.entries()][0]!;
          // As the service does: refused while another code holds the card.
          return kit!.service.claimHandoffCode(handoffId).pipe(
            Effect.map((free) => {
              expect(free).toBe(true);
              kit!.chosen.set(handoffId, card.codes![0]!.codeId);
            }),
          );
        });
        const fiber = yield* run(
          {
            codes: {
              ...nothingFound,
              look: () =>
                Effect.gen(function* () {
                  looks += 1;
                  // Early: tapped during a slow look, before the chat's answer is left in the box.
                  if (early && looks === 2) {
                    yield* tap;
                    yield* Effect.sleep("10 seconds");
                  }
                  if (!early && looks === 1) return sure("111111");
                  if (!early && looks === 4) yield* tap;
                  return unsure("222222");
                }),
            },
            ...(early
              ? { askCode: () => Effect.succeed("111111").pipe(Effect.delay("5 seconds")) }
              : {}),
          },
          "never",
          undefined,
          scope,
          (made) => (kit = made),
          undefined,
          { inUse: (operation) => operation === "click" && ++clicks === 1, loads: "2 seconds" },
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("15 minutes");
        const { typed, pressed } = yield* Fiber.join(fiber);
        expect({ early, typed: typed.filter(Boolean), pressed: pressed.length }).toEqual({
          early,
          typed: typedCodes,
          pressed: typedCodes.length - 1,
        });
      }
    }),
);

it.effect("an answer waiting since the first code left never types over the second", () =>
  Effect.gen(function* () {
    let kit: ReturnType<typeof fakeAccounts> | undefined;
    let clicks = 0;
    let looks = 0;
    let waits = 0;
    let tapped = false;
    const fiber = yield* run(
      {
        codes: {
          ...nothingFound,
          look: () =>
            Effect.gen(function* () {
              if (looks++ === 0) return sure("111111");
              const [handoffId, card] = [...kit!.handoffs.entries()][0]!;
              const codeId = card.codes?.[0]?.codeId;
              if (codeId && waits > 0 && !tapped) {
                tapped = true;
                expect(yield* kit!.service.claimHandoffCode(handoffId)).toBe(true);
                kit!.chosen.set(handoffId, codeId);
              }
              return unsure("222222");
            }),
        },
        askCode: () => Effect.succeed("333333").pipe(Effect.delay("5 seconds")),
      },
      "never",
      undefined,
      scope,
      (made) => (kit = made),
      undefined,
      {
        inUse: (operation, input) =>
          operation === "click"
            ? ++clicks <= 2
            : operation === "accountType" &&
              (input as { text: string }).text === "333333" &&
              clicks < 2 &&
              ++waits > 0,
        loads: "2 seconds",
      },
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("15 minutes");
    const { typed, pressed } = yield* Fiber.join(fiber);
    expect({ tapped, waited: waits > 0, typed: typed.filter(Boolean), pressed }).toEqual({
      tapped: true,
      waited: true,
      typed: ["111111", "222222"],
      pressed: [],
    });
  }),
);

it.effect("after a person interrupts, their own digits are neither replaced nor cleared", () =>
  Effect.gen(function* () {
    let fills = 0;
    const { result, typedInputs, pressed } = yield* run(
      { codes: finding(sure("111222")).codes },
      "never",
      undefined,
      scope,
      undefined,
      () => (fills > 0 ? { otpTouched: true } : {}),
      { inUse: (operation) => operation === "accountType" && ++fills <= 1 },
    );
    expect({ typedInputs, pressed }).toEqual({ typedInputs: [], pressed: [] });
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("a person arriving before the last look has the code, as at the send itself", () =>
  Effect.gen(function* () {
    let typedOnce = false;
    let looks = 0;
    const found = finding(sure("111222"));
    const { typed, pressed } = yield* run(
      { codes: found.codes },
      "never",
      undefined,
      scope,
      undefined,
      (typed) => {
        typedOnce = typed.length > 0;
        return {};
      },
      {
        inUse: (operation, input) =>
          operation === "evaluate" &&
          (input as { world?: string }).world !== "accounts" &&
          ++looks > 0,
      },
    );
    expect({ typedOnce, looks }).toEqual({ typedOnce: true, looks: 1 });
    // regression: it read as a check on the page, and the code as sent and refused.
    expect({ typed: typed.filter(Boolean), pressed }).toEqual({ typed: ["111222"], pressed: [] });
    expect(found).toMatchObject({ used: ["messages:111222"], sent: [] });
  }),
);

it.effect("a push that becomes a code takes the first code found", () =>
  Effect.gen(function* () {
    for (const options of [
      { codes: finding(sure("111222")).codes },
      { codes: nothingFound, agentCode: "111222" },
    ]) {
      let reads = 0;
      const { result, typed } = yield* run(
        options,
        "111222",
        undefined,
        scope,
        undefined,
        (typed, detecting) => {
          if (detecting) reads += 1;
          return typed.length === 0 && reads < 3 ? { otp: null, challenge: "push" } : {};
        },
      );
      // regression: the code was used up before its box was known.
      expect({ outcome: result.outcome, typed }).toEqual({
        outcome: "signed-in",
        typed: ["111222"],
      });
    }
  }),
);

it.effect.each([
  { fate: "spends it once it goes in", busyFills: 1, typed: ["999999", "111222"], returned: 0 },
  { fate: "gives it back if it never does", busyFills: 999, typed: ["999999"], returned: 1 },
])("a fallback code the person's touch holds up $fate", ({ busyFills, typed, returned }) =>
  Effect.gen(function* () {
    let fills = 0;
    let budget = 1;
    let back = 0;
    const ran = yield* run(
      {
        codes: finding(sure("999999"), sure("111222")).codes,
        fallback: () => Effect.sync(() => budget-- > 0),
        returnFallback: Effect.sync(() => void back++),
      },
      "111222",
      undefined,
      scope,
      undefined,
      (sent) => (sent.includes("999999") ? { otp: "#otp-again" } : {}),
      {
        inUse: (operation) => operation === "accountType" && ++fills > 1 && fills <= 1 + busyFills,
      },
    );
    expect(ran.typed).toEqual(typed);
    expect(ran.result.outcome).toBe(returned ? "needs-user" : "signed-in");
    // Asked of the login's daily budget once, however often it is tried again.
    expect({ budget, back }).toEqual({ budget: 0, back: returned });
  }),
);

it.effect("a tab closed before a fallback code goes in gives the login's fallback back", () =>
  Effect.gen(function* () {
    let kit: ReturnType<typeof fakeAccounts> | undefined;
    let asked = 0;
    let back = 0;
    const checking = yield* Deferred.make<void>();
    const fiber = yield* run(
      {
        codes: finding(sure("999999"), sure("111222")).codes,
        fallback: () => Effect.sync(() => (asked += 1) > 0),
        returnFallback: Effect.sync(() => void back++),
        beforeType: () =>
          Effect.suspend(() =>
            asked === 0
              ? Effect.void
              : Deferred.succeed(checking, undefined).pipe(Effect.andThen(Effect.never)),
          ),
      },
      "111222",
      undefined,
      scope,
      (made) => (kit = made),
      (sent) => (sent.includes("999999") ? { otp: "#otp-again" } : {}),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    yield* TestClock.adjust("30 seconds");
    yield* Deferred.await(checking);
    for (const wait of (yield* kit!.service.signInAttempts).tabWaits)
      yield* Deferred.succeed(wait.closed, undefined);
    const { typed } = yield* Fiber.join(fiber);
    expect(typed.filter((text) => text !== "")).toEqual(["999999"]);
    expect({ asked, back }).toEqual({ asked: 1, back: 1 });
  }),
);

it.effect("only a code Scient typed and sent vouches for its sender", () =>
  Effect.gen(function* () {
    const sent = finding(sure("111222"));
    yield* run({ codes: sent.codes }, "111222");
    expect(sent).toMatchObject({ used: ["messages:111222"], sent: ["messages:111222"] });
    // The person finished by themselves just before the code they had chosen could go in.
    const chosen = finding(unsure("111222"));
    let kit: ReturnType<typeof fakeAccounts> | undefined;
    let finished = false;
    const { result, typed } = yield* run(
      {
        codes: {
          ...chosen.codes,
          look: () =>
            Effect.sync(() => {
              const [handoffId, card] = [...kit!.handoffs.entries()][0]!;
              const codeId = card.codes?.[0]?.codeId;
              if (codeId && !kit!.chosen.has(handoffId)) kit!.chosen.set(handoffId, codeId);
              return unsure("111222");
            }),
          sourceOn: () => Effect.sync(() => (finished = true)),
        },
      },
      "never",
      undefined,
      scope,
      (made) => (kit = made),
      () => (finished ? { otp: null, signedIn: true } : {}),
    );
    expect(result.outcome).toBe("signed-in");
    expect({ typed, finished, sent: chosen.sent }).toEqual({ typed: [], finished: true, sent: [] });
  }),
);

it.effect("a card shared while it waits keeps the visitor's half-typed code", () =>
  Effect.gen(function* () {
    let kit: ReturnType<typeof fakeAccounts> | undefined;
    let looks = 0;
    let touched = false;
    const { typed } = yield* run(
      {
        codes: {
          ...nothingFound,
          look: () =>
            Effect.gen(function* () {
              looks += 1;
              if (looks === 2) {
                // Shared, used and stopped within one look: what they typed is still theirs.
                const { privateSignIns } = yield* kit!.service.signInAttempts;
                const card = [...kit!.handoffs.values()][0]!;
                yield* privateSignIns.shareCard(card, card.tabId!, "Work", Effect.succeed(true));
                touched = true;
                privateSignIns.endCard(card.handoffId);
              }
              return looks < 2 ? unsure() : sure("111222");
            }),
        },
      },
      "111222",
      undefined,
      scope,
      (made) => (kit = made),
      () => (touched ? { otpTouched: true } : {}),
    );
    expect(looks).toBeGreaterThan(2);
    expect(typed).toEqual([]);
  }),
);

const candidate = (code: string): CodeCandidate => ({
  key: `messages:${code}`,
  code,
  source: "messages",
  at: Date.UTC(2026, 10, 26),
  sender: "32665",
  toAccount: undefined,
});
const nothingFound = {
  enabled: Effect.succeed(true),
  look: () => Effect.succeed({ automatic: undefined, offered: [] }),
  used: () => Effect.void,
};
/** One certain code a look finds by itself, as `chooseCode` leaves it. */
const sure = (code: string) => ({ automatic: candidate(code), offered: [candidate(code)] });
const unsure = (...codes: ReadonlyArray<string>) => ({
  automatic: undefined,
  offered: codes.map(candidate),
});
/** Each look gives the next of `looks`, then the last one again. */
const finding = (
  ...looks: ReadonlyArray<{
    readonly automatic: CodeCandidate | undefined;
    readonly offered: ReadonlyArray<CodeCandidate>;
  }>
) => {
  const used: string[] = [];
  const sent: string[] = [];
  let at = 0;
  return {
    used,
    sent,
    codes: {
      enabled: Effect.succeed(true),
      look: () => Effect.sync(() => looks[Math.min(at++, looks.length - 1)]!),
      used: (found: CodeCandidate | undefined, submitted: boolean) =>
        Effect.sync(() => {
          if (!found) return;
          used.push(found.key);
          if (submitted) sent.push(found.key);
        }),
    },
  };
};

/** A sign-in asked for over WhatsApp: when the person's link is ready, in ms from the start. */
const sharedAt = Effect.fnUntraced(function* (
  codes: NonNullable<NonNullable<Parameters<typeof signIn>[4]>["codes"]>,
  adjust: ReadonlyArray<number>,
) {
  const shown = new Set<string>();
  const fiber = yield* run(
    {
      // Between real looks the page settles for two seconds; this fixture's page answers at once.
      codes: {
        ...codes,
        look: (input) => Effect.sleep("2 seconds").pipe(Effect.andThen(codes.look(input))),
      },
      privatePage: () => ({
        active: () => true,
        current: Effect.succeed(true),
        show: (handoffId) => void shown.add(handoffId),
        hide: () => undefined,
        finish: () => undefined,
      }),
    },
    "111222",
  ).pipe(Effect.forkChild);
  const ready: boolean[] = [];
  for (const ms of adjust) {
    yield* TestClock.adjust(ms);
    ready.push(shown.size > 0);
  }
  return { fiber, shown, ready };
});

it.effect("a code Scient finds by itself sends the person no link", () =>
  Effect.gen(function* () {
    const none = unsure();
    const { fiber, shown } = yield* sharedAt(finding(none, none, sure("111222")).codes, [30_000]);
    const { result, typed } = yield* Fiber.join(fiber);
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["111222"]);
    expect(shown.size).toBe(0);
  }),
);

it.effect("the link goes out when no code turned up, and at once when the person is needed", () =>
  Effect.gen(function* () {
    for (const codes of [
      nothingFound,
      {
        ...nothingFound,
        look: () =>
          Effect.succeed({ automatic: undefined, offered: [], codeIssue: "empty" as const }),
      },
    ]) {
      const waited = yield* sharedAt(codes, [10_000, 8_000, 10_000]);
      expect(waited.ready).toEqual([false, false, true]);
      yield* Fiber.interrupt(waited.fiber);
    }
    for (const codes of [
      { ...nothingFound, enabled: Effect.succeed(false) },
      finding(unsure("111222", "333444")).codes,
      {
        ...nothingFound,
        look: () =>
          Effect.succeed({ automatic: undefined, offered: [], codeIssue: "unavailable" as const }),
      },
    ]) {
      const asked = yield* sharedAt(codes, [5_000]);
      expect(asked.ready).toEqual([true]);
      yield* Fiber.interrupt(asked.fiber);
    }
  }),
);

it.effect("a certain code found in Messages or Mail goes in with nobody, even unattended", () =>
  Effect.gen(function* () {
    const found = finding(sure("111222"));
    let codeSteps = 0;
    const { result, typed } = yield* run(
      { codes: found.codes, onCodeStep: () => Effect.sync(() => ((codeSteps += 1), true)) },
      "111222",
      undefined,
      { ...scope, unattended: true },
    );
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["111222"]);
    expect(found.used).toEqual(["messages:111222"]);
    // Read from Messages, it was still texted to the person: the next renewal says so first.
    expect(codeSteps).toBeGreaterThan(0);
  }),
);

it.effect("one automatic code per challenge: after a refusal the next found code waits", () =>
  Effect.gen(function* () {
    const found = finding(sure("999999"), sure("111222"));
    const { result, typed } = yield* run({ codes: found.codes }, "111222", undefined, {
      ...scope,
      unattended: true,
    });
    // The refused code is cleared before anyone gets the tab back; the next one is only offered.
    expect(typed).toEqual(["999999", ""]);
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("a code spent before a resume is not spent again on the same challenge", () =>
  Effect.gen(function* () {
    // Spent on this attempt's field before it was kept; the resume carries a later submit time,
    // and the site may have emptied the field meanwhile.
    const found = finding(sure("111222"));
    const { result, typed } = yield* run(
      {
        codes: found.codes,
        attemptId: "attempt-fixture",
        resume: {
          submittedAt: Date.UTC(2026, 10, 26, 12),
          submissions: [
            { origin: "https://example.com", fields: ["password"], otpPeriod: undefined },
            {
              origin: "https://example.com",
              fields: ["otp"],
              otpPeriod: undefined,
              found: true,
              challenge: "attempt-fixture|https://example.com|#otp",
            },
          ],
        },
      },
      "111222",
      undefined,
      { ...scope, unattended: true },
    );
    expect(typed).toEqual([]);
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("a new challenge's code is the one fallback, and the login's budget can refuse it", () =>
  Effect.gen(function* () {
    // The refused code brings a fresh code field: a new challenge, so a new automatic code.
    const askAgain = (typed: ReadonlyArray<string>) =>
      typed.includes("999999") ? { otp: "#otp-again" } : {};
    const attempt = (budget: boolean) =>
      run(
        {
          codes: finding(sure("999999"), sure("111222")).codes,
          fallback: () => Effect.succeed(budget),
        },
        "111222",
        undefined,
        { ...scope, unattended: true },
        undefined,
        askAgain,
      );
    const allowed = yield* attempt(true);
    expect(allowed.result.outcome).toBe("signed-in");
    expect(allowed.typed).toEqual(["999999", "111222"]);
    const refused = yield* attempt(false);
    expect(refused.typed.filter(Boolean)).toEqual(["999999"]);
  }),
);

it.effect("a limit that appears before the code goes in stops the sign-in", () =>
  Effect.gen(function* () {
    // The site starts limiting between the look that found the code and its typing.
    let limiting = false;
    const { result, typed } = yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          look: () =>
            Effect.sync(() => {
              limiting = true;
              return sure("111222");
            }),
          used: () => Effect.void,
        },
      },
      "111222",
      undefined,
      { ...scope, unattended: true },
      undefined,
      () => (limiting ? { limited: true } : {}),
    );
    expect(typed).toEqual([]);
    expect(result.outcome).toBe("limited");
  }),
);

it.effect("two codes wait for the person's Insert, and only the chosen one goes in", () =>
  Effect.gen(function* () {
    const fake = { chosen: undefined as undefined | ((id: string) => void) };
    const offered = unsure("111111", "222222");
    let looks = 0;
    let handoffs: Map<string, AccountHandoff> | undefined;
    const { result, typed } = yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          look: () =>
            Effect.sync(() => {
              // By the second look the card shows both; the person picks the second.
              const card = handoffs && [...handoffs.values()][0];
              if (looks++ === 1 && card?.codes) fake.chosen?.(card.codes[1]!.codeId);
              return offered;
            }),
          used: () => Effect.void,
        },
      },
      "222222",
      undefined,
      scope,
      (kit) => {
        handoffs = kit.handoffs;
        fake.chosen = (codeId) => void kit.chosen.set([...kit.handoffs.keys()][0]!, codeId);
      },
    );
    expect(offered.automatic).toBeUndefined();
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["222222"]);
  }),
);

it.effect("an offered code says how it was found, in a form an older client still reads", () =>
  Effect.gen(function* () {
    const chat: CodeCandidate = {
      ...candidate("333333"),
      key: "whatsapp:1",
      source: "whatsapp",
      sender: "15550001111@s.whatsapp.net",
      senderName: "Example",
    };
    const guessed: CodeCandidate = { ...candidate("444444"), ambiguous: true };
    let shown: AccountHandoff | undefined;
    let handoffs: Map<string, AccountHandoff> | undefined;
    const stages: string[] = [];
    const { typed } = yield* run(
      {
        observeCode: ({ stage }) => stages.push(stage),
        codes: {
          enabled: Effect.succeed(true),
          look: () =>
            Effect.sync(() => {
              shown ??= handoffs && [...handoffs.values()].find(({ codes }) => codes?.length);
              return { automatic: undefined, offered: [chat, guessed] };
            }),
          used: () => Effect.void,
        },
      },
      "333333",
      undefined,
      scope,
      (kit) => {
        handoffs = kit.handoffs;
      },
    );
    // Named or not, a chat's code says who sent it: the chat's name, not its number. A number
    // picked among a message's others says so, never its digits.
    expect(stages).toContain("offered");
    expect(stages).not.toContain("typed");
    expect(shown?.codes).toEqual([
      expect.objectContaining({ source: "messages", app: "whatsapp", from: "Example" }),
      { codeId: expect.any(String), source: "messages", at: expect.any(String), ambiguous: true },
    ]);
    expect(shown?.codes?.[0]).not.toHaveProperty("ambiguous");
    // Offered only: nothing went in without the person's Insert.
    expect(typed).toEqual([]);
  }),
);

it.effect("a click on a code whose own source was turned off since puts nothing in", () =>
  Effect.gen(function* () {
    const mail: CodeCandidate = {
      ...candidate("111111"),
      key: "mailbox:con_outlook:1",
      source: "mail",
      sourceId: "mailbox:con_outlook",
    };
    const chat: CodeCandidate = {
      ...candidate("222222"),
      key: "whatsapp:1",
      source: "whatsapp",
      sourceId: "whatsapp",
    };
    let mailboxOn = true;
    let looks = 0;
    let clickStale: (() => void) | undefined;
    const asked: string[] = [];
    const { typed } = yield* run(
      {
        codes: {
          // WhatsApp stays on: codes as a whole are still on.
          enabled: Effect.succeed(true),
          look: () =>
            Effect.sync(() => {
              // The person turns the mailbox off, then clicks its code on a card not yet redrawn.
              if (looks++ === 1) {
                mailboxOn = false;
                clickStale?.();
              }
              return { automatic: undefined, offered: mailboxOn ? [mail, chat] : [chat] };
            }),
          used: () => Effect.void,
          sourceOn: (found) =>
            Effect.sync(() => {
              asked.push(found.key);
              return found.sourceId !== "mailbox:con_outlook" || mailboxOn;
            }),
        },
      },
      "111111",
      undefined,
      scope,
      (kit) => {
        clickStale = () => {
          const [handoff] = kit.handoffs.values();
          const offer = handoff?.codes?.find(({ source }) => source === "mail");
          if (offer) kit.chosen.set(handoff!.handoffId, offer.codeId);
        };
      },
    );
    expect(asked).toContain("mailbox:con_outlook:1");
    expect(typed).toEqual([]);
  }),
);

it.effect("a WhatsApp code the person picks goes in while WhatsApp can't be read", () =>
  Effect.gen(function* () {
    const chat: CodeCandidate = {
      ...candidate("333333"),
      key: "whatsapp:1",
      source: "whatsapp",
      sourceId: "whatsapp",
    };
    let looks = 0;
    let handoffs: Map<string, AccountHandoff> | undefined;
    let pick: ((codeId: string) => void) | undefined;
    const { result, typed } = yield* run(
      {
        codes: {
          // Nothing reads as ready (WhatsApp syncing); WhatsApp's own switch is still on.
          enabled: Effect.succeed(false),
          look: () =>
            Effect.sync(() => {
              const card = handoffs && [...handoffs.values()][0];
              if (looks++ === 1 && card?.codes) pick?.(card.codes[0]!.codeId);
              return { automatic: undefined, offered: [chat] };
            }),
          used: () => Effect.void,
          sourceOn: (found) => Effect.succeed(found.sourceId === "whatsapp"),
        },
      },
      "333333",
      undefined,
      scope,
      (kit) => {
        handoffs = kit.handoffs;
        pick = (codeId) => void kit.chosen.set([...kit.handoffs.keys()][0]!, codeId);
      },
    );
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["333333"]);
  }),
);

it.effect("a backup code goes in only on the person's tap, the next one, taken off the list", () =>
  Effect.gen(function* () {
    let looks = 0;
    let taken = 0;
    let tap: (() => void) | undefined;
    let takenBeforeTap = -1;
    let shown: AccountHandoff | undefined;
    const { result, typed } = yield* run(
      {
        codes: {
          ...nothingFound,
          look: () =>
            Effect.sync(() => {
              if (looks++ === 2) tap?.();
              return { automatic: undefined, offered: [] };
            }),
        },
        backupCode: Effect.sync(() => (taken++ === 0 ? Redacted.make("BK12-3456") : undefined)),
      },
      "BK12-3456",
      undefined,
      scope,
      (kit) => {
        tap = () => {
          shown = [...kit.handoffs.values()][0];
          takenBeforeTap = taken;
          kit.chosen.set([...kit.handoffs.keys()][0]!, BACKUP_CODE_ID);
        };
      },
      undefined,
      undefined,
      undefined,
      {
        ...account,
        secrets: { ...account.secrets, recovery: { source: { type: "scient" }, left: 3 } },
      },
    );
    expect(shown?.backupCodes).toBe(true);
    // Two looks went by with the code step showing: none was taken without the tap.
    expect(takenBeforeTap).toBe(0);
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["BK12-3456"]);
    expect(taken).toBe(1);
  }),
);

it.effect("a code the phone read from a text goes in with the codes switch off", () =>
  Effect.gen(function* () {
    let looks = 0;
    let text: (() => void) | undefined;
    const { result, typed } = yield* run(
      {
        codes: {
          ...nothingFound,
          enabled: Effect.succeed(false),
          look: () =>
            Effect.sync(() => {
              if (looks++ === 1) text?.();
              return { automatic: undefined, offered: [] };
            }),
        },
      },
      "482913",
      undefined,
      scope,
      (kit) => {
        text = () => kit.chosen.set([...kit.handoffs.keys()][0]!, Redacted.make("482913"));
      },
    );
    expect(result.outcome).toBe("signed-in");
    expect(typed).toEqual(["482913"]);
  }),
);

it.effect("Insert wakes the current page check without waiting for the polling interval", () =>
  Effect.gen(function* () {
    let kit!: ReturnType<typeof fakeAccounts>;
    const found = finding(unsure("111111"));
    const fiber = yield* run(
      { codes: found.codes },
      "111111",
      undefined,
      scope,
      (made) => (kit = made),
      undefined,
      { loads: "2 seconds" },
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("2 seconds");
    const [card] = kit.handoffs.values();
    expect(card?.codes).toHaveLength(1);
    yield* kit.service.insertHandoffCode(card!.handoffId, card!.codes![0]!.codeId);
    yield* TestClock.adjust("50 millis");
    expect(found.sent).toEqual(["messages:111111"]);
    yield* TestClock.adjust("10 seconds");
    expect((yield* Fiber.join(fiber)).typed).toEqual(["111111"]);
  }),
);

const ownTab = {
  codeOnly: true,
  userRun: true,
  personTab: true,
  person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
} as const;

it.effect("a redrawn box after an automatic code in a person's tab needs a click", () =>
  Effect.gen(function* () {
    const found = finding(sure("111111"), sure("222222"));
    let offered = false;
    const result = yield* run(
      {
        ...ownTab,
        codes: found.codes,
        observeCode: (event) => {
          if (event.stage === "offered" && found.sent.length === 1) offered = true;
        },
      },
      "222222",
      undefined,
      scope,
      undefined,
      (typed) => (typed.includes("111111") ? { otp: "#redrawn" } : {}),
    );
    expect(result.typed.filter(Boolean)).toEqual(["111111"]);
    expect(offered).toBe(true);
  }),
);

it.effect("manual completion after a refused message does not credit the message", () =>
  Effect.gen(function* () {
    let kit!: ReturnType<typeof fakeAccounts>;
    let cleared = false;
    const ran = yield* run(
      {
        ...ownTab,
        codes: {
          ...nothingFound,
          look: () => Effect.succeed(unsure("111111")),
          used: (candidate, sent) =>
            Effect.sync(() => {
              if (!candidate && !sent) cleared = true;
            }),
        },
        observeCode: (event) => {
          if (event.stage !== "offered") return;
          const [card] = kit.handoffs.values();
          kit.chosen.set(card!.handoffId, card!.codes![0]!.codeId);
        },
      },
      "never",
      undefined,
      scope,
      (made) => (kit = made),
      (typed) => (typed.includes("") ? { otp: null, signedIn: false } : {}),
    );
    expect(ran.result).not.toHaveProperty("sourcedCodeTaken");
    expect(cleared).toBe(true);
    expect(ran.typedInputs[1]).toMatchObject({ text: "", expected: "111111" });
  }),
);

it.effect("a saved-key tap wakes a card even without a message offer", () =>
  Effect.gen(function* () {
    let kit!: ReturnType<typeof fakeAccounts>;
    let read = false;
    const fiber = yield* run(
      {
        ...ownTab,
        codes: nothingFound,
        offerKey: Effect.sync(() => {
          read = true;
          return undefined;
        }),
      },
      "never",
      undefined,
      scope,
      (made) => (kit = made),
      () => ({ otpOnly: true }),
      { loads: "2 seconds" },
    ).pipe(Effect.forkChild);
    yield* TestClock.adjust("100 millis");
    const [card] = kit.handoffs.values();
    expect(card?.savedKey).toBe(true);
    yield* kit.service.insertHandoffCode(card!.handoffId, SAVED_KEY_CODE_ID);
    yield* TestClock.adjust("50 millis");
    expect(read).toBe(true);
    yield* Fiber.interrupt(fiber);
  }),
);

it.effect(
  "a key chosen after a refused message gets its steady reads without replaying the rejection",
  () =>
    Effect.gen(function* () {
      let kit!: ReturnType<typeof fakeAccounts>;
      let refused = false;
      let readingKey = false;
      const waits: Array<number | undefined> = [];
      const ran = yield* run(
        {
          ...ownTab,
          codes: {
            ...nothingFound,
            look: () =>
              Effect.sync(() => {
                if (!refused) return unsure("111111");
                const [card] = kit.handoffs.values();
                if (card?.savedKey) kit.chosen.set(card.handoffId, SAVED_KEY_CODE_ID);
                return unsure();
              }),
            used: (candidate, sent) =>
              Effect.sync(() => {
                if (!candidate && !sent) refused = true;
              }),
          },
          offerKey: Effect.sync(() => {
            readingKey = true;
            return Redacted.make("JBSWY3DPEHPK3PXP");
          }),
          observeCode: (event) => {
            if (event.stage === "typed" && event.via === "authenticator") readingKey = false;
            if (event.stage !== "offered") return;
            const [card] = kit.handoffs.values();
            kit.chosen.set(card!.handoffId, card!.codes![0]!.codeId);
          },
        },
        "never",
        undefined,
        scope,
        (made) => (kit = made),
        (_typed, _detecting, submits) =>
          submits > 1 ? { otp: null, signedIn: false } : { otpOnly: true, otpContext: true },
        {
          onWait: (ms) => {
            if (readingKey) waits.push(ms);
          },
        },
      );
      expect(waits).toEqual([500, 500]);
      expect(ran.typed.filter(Boolean)).toHaveLength(2);
      expect(ran.result).not.toHaveProperty("sourcedCodeTaken");
    }),
);

it.effect("a refused Insert in the person's tab offers the next code for a fresh click", () =>
  Effect.gen(function* () {
    let kit!: ReturnType<typeof fakeAccounts>;
    const found = finding(unsure("111111"), sure("222222"));
    const ids = new Set<string>();
    const { result, typed } = yield* run(
      {
        codeOnly: true,
        personTab: true,
        userRun: true,
        person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
        codes: {
          ...found.codes,
          look: () => Effect.sync(() => (found.sent.length ? sure("222222") : unsure("111111"))),
        },
        observeCode: (event) => {
          if (event.stage !== "offered") return;
          const [card] = kit.handoffs.values();
          if (!card?.codes?.length) return;
          ids.add(card.handoffId);
          kit.chosen.set(card.handoffId, card.codes[0]!.codeId);
        },
      },
      "222222",
      undefined,
      scope,
      (made) => (kit = made),
    );
    expect(ids.size).toBe(2);
    expect(typed.filter(Boolean)).toEqual(["111111", "222222"]);
    expect(result.outcome).toBe("signed-in");
  }),
);

it.effect("a click on an offer that a newer look no longer lists still wins", () =>
  Effect.gen(function* () {
    let looks = 0;
    let choose: (() => void) | undefined;
    const { result, typed } = yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          look: () =>
            Effect.sync(() => {
              // The person clicks the first offer while the next look finds a certain code.
              if (looks++ === 0) return unsure("111111");
              choose?.();
              return sure("222222");
            }),
          used: () => Effect.void,
        },
      },
      "111111",
      undefined,
      scope,
      (kit) => {
        choose = () => {
          const [handoff] = kit.handoffs.values();
          if (handoff?.codes?.[0]) kit.chosen.set(handoff.handoffId, handoff.codes[0].codeId);
        };
      },
    );
    expect(typed).toEqual(["111111"]);
    expect(result.outcome).toBe("signed-in");
  }),
);

// regression: an edited message kept its offer's id, so a click on the code shown typed another.
it.effect("clicking the old offer after a message edit types neither code", () =>
  Effect.gen(function* () {
    let looks = 0;
    let card: (() => AccountHandoff | undefined) | undefined;
    let choose: ((codeId: string) => void) | undefined;
    const ids: Array<string | undefined> = [];
    const first = unsure("111111");
    const { result, typed } = yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          look: () =>
            Effect.sync(() => {
              looks++;
              if (looks > 1) ids.push(card?.()?.codes?.[0]?.codeId);
              if (looks === 3) choose?.(ids[0]!);
              return looks === 1
                ? first
                : { ...first, offered: first.offered.map((one) => ({ ...one, code: "222222" })) };
            }),
          used: () => Effect.void,
        },
      },
      "111111",
      undefined,
      scope,
      (kit) => {
        card = () => [...kit.handoffs.values()][0];
        choose = (codeId) => void kit.chosen.set(card!()!.handoffId, codeId);
      },
    );
    // The edited code is an offer of its own, so the card is published again for it.
    expect(ids[0]).toBeDefined();
    expect(ids[1]).toBeDefined();
    expect(ids[1]).not.toBe(ids[0]);
    expect(typed).toEqual([]);
    expect(result.outcome).not.toBe("signed-in");
  }),
);

it.effect("a code the site refuses is reported, not retried", () =>
  Effect.gen(function* () {
    const { result, typed } = yield* run(
      { askCode: () => Effect.succeed("000000"), codes: nothingFound },
      "654321",
    );
    // A code someone typed says nothing about a saved 2FA key: no lasting hold.
    expect(result.outcome).toBe("failed");
    expect(typed.filter((text) => text === "000000")).toHaveLength(1);
  }),
);

it.effect("a closed tab has no code left to clear, so nothing waits for the person", () =>
  Effect.gen(function* () {
    const trouble = {
      landsThenFails: true,
      clearFails: Number.POSITIVE_INFINITY,
      closeFails: true,
      tabGone: true,
    };
    const ended = (kits: ReturnType<typeof fakeAccounts>[]) =>
      run(
        { askCode: () => Effect.succeed("654321"), codes: nothingFound },
        "never",
        undefined,
        scope,
        (kit) => void kits.push(kit),
        undefined,
        trouble,
      );
    const kits: ReturnType<typeof fakeAccounts>[] = [];
    const gone = yield* ended(kits);
    expect(gone.typed).toEqual(["654321"]);
    // regression: a hand-off for the closed tab stayed for good, and Sign in went back to it.
    expect(gone.handoffs.size).toBe(0);
    expect(gone.result).not.toHaveProperty("message", expect.stringContaining("still in its tab"));
    expect(yield* kits[0]!.service.attempts).toEqual([]);
    // Closed only later, it is let go at the next try; until then it is kept.
    trouble.tabGone = false;
    const later = yield* ended(kits);
    expect(later.handoffs.size).toBe(1);
    yield* TestClock.adjust("10 seconds");
    expect(later.handoffs.size).toBe(1);
    trouble.tabGone = true;
    yield* TestClock.adjust("3 seconds");
    expect(later.handoffs.size).toBe(0);
    expect(yield* kits[1]!.service.attempts).toEqual([]);
  }),
);

it.effect("a code asked for on one site never goes to another the tab moved to", () =>
  Effect.gen(function* () {
    let moved = false;
    const { result, typed } = yield* run(
      {
        askCode: () =>
          Effect.sync(() => {
            moved = true;
            return "654321";
          }),
        codes: nothingFound,
      },
      "never",
      () => (moved ? "https://elsewhere.example.com" : "https://example.com"),
    );
    expect(typed).toEqual([]);
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("a code an agent's sign-in waits for is not typed once the account changed", () =>
  Effect.gen(function* () {
    const { result, typed } = yield* run(
      {
        askCode: () => Effect.succeed("654321"),
        // Turned Off while the person found the code.
        beforeType: () =>
          Effect.fail(new AccountsError({ reason: "denied", message: "Turned Off." })),
      },
      "654321",
    );
    expect(typed).toEqual([]);
    expect(result).toMatchObject({ outcome: "failed", message: "Turned Off." });
  }),
);

it.effect("a code typed for an agent's sign-in is cleared unsent once the account changed", () =>
  Effect.gen(function* () {
    let checks = 0;
    const { result, typed, pressed } = yield* run(
      {
        askCode: () => Effect.succeed("654321"),
        // Allowed when the code goes in, turned Off before the submit.
        beforeType: () =>
          checks++ === 0
            ? Effect.void
            : Effect.fail(new AccountsError({ reason: "denied", message: "Turned Off." })),
      },
      "never",
    );
    expect(pressed).toEqual([]);
    // Cleared at once, before the sign-in gives up.
    expect(typed.slice(0, 2)).toEqual(["654321", ""]);
    expect(result).toMatchObject({ outcome: "failed", message: "Turned Off." });
  }),
);

it.effect("a limit that appears once the code is typed stops it before the submit", () =>
  Effect.gen(function* () {
    const found = finding(sure("111222"));
    const { result, pressed, typed } = yield* run(
      { codes: found.codes },
      "never",
      undefined,
      { ...scope, unattended: true },
      undefined,
      (entered) => (entered.length ? { limited: true } : {}),
    );
    expect(pressed).toEqual([]);
    expect(result.outcome).toBe("limited");
    // And the code it typed is gone from the field again.
    expect(typed).toEqual(["111222", ""]);
  }),
);

it.effect("a found code goes only into the code field it was found for", () =>
  Effect.gen(function* () {
    let looks = 0;
    const { typed } = yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          // Found certain once, for the challenge on screen then; nothing after.
          look: () => Effect.sync(() => (looks++ === 0 ? sure("111222") : unsure())),
          used: () => Effect.void,
        },
      },
      "111222",
      undefined,
      { ...scope, unattended: true },
      undefined,
      // The page swapped its challenge for another after the code was found.
      () => (looks > 0 ? { otp: "#other-otp" } : {}),
    );
    expect(typed).toEqual([]);
  }),
);

it.effect("a code is never thought requested by a click that sent nothing", () =>
  Effect.gen(function* () {
    const asked: Array<number | undefined> = [];
    yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          look: (look) =>
            Effect.sync(() => {
              asked.push(look.requestedAt);
              return unsure();
            }),
          used: () => Effect.void,
        },
      },
      "never",
      undefined,
      { ...scope, unattended: true },
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((requestedAt) => requestedAt === undefined)).toBe(true);
  }),
);

it.effect("a code found just before the person turned codes off doesn't go in", () =>
  Effect.gen(function* () {
    let on = true;
    const { typed } = yield* run(
      {
        codes: {
          enabled: Effect.sync(() => on),
          look: () =>
            Effect.sync(() => {
              on = false;
              return sure("111222");
            }),
          used: () => Effect.void,
        },
      },
      "111222",
      undefined,
      { ...scope, unattended: true },
    );
    expect(typed).toEqual([]);
  }),
);

it.effect("an Insert waiting while the person turns codes off doesn't go in", () =>
  Effect.gen(function* () {
    let on = true;
    let looksSinceClick = -1;
    let choose: ((codeId: string) => void) | undefined;
    let handoffs: Map<string, AccountHandoff> | undefined;
    const { typed } = yield* run(
      {
        codes: {
          enabled: Effect.sync(() => on),
          look: () =>
            Effect.sync(() => {
              const card = handoffs && [...handoffs.values()][0];
              if (looksSinceClick < 0 && card?.codes) {
                choose?.(card.codes[0]!.codeId);
                looksSinceClick = 0;
              }
              return unsure("111111", "222222");
            }),
          used: () => Effect.void,
        },
      },
      "111111",
      undefined,
      scope,
      (kit) => {
        handoffs = kit.handoffs;
        choose = (codeId) => void kit.chosen.set([...kit.handoffs.keys()][0]!, codeId);
      },
      // Off lands during the look at the page right before the chosen code would go in.
      () => {
        if (looksSinceClick >= 0 && ++looksSinceClick === 2) on = false;
        return {};
      },
    );
    expect(typed).toEqual([]);
  }),
);

it.effect(
  "a typed code that won't clear keeps its tab private and the person's until it's gone",
  () =>
    Effect.gen(function* () {
      // The person holds the tab: neither clearing nor closing works.
      const trouble = { clearFails: Number.POSITIVE_INFINITY, closeFails: true };
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      const held = yield* run(
        { codes: finding(sure("999999"), unsure()).codes },
        "111222",
        undefined,
        { ...scope, unattended: true },
        (fake) => void (kit = fake),
        undefined,
        trouble,
      );
      const privateTab = () =>
        [...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
      expect(privateTab()).toBe(true);
      expect([...kit!.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
      expect("message" in held.result && held.result.message).toContain("stays with the user");
      // An agent's sign-in clears as before: no proof the page shows the code nowhere is asked.
      expect(held.typedInputs.some((input) => "absent" in input)).toBe(false);
      // Its wait runs out and the close is refused: still private, still asked.
      yield* TestClock.adjust("4 minutes");
      expect(held.closed).toContain("tab-fixture");
      expect(privateTab()).toBe(true);
      expect(kit!.handoffs.size).toBe(1);
      // The person lets go: the code clears and the tab is released.
      trouble.clearFails = 0;
      yield* TestClock.adjust("1999 millis");
      expect(privateTab()).toBe(true);
      yield* TestClock.adjust("1 millis");
      expect(privateTab()).toBe(false);
      expect(kit!.handoffs.size).toBe(0);
    }),
);

it.effect("a switch changed while the code waits to be sent clears it unsent", () =>
  Effect.gen(function* () {
    // The person turns codes off and on again during the look right before the submit: still on,
    // but not the switch the code was found under.
    let version = 0;
    const { typed, typedInputs, pressed } = yield* run(
      {
        codes: {
          enabled: Effect.succeed(true),
          version: Effect.sync(() => version),
          look: () => Effect.succeed(sure("111222")),
          used: () => Effect.void,
        },
      },
      "999999",
      undefined,
      { ...scope, unattended: true },
      undefined,
      (typedSoFar) => {
        if (typedSoFar.includes("111222") && version === 0) version = 1;
        return { document: 4, otpBox: "7:2", otpField: "7" };
      },
    );
    expect(pressed).toEqual([]);
    // Cleared at once, before the tab goes back to anyone.
    expect(typed.slice(0, 2)).toEqual(["111222", ""]);
    // regression: the clear named only the old selector, so a moved field kept the code.
    expect(typedInputs[1]).toMatchObject({ text: "", instance: "7", document: 4 });
  }),
);

it.effect("tells every code box of the run and who filled it, across origins", () =>
  Effect.gen(function* () {
    const found = finding(sure("111222"));
    const boxes: string[] = [];
    // The key answers an authenticator's box on the site; then a box on its sign-in service
    // takes a code read from Messages, and the sign-in finishes.
    const { result, typed } = yield* run(
      {
        codes: found.codes,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
      },
      "111222",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      (_entered, _detecting, submits) =>
        submits === 0 ? { otpApp: true } : { origin: "https://login.example.com", otp: "#code" },
      {},
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    expect(result.outcome).toBe("signed-in");
    expect(typed.at(-1)).toBe("111222");
    // regression: only the first, one-shot step was told, so the outside code left the row `totp`.
    expect(boxes).toContain("https://example.com||selector #otp:key");
    expect(boxes).toContain("https://login.example.com||selector #code:other");
  }),
);

it.effect("tells a later challenge at the same field apart, and a key only once it went in", () =>
  Effect.gen(function* () {
    const boxes: string[] = [];
    let after = 0;
    // The key answers an authenticator's box; the next page load asks again at the same selector,
    // with no word of an authenticator, and the person types a code there in the browser.
    const { result, typed } = yield* run(
      {
        codes: nothingFound,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
      },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      (entered, detecting) => {
        // The page as typed, until the submit; then the next load, then signed in.
        const read = entered.length === 0 ? -1 : detecting ? after++ : after - 1;
        return read < 1
          ? { otpApp: true, document: 1, otpBox: "aa" }
          : read < 2
            ? { document: 2, otpBox: "bb" }
            : { document: 3, otp: null, signedIn: true };
      },
      {},
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    expect(typed).toHaveLength(1);
    // Every box as it was seen, before anything was decided, then the key once it was in.
    const fits = boxes.indexOf("https://example.com|1|aa:fits");
    expect(fits).toBeGreaterThanOrEqual(0);
    expect(boxes.indexOf("https://example.com|1|aa:key")).toBeGreaterThan(fits);
    // regression: keyed by origin and selector, the later box was the first one, already the key's.
    expect(boxes).toContain("https://example.com|2|bb:seen");
    expect(result.outcome).toBe("signed-in");
  }),
);

it.effect("tells no key for a box whose typing failed", () =>
  Effect.gen(function* () {
    const boxes: string[] = [];
    const attempt = yield* run(
      {
        codes: nothingFound,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
      },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      () => ({ otpApp: true, document: 1, otpBox: "aa" }),
      // Every clear and every typing into the page fails.
      { typeFails: true },
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    ).pipe(Effect.exit);
    expect(attempt._tag).toBeDefined();
    expect(boxes).toContain("https://example.com|1|aa:fits");
    // regression: the key was told before the typing, so a failed one counted as the key's.
    expect(boxes.filter((box) => box.endsWith(":key"))).toEqual([]);
  }),
);

/** The person clicks Use saved once, on the first card that offers it, with that card's revision. */
const clickUseSaved = (fake: ReturnType<typeof fakeAccounts>, clicked?: () => void) => {
  let done = false;
  Object.assign(fake.service, {
    savedRequested: () =>
      Effect.sync(() => {
        const revision = [...fake.handoffs.values()].find(
          (handoff) => handoff.useSavedRevision !== undefined,
        )?.useSavedRevision;
        if (done || revision === undefined) return undefined;
        done = true;
        clicked?.();
        return revision;
      }),
  });
};

it.effect("lets a Use saved pressed at the password put no key into a later code box", () =>
  Effect.gen(function* () {
    const boxes: string[] = [];
    let savedAsked = false;
    const signingIn = yield* run(
      {
        codes: nothingFound,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
        saved: Effect.succeed({
          password: Redacted.make("synthetic-password"),
          totp: Redacted.make("JBSWY3DPEHPK3PXP"),
        }),
      },
      "never-typed",
      () => "https://example.com",
      scope,
      // The person presses Use saved on the password's hand-off.
      (fake) => clickUseSaved(fake, () => (savedAsked = true)),
      // The password page; once it is in, a code box that speaks of a phone.
      (entered) =>
        entered.includes("synthetic-password")
          ? { document: 2, otpBox: "7:1", otpDelivery: true }
          : { username: null, password: "#password", otp: null, document: 1 },
      {},
    ).pipe(Effect.forkChild);
    for (let minute = 0; minute < 10; minute++) yield* TestClock.adjust("1 minute");
    const { result, typed } = yield* Fiber.join(signingIn);
    expect(savedAsked).toBe(true);
    expect(typed).toContain("synthetic-password");
    // regression: the choice at the password counted for the code box too, and the key went in.
    expect(typed.filter((text) => /^\d{6}$/.test(text))).toEqual([]);
    expect(boxes).toContain("https://example.com|2|7:1:seen");
    expect(boxes.some((box) => box.endsWith(":chosen") || box.endsWith(":key"))).toBe(false);
    expect(result.outcome).not.toBe("signed-in");
  }),
);

it.effect("lets a Use saved pressed at a code box put the key into that box alone", () =>
  Effect.gen(function* () {
    const boxes: string[] = [];
    const signingIn = yield* run(
      {
        codes: nothingFound,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
        saved: Effect.succeed({
          password: Redacted.make("synthetic-password"),
          totp: Redacted.make("JBSWY3DPEHPK3PXP"),
        }),
      },
      "never-typed",
      () => "https://example.com",
      scope,
      (fake) => clickUseSaved(fake),
      // A code box that names no app, where the person presses Use saved; then another one.
      (entered) =>
        entered.some((text) => /^\d{6}$/.test(text))
          ? { document: 3, otpBox: "9:1", otpField: "9" }
          : { document: 2, otpBox: "5:1", otpField: "5" },
      {},
    ).pipe(Effect.forkChild);
    for (let minute = 0; minute < 10; minute++) yield* TestClock.adjust("1 minute");
    const { typed, typedInputs } = yield* Fiber.join(signingIn);
    expect(typed.filter((text) => /^\d{6}$/.test(text))).toHaveLength(1);
    // The code goes into that very element, in that page load, or nowhere.
    expect(typedInputs.find((input) => /^\d{6}$/.test(String(input["text"])))).toMatchObject({
      instance: "5",
      document: 2,
      mode: "explicit",
    });
    expect(boxes).toContain("https://example.com|2|5:1:chosen");
    // The next box needs its own choice, or the automatic rule.
    expect(boxes).toContain("https://example.com|3|9:1:seen");
    expect(boxes.filter((box) => box.includes("|9:1:") && /:(key|chosen)$/.test(box))).toEqual([]);
  }),
);

it.effect("lets no Use saved put the key into a box for a delivered code", () =>
  Effect.gen(function* () {
    const boxes: string[] = [];
    const signingIn = yield* run(
      {
        codes: nothingFound,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
        saved: Effect.succeed({
          password: Redacted.make("synthetic-password"),
          totp: Redacted.make("JBSWY3DPEHPK3PXP"),
        }),
      },
      "never-typed",
      () => "https://example.com",
      scope,
      (fake) => clickUseSaved(fake),
      // The person presses Use saved at a box whose page speaks of the code it mailed.
      () => ({ document: 2, otpBox: "5:1", otpDelivery: true }),
      {},
    ).pipe(Effect.forkChild);
    for (let minute = 0; minute < 10; minute++) yield* TestClock.adjust("1 minute");
    const { typed } = yield* Fiber.join(signingIn);
    // regression: the person's choice overrode the veto, and the key went into a mailed code's box.
    expect(typed.filter((text) => /^\d{6}$/.test(text))).toEqual([]);
    expect(boxes.some((box) => /:(key|chosen)$/.test(box))).toBe(false);
  }),
);

it.effect("lets a Use saved click count for nothing once its box was replaced", () =>
  Effect.gen(function* () {
    const boxes: string[] = [];
    let clicked = false;
    const signingIn = yield* run(
      {
        codes: nothingFound,
        onCodeBox: (box, by) => void boxes.push(`${box}:${by}`),
        saved: Effect.succeed({
          password: Redacted.make("synthetic-password"),
          totp: Redacted.make("JBSWY3DPEHPK3PXP"),
        }),
      },
      "never-typed",
      () => "https://example.com",
      scope,
      (fake) => clickUseSaved(fake, () => (clicked = true)),
      // The person clicks Use saved at box 5; the site replaces it with an identical box 6.
      () =>
        clicked
          ? { document: 2, otpBox: "6:1", otpField: "6" }
          : { document: 2, otpBox: "5:1", otpField: "5" },
      {},
    ).pipe(Effect.forkChild);
    for (let minute = 0; minute < 10; minute++) yield* TestClock.adjust("1 minute");
    const { typed } = yield* Fiber.join(signingIn);
    expect(clicked).toBe(true);
    // regression: the click, kept by hand-off, went to whichever box the sign-in looked at next.
    expect(typed.filter((text) => /^\d{6}$/.test(text))).toEqual([]);
    expect(boxes).toContain("https://example.com|2|6:1:seen");
    expect(boxes.some((box) => /:(key|chosen)$/.test(box))).toBe(false);
  }),
);

it.effect(
  "clears the key and hands off when the prompt is redrawn after the fill, before the send",
  () =>
    Effect.gen(function* () {
      const { result, typed, typedInputs, pressed } = yield* run(
        { codes: nothingFound },
        "never-typed",
        () => "https://example.com",
        { ...scope, unattended: true },
        undefined,
        // An authenticator's box; once the key is in, the page redraws it for a texted code.
        (entered) =>
          entered.some((text) => /^\d{6}$/.test(text))
            ? { otpBox: "5:1", otpField: "5", otpContainer: "1", document: 2, otpDelivery: true }
            : { otpBox: "5:1", otpField: "5", otpContainer: "1", document: 2, otpApp: true },
        {},
        { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
      );
      // regression: only limits and checks were read before the send, so the key went out.
      expect(pressed).toEqual([]);
      expect(typed.filter((text) => /^\d{6}$/.test(text))).toHaveLength(1);
      expect(typedInputs.at(-1)).toMatchObject({ text: "", instance: "5", document: 2 });
      expect(result).toMatchObject({
        outcome: "needs-user",
        message: expect.stringContaining("changed"),
      });
    }),
);

it.effect("types no key into a prompt that never reads the same twice", () =>
  Effect.gen(function* () {
    let reads = 0;
    const { result, typed } = yield* run(
      { codes: nothingFound },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      // The box is replaced on every read.
      (_entered, detecting) => {
        if (detecting) reads++;
        return { otpBox: `${reads}:1`, otpField: String(reads), document: 2, otpApp: true };
      },
      {},
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    // regression: the key went in after a single read of a prompt still being drawn.
    expect(typed).toEqual([]);
    expect(result).toMatchObject({
      outcome: "needs-user",
      message: expect.stringContaining("changed"),
    });
  }),
);

it.effect("types nothing when the admitted prompt is replaced by another site's document", () =>
  Effect.gen(function* () {
    let reads = 0;
    const { result, typed } = yield* run(
      { codes: nothingFound },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      // An authenticator's box on the site; then a redirect settles on another HTTPS origin with
      // a box just like it, read the same every time.
      (_entered, detecting) => {
        if (detecting) reads++;
        return reads <= 1
          ? { otpBox: "5:1", otpField: "5", otpContainer: "1", document: 1, otpApp: true }
          : {
              origin: "https://login.example.net",
              otpBox: "5:1",
              otpField: "5",
              otpContainer: "1",
              document: 2,
              otpApp: true,
            };
      },
      {},
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    // regression: two matching reads of the new document gave the old action the new origin.
    expect(typed).toEqual([]);
    expect(result.outcome).not.toBe("signed-in");
  }),
);

it.effect.each([
  { change: "a replacement button under the same selector", after: { submitInstance: "9" } },
  { change: "a limit newly showing", after: { limited: true } },
])("clears the key and hands off when the send finds $change", ({ after }) =>
  Effect.gen(function* () {
    const box = {
      otpBox: "5:1",
      otpField: "5",
      otpContainer: "1",
      document: 2,
      otpApp: true,
      submitInstance: "8",
    };
    const { result, typedInputs, pressed } = yield* run(
      { codes: nothingFound },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      // Only the read at the send, after the earlier look before it, finds the change.
      (entered, detecting) =>
        detecting && entered.some((text) => /^\d{6}$/.test(text)) ? { ...box, ...after } : box,
      {},
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    // regression: the send checked the button by selector only, and no limit or check.
    expect(pressed).toEqual([]);
    expect(typedInputs.at(-1)).toMatchObject({ text: "", instance: "5", document: 2 });
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("sends a second password in a resumed attempt only through its gate", () =>
  Effect.gen(function* () {
    let reads = 0;
    const gate: string[] = [];
    const { result, typed } = yield* run(
      {
        codes: nothingFound,
        resume: {
          submissions: [
            { origin: "https://example.com", fields: ["password"], otpPeriod: undefined },
          ],
        },
        fallback: (kind) => Effect.sync(() => void gate.push(kind)).pipe(Effect.as(false)),
      },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      // The code box the attempt resumed at; on the second look the page asks for the password too.
      (_entered, detecting) => {
        if (detecting) reads++;
        const box = { otpBox: "5:1", otpField: "5", otpContainer: "1", document: 2, otpApp: true };
        return reads <= 1 ? box : { ...box, password: "#password" };
      },
      {},
      { password: Redacted.make("synthetic-password"), totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    // regression: the action decided again gained the password, typed without asking the gate.
    expect(typed).not.toContain("synthetic-password");
    expect(gate).toEqual(["password"]);
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("leaves the tab as it is when the site may still have the key, and sends no other", () =>
  Effect.gen(function* () {
    const box = { otpBox: "5:1", otpField: "5", otpContainer: "1", document: 2, otpApp: true };
    for (const sendPending of ["in flight", "silent"] as const) {
      const { result, typedInputs, sendDeadlines, pressed, closed } = yield* run(
        { codes: nothingFound },
        "never-typed",
        () => "https://example.com",
        { ...scope, unattended: true },
        undefined,
        () => box,
        { sendPending },
        { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
      );
      // regression: a site still answering, or one whose request nothing saw, was taken to want
      // a real press, and the key was cleared from under it and the attempt dropped.
      expect(typedInputs.filter(({ text }) => text === "")).toEqual([]);
      expect(pressed).toHaveLength(1);
      expect(closed).toEqual([]);
      expect(sendDeadlines).toEqual([50_000]);
      expect(result).toMatchObject({
        outcome: "needs-user",
        message: "Finish signing in on the site's page.",
        pending: { code: false, submissions: [{ fields: ["otp"], unanswered: true }] },
      });
    }
  }),
);

it.effect("sends no code in a resumed attempt after one the site never answered", () =>
  Effect.gen(function* () {
    const { result, typed, pressed } = yield* run(
      {
        codes: nothingFound,
        resume: {
          submissions: [
            {
              origin: "https://example.com",
              fields: ["otp"],
              otpPeriod: undefined,
              saved: true,
              unanswered: true,
            },
          ],
        },
        fallback: () => Effect.succeed(true),
      },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      () => ({ otpBox: "5:1", otpField: "5", otpContainer: "1", document: 2, otpApp: true }),
      {},
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    expect(typed).toEqual([]);
    expect(pressed).toEqual([]);
    // Still the site's: the attempt stays kept, its tab with it.
    expect(result).toMatchObject({ outcome: "needs-user", pending: { code: false } });
  }),
);

it.effect(
  "types the saved key into a plain code box unless the run spoke of a delivered code",
  () =>
    Effect.gen(function* () {
      const plain = { otpBox: "5:1", otpField: "5", otpContainer: "1", document: 2, otpOnly: true };
      // A password page first, then the page's one plain code box.
      const attempt = (
        passwordPage: { readonly codeCue?: true },
        options: Parameters<typeof signIn>[4] = {},
        row = account,
      ) =>
        run(
          { codes: nothingFound, ...options },
          "never-typed",
          () => "https://example.com",
          { ...scope, unattended: true },
          undefined,
          (_typed, _detecting, submits) =>
            submits === 0 ? { password: "#password", otp: null, ...passwordPage } : plain,
          {},
          {
            password: Redacted.make("synthetic-password"),
            totp: Redacted.make("JBSWY3DPEHPK3PXP"),
          },
          row,
        ).pipe(
          Effect.map(({ typedInputs }) =>
            typedInputs.filter(({ text }) => /^\d{6}$/.test(String(text))),
          ),
        );
      // Nothing in the run spoke of a delivered code: the key goes in, checked again as plain.
      expect(yield* attempt({})).toMatchObject([
        { mode: "generic", instance: "5", passwordSent: true },
      ]);
      // regression (AMENDMENTS 63a): a text chosen on an earlier page left the plain box to the key.
      expect(yield* attempt({ codeCue: true })).toEqual([]);
      // "Sign in only when I ask": the saved key is no evidence there.
      expect(
        yield* attempt(
          {},
          {},
          {
            ...account,
            details: {
              kind: "website",
              sites: ["example.com"],
              username: "fixture-user",
              oneSession: true,
            },
          },
        ),
      ).toEqual([]);
      // A resumed run can't see its earlier pages.
      expect(yield* attempt({}, { resume: { submissions: [] } })).toEqual([]);
      // First in the run, the box needs words of a code to be a code challenge (round 23).
      const first = (box: {
        readonly otpContext?: true;
        readonly otpNoForm?: true;
        readonly otpNoSubmit?: true;
        readonly otpUnusable?: true;
      }) =>
        run(
          { codes: nothingFound },
          "never-typed",
          () => "https://example.com",
          { ...scope, unattended: true },
          undefined,
          () => ({ ...plain, ...box }),
          {},
          { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
        ).pipe(
          Effect.map(({ typedInputs }) =>
            typedInputs.filter(({ text }) => /^\d{6}$/.test(String(text))),
          ),
        );
      expect(yield* first({})).toEqual([]);
      expect(yield* first({ otpContext: true })).toMatchObject([{ mode: "generic" }]);
      // A field with no form of its own takes no key on any path (round 33).
      expect(yield* first({ otpContext: true, otpNoForm: true })).toEqual([]);
      // Nor one whose form has no enabled native button to press (round 35).
      expect(yield* first({ otpContext: true, otpNoSubmit: true })).toEqual([]);
      // Nor one the platform says isn't usable (round 36).
      expect(yield* first({ otpContext: true, otpUnusable: true })).toEqual([]);
    }),
);

it.effect("tells the page no earlier password when the password goes with the code", () =>
  Effect.gen(function* () {
    // One form asking for the password and the code together, the code worded as one.
    const { typedInputs, sendInputs } = yield* run(
      { codes: nothingFound },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      () => ({
        password: "#password",
        otpBox: "5:1",
        otpField: "5",
        otpContainer: "1",
        document: 2,
        otpOnly: true,
        otpContext: true,
      }),
      {},
      { password: Redacted.make("synthetic-password"), totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    // regression: the password typed into the same form counted as sent before, so the page's
    // check at the send let a box that lost its words of a code through.
    const key = typedInputs.filter(({ text }) => /^\d{6}$/.test(String(text)));
    expect(key).toMatchObject([{ mode: "generic" }]);
    expect(key[0]).not.toHaveProperty("passwordSent");
    expect(sendInputs).toHaveLength(1);
    expect(sendInputs[0]).toMatchObject({ mode: "generic" });
    expect(sendInputs[0]).not.toHaveProperty("passwordSent");
  }),
);

it.effect("clears the key and hands off when the accounts world refuses the send", () =>
  Effect.gen(function* () {
    const box = {
      otpBox: "5:1",
      otpField: "5",
      otpContainer: "1",
      document: 2,
      otpApp: true,
      submitInstance: "8",
    };
    const { result, typedInputs, pressed } = yield* run(
      { codes: nothingFound },
      "never-typed",
      () => "https://example.com",
      { ...scope, unattended: true },
      undefined,
      () => box,
      { sendRefused: true },
      { totp: Redacted.make("JBSWY3DPEHPK3PXP") },
    );
    // regression: the send resolved a selector outside the world, after the last check.
    expect(pressed).toEqual([]);
    expect(typedInputs.at(-1)).toMatchObject({ text: "", instance: "5", document: 2 });
    expect(result.outcome).toBe("needs-user");
  }),
);

it.effect("in the person's own tab only the code step is answered, and past it the run ends", () =>
  Effect.gen(function* () {
    const own = {
      codeOnly: true as const,
      userRun: true,
      personTab: true,
      person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
      resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
    };
    // A certain code goes in; the page past it, on the site and asking nothing, took it.
    const found = finding(sure("111222"));
    const past = yield* run(
      { ...own, codes: found.codes },
      "111222",
      undefined,
      scope,
      undefined,
      (typed) => (typed.includes("111222") ? { otp: null, signedIn: false } : {}),
    );
    // Past it, the code is cleared wherever it still shows, only while the box holds it.
    expect(past.typed).toEqual(["111222", ""]);
    expect(past.typedInputs[1]).toMatchObject({ text: "", expected: "111222" });
    expect(past.result).toMatchObject({
      outcome: "needs-user",
      codeTaken: true,
      sourcedCodeTaken: true,
    });
    expect(found.used).toEqual(["messages:111222"]);
    // A wrong code brings the box back: no code was taken, so its sender learns nothing.
    const refused = yield* run(
      { ...own, person: { ...own.person, waitMs: 10_000 }, codes: finding(sure("111222")).codes },
      "111222",
      undefined,
      scope,
    );
    expect(refused.typed[0]).toBe("111222");
    expect("codeTaken" in refused.result).toBe(false);
    expect("sourcedCodeTaken" in refused.result).toBe(false);
    // A password box is not a code step: nothing is typed, no card shows, the tab stays put.
    const login = yield* run(
      { ...own, codes: finding(sure("111222")).codes },
      "111222",
      undefined,
      scope,
      undefined,
      () => ({
        otp: null,
        password: "#password",
      }),
    );
    expect(login.typed).toEqual([]);
    expect(login.handoffs.size).toBe(0);
    expect("codeTaken" in login.result).toBe(false);
  }),
);

it.effect(
  "in the person's own tab a code past its step that won't clear keeps the tab private",
  () =>
    Effect.gen(function* () {
      // Past the step ("Stay signed in?"), the box disabled with the code still in it: no clear works.
      const trouble = { clearFails: Number.POSITIVE_INFINITY, closeFails: true };
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      const stuck = yield* run(
        {
          codeOnly: true,
          userRun: true,
          personTab: true,
          person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
          resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
          codes: finding(sure("111222")).codes,
        },
        "111222",
        undefined,
        scope,
        (fake) => void (kit = fake),
        (typed) => (typed.includes("111222") ? { otp: null, signedIn: false } : {}),
        trouble,
      );
      const privateTab = () =>
        [...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
      expect(stuck.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
      expect("message" in stuck.result && stuck.result.message).toContain("stays with the user");
      expect(privateTab()).toBe(true);
      expect([...kit!.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
      // Once the code clears, the tab is released.
      trouble.clearFails = 0;
      yield* TestClock.adjust("2 seconds");
      expect(privateTab()).toBe(false);
      expect(kit!.handoffs.size).toBe(0);
    }),
);

it.effect(
  "in the person's own tab a code box the page removed past the step counts as cleared",
  () =>
    Effect.gen(function* () {
      const own = {
        codeOnly: true as const,
        userRun: true,
        personTab: true,
        person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
        resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
      };
      // A single-page app redraws "Stay signed in?" with no reload; the code box left the document.
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      const redrawn = yield* run(
        { ...own, codes: finding(sure("111222")).codes },
        "111222",
        undefined,
        scope,
        (fake) => void (kit = fake),
        (typed) => (typed.includes("111222") ? { otp: null, signedIn: false } : {}),
        { removed: true, closeFails: true },
      );
      expect(redrawn.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
      expect("message" in redrawn.result && redrawn.result.message).not.toContain(
        "stays with the user",
      );
      expect(redrawn.typedInputs.at(-1)).toMatchObject({
        text: "",
        expected: "111222",
        absent: true,
        gone: true,
      });
      expect([...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture")).toBe(false);
      expect(kit!.handoffs.size).toBe(0);
      // Not past the step (the page left the site): a box gone is no proof, so the tab is held.
      const elsewhere = yield* run(
        { ...own, codes: finding(sure("111222")).codes },
        "111222",
        undefined,
        scope,
        (fake) => void (kit = fake),
        (typed) =>
          typed.includes("111222")
            ? { otp: null, signedIn: false, origin: "https://elsewhere.example.net" }
            : {},
        { removed: true, closeFails: true },
      );
      expect("codeTaken" in elsewhere.result).toBe(false);
      expect("message" in elsewhere.result && elsewhere.result.message).toContain(
        "stays with the user",
      );
      expect([...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture")).toBe(true);
    }),
);

it.effect(
  "in the person's own tab a code that signed them in is cleared before the tab goes back",
  () =>
    Effect.gen(function* () {
      const own = {
        codeOnly: true as const,
        userRun: true,
        personTab: true,
        person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
        resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
      };
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      const privateTab = () =>
        [...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
      const signedIn = (trouble: Parameters<typeof run>[6]) =>
        run(
          { ...own, codes: finding(sure("111222")).codes },
          "111222",
          undefined,
          scope,
          (fake) => void (kit = fake),
          (typed) => (typed.includes("111222") ? { otp: null, signedIn: true } : {}),
          trouble,
        );
      // regression: signed in, the tab went back with no clear, whatever the page showed.
      const clean = yield* signedIn({ removed: true, closeFails: true });
      expect(clean.result.outcome).toBe("signed-in");
      expect(clean.typedInputs.at(-1)).toMatchObject({
        text: "",
        expected: "111222",
        absent: true,
        gone: true,
      });
      expect(privateTab()).toBe(false);
      // The page still shows it: the tab stays the person's until it doesn't.
      const trouble = { clearFails: Number.POSITIVE_INFINITY, closeFails: true };
      const shown = yield* signedIn(trouble);
      expect("message" in shown.result && shown.result.message).toContain("stays with the user");
      expect(privateTab()).toBe(true);
      trouble.clearFails = 0;
      yield* TestClock.adjust("2 seconds");
      expect(privateTab()).toBe(false);
    }),
);

it.effect(
  "in the person's own tab a held code never closes the tab: it waits for them, less and less often",
  () =>
    Effect.gen(function* () {
      // Past the step, something on the page still matches the code (two table cells, say).
      const trouble: { clearFails: number; tabGone?: boolean } = {
        clearFails: Number.POSITIVE_INFINITY,
      };
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      const held = yield* run(
        {
          codeOnly: true,
          userRun: true,
          personTab: true,
          person: { waitMs: 10 * 60_000, lookGapMs: 2_000, learnOrigins: false },
          resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
          codes: finding(sure("111222")).codes,
        },
        "111222",
        undefined,
        scope,
        (fake) => void (kit = fake),
        (typed) => (typed.includes("111222") ? { otp: null, signedIn: false } : {}),
        trouble,
      );
      const privateTab = () =>
        [...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
      expect(held.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
      expect(privateTab()).toBe(true);
      // regression: past the person's 10-minute wait the tab was closed under them.
      yield* TestClock.adjust("25 minutes");
      expect(held.closed).toEqual([]);
      expect(privateTab()).toBe(true);
      // regression: it was read again every 2 s for as long as it held; now at most every 30 s.
      const tries = held.heldBy.length;
      yield* TestClock.adjust("1 minute");
      expect(held.heldBy.length - tries).toBeGreaterThan(0);
      expect(held.heldBy.length - tries).toBeLessThanOrEqual(2);
      // regression: dismissing the card closed the tab. It stays private.
      yield* kit!.service.cancelHandoff([...kit!.handoffs.keys()][0]!);
      yield* TestClock.adjust("25 minutes");
      expect(held.closed).toEqual([]);
      expect(privateTab()).toBe(true);
      // The person closes the tab: the hold ends.
      trouble.tabGone = true;
      yield* TestClock.adjust("30 seconds");
      expect(privateTab()).toBe(false);
      expect(held.closed).toEqual([]);
    }),
);

it.effect("in the person's own tab a half-typed box gets a certain code only on a click", () =>
  Effect.gen(function* () {
    const found = finding(sure("111222"));
    let looks = 0;
    let tap: (() => void) | undefined;
    let typedBeforeTap: number | undefined;
    let seen: ReadonlyArray<string> = [];
    const ran = yield* run(
      {
        codeOnly: true,
        userRun: true,
        personTab: true,
        person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
        resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
        codes: {
          ...found.codes,
          look: () =>
            Effect.suspend(() => {
              if (looks++ === 2) tap?.();
              return found.codes.look();
            }),
        },
      },
      "111222",
      undefined,
      scope,
      (kit) => {
        tap = () => {
          const [handoffId, handoff] = [...kit.handoffs.entries()][0]!;
          typedBeforeTap = seen.length;
          kit.chosen.set(handoffId, handoff.codes![0]!.codeId);
        };
      },
      // The person typed two digits of their own before the code arrived.
      (typed) => {
        seen = typed;
        return typed.includes("111222") ? { otp: null, signedIn: false } : { otpTouched: true };
      },
    );
    expect(typedBeforeTap).toBe(0);
    expect(ran.typed).toEqual(["111222", ""]);
    expect(ran.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
  }),
);

it.effect("in the person's own tab the saved key's code is offered, and typed only on a tap", () =>
  Effect.gen(function* () {
    const own = {
      codeOnly: true as const,
      userRun: true,
      personTab: true,
      person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
      resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
    };
    const offering = (page: { readonly otpSent?: "text" }) =>
      Effect.gen(function* () {
        let looks = 0;
        let read = 0;
        let tap: (() => void) | undefined;
        let shown: AccountHandoff | undefined;
        const ran = yield* run(
          {
            ...own,
            codes: {
              ...nothingFound,
              look: () =>
                Effect.sync(() => {
                  if (looks++ === 2) tap?.();
                  return { automatic: undefined, offered: [] };
                }),
            },
            offerKey: Effect.sync(() => (read++, Redacted.make("JBSWY3DPEHPK3PXP"))),
          },
          "never",
          undefined,
          scope,
          (kit) => {
            tap = () => {
              shown = [...kit.handoffs.values()][0];
              kit.chosen.set([...kit.handoffs.keys()][0]!, SAVED_KEY_CODE_ID);
            };
          },
          // The page's one plain code box; past it once a code went in, asking nothing.
          (_typed, _detecting, submits) =>
            submits > 0
              ? { otp: null, signedIn: false }
              : { otpOnly: true, otpContext: true, ...page },
        );
        return { ...ran, shown, read };
      });
    const plain = yield* offering({});
    expect(plain.shown?.savedKey).toBe(true);
    expect(plain.read).toBe(1);
    // Typed, then past the step cleared like any code Scient typed in the person's tab.
    expect(plain.typed).toHaveLength(2);
    expect(plain.typed[0]).toMatch(/^\d{6}$/);
    expect(plain.typedInputs[0]).toMatchObject({ mode: "explicit" });
    expect(plain.typedInputs[1]).toMatchObject({ text: "", expected: plain.typed[0], gone: true });
    expect(plain.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
    // The saved key's code teaches no sender.
    expect("sourcedCodeTaken" in plain.result).toBe(false);
    // A box whose code was texted: no offer, and a tap that raced it reads no key.
    const texted = yield* offering({ otpSent: "text" });
    expect(texted.shown).toBeDefined();
    expect(texted.shown?.savedKey).toBeUndefined();
    expect(texted.read).toBe(0);
    expect(texted.typed).toEqual([]);
  }),
);

it.effect("in the person's own tab the saved key's code is held private until it clears", () =>
  Effect.gen(function* () {
    const tapped = (trouble: Parameters<typeof run>[6], past = true) =>
      Effect.gen(function* () {
        let looks = 0;
        let tap: (() => void) | undefined;
        let kit: ReturnType<typeof fakeAccounts> | undefined;
        const ran = yield* run(
          {
            codeOnly: true,
            userRun: true,
            personTab: true,
            person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
            resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
            codes: {
              ...nothingFound,
              look: () =>
                Effect.sync(() => {
                  if (looks++ === 2) tap?.();
                  return { automatic: undefined, offered: [] };
                }),
            },
            offerKey: Effect.succeed(Redacted.make("JBSWY3DPEHPK3PXP")),
          },
          "never",
          undefined,
          scope,
          (fake) => {
            kit = fake;
            tap = () => fake.chosen.set([...fake.handoffs.keys()][0]!, SAVED_KEY_CODE_ID);
          },
          // The box as the accounts world reads it, so the key is sent from there.
          (_typed, _detecting, submits) =>
            past && submits > 0
              ? { otp: null, signedIn: false }
              : {
                  otpOnly: true,
                  otpContext: true,
                  otpBox: "5:1",
                  otpField: "5",
                  otpContainer: "1",
                  document: 2,
                },
          trouble,
        );
        const privateTab = () =>
          [...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
        return { ...ran, kit: kit!, privateTab };
      });
    // regression: past the step a box that won't clear left the key's code readable, the tab
    // released with no hand-off.
    const trouble = { clearFails: Number.POSITIVE_INFINITY, closeFails: true };
    const stuck = yield* tapped(trouble);
    expect(stuck.typed).toHaveLength(1);
    expect(stuck.result).toMatchObject({ outcome: "needs-user", codeTaken: true });
    expect("message" in stuck.result && stuck.result.message).toContain("stays with the user");
    expect(stuck.privateTab()).toBe(true);
    expect([...stuck.kit.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
    trouble.clearFails = 0;
    yield* TestClock.adjust("2 seconds");
    expect(stuck.privateTab()).toBe(false);
    expect(stuck.kit.handoffs.size).toBe(0);
    // A send the site never answered: the box is still cleared, and held while it won't be.
    const silent = yield* tapped({ sendPending: "silent" }, false);
    expect(silent.result).toMatchObject({
      pending: { submissions: [{ fields: ["otp"], unanswered: true }] },
    });
    expect(silent.typed).toHaveLength(2);
    expect(silent.typedInputs[1]).toMatchObject({ text: "", expected: silent.typed[0] });
    expect(silent.privateTab()).toBe(false);
    const silentStuck = yield* tapped(
      { sendPending: "in flight", clearFails: Number.POSITIVE_INFINITY, closeFails: true },
      false,
    );
    expect("message" in silentStuck.result && silentStuck.result.message).toContain(
      "stays with the user",
    );
    expect(silentStuck.privateTab()).toBe(true);
  }),
);

it.effect(
  "in the person's own tab a code whose typing failed after it landed is held until shown clear",
  () =>
    Effect.gen(function* () {
      const own = {
        codeOnly: true as const,
        userRun: true,
        personTab: true,
        person: { waitMs: 60_000, lookGapMs: 2_000, learnOrigins: false },
        resume: { submissions: [], submittedAt: Date.UTC(2026, 10, 26) },
      };
      let kit: ReturnType<typeof fakeAccounts> | undefined;
      const privateTab = () =>
        [...kit!.attempts.values()].some(({ tabId }) => tabId === "tab-fixture");
      const boxes: string[] = [];
      let savedCodes = 0;
      // A found code: the page's handler stalls the typing once the value is in the box.
      const foundTrouble = { landsThenFails: true, clearFails: Number.POSITIVE_INFINITY };
      const found = yield* run(
        {
          ...own,
          codes: finding(sure("111222")).codes,
          onCodeBox: (_box, by) => void boxes.push(by),
        },
        "never",
        undefined,
        scope,
        (fake) => void (kit = fake),
        () => ({}),
        foundTrouble,
      );
      expect(found.typed).toEqual(["111222"]);
      // regression: the tab went back with the code in its box, held by nothing.
      expect("message" in found.result && found.result.message).toContain("stays with the user");
      expect(privateTab()).toBe(true);
      expect([...kit!.handoffs.values()].map(({ kind }) => kind)).toEqual(["other"]);
      expect(boxes).not.toContain("other");
      foundTrouble.clearFails = 0;
      yield* TestClock.adjust("2 seconds");
      expect(found.typedInputs.at(-1)).toMatchObject({
        text: "",
        expected: "111222",
        absent: true,
      });
      expect(privateTab()).toBe(false);
      // The saved key's code, tapped in: the same, and it isn't told as the key's.
      let looks = 0;
      let tap: (() => void) | undefined;
      const keyTrouble = { landsThenFails: true, clearFails: Number.POSITIVE_INFINITY };
      const keyed = yield* run(
        {
          ...own,
          codes: {
            ...nothingFound,
            look: () =>
              Effect.sync(() => {
                if (looks++ === 2) tap?.();
                return { automatic: undefined, offered: [] };
              }),
          },
          offerKey: Effect.succeed(Redacted.make("JBSWY3DPEHPK3PXP")),
          onCodeBox: (_box, by) => void boxes.push(by),
          onSavedCode: () => void savedCodes++,
        },
        "never",
        undefined,
        scope,
        (fake) => {
          kit = fake;
          tap = () => fake.chosen.set([...fake.handoffs.keys()][0]!, SAVED_KEY_CODE_ID);
        },
        () => ({
          otpOnly: true,
          otpContext: true,
          otpBox: "5:1",
          otpField: "5",
          otpContainer: "1",
          document: 2,
        }),
        keyTrouble,
      );
      expect(keyed.typed).toHaveLength(1);
      expect("message" in keyed.result && keyed.result.message).toContain("stays with the user");
      expect(privateTab()).toBe(true);
      expect(savedCodes).toBe(0);
      expect(boxes.filter((by) => by === "key" || by === "chosen")).toEqual([]);
      keyTrouble.clearFails = 0;
      yield* TestClock.adjust("2 seconds");
      expect(keyed.typedInputs.at(-1)).toMatchObject({
        text: "",
        expected: keyed.typed[0],
        absent: true,
      });
      expect(privateTab()).toBe(false);
    }),
);
