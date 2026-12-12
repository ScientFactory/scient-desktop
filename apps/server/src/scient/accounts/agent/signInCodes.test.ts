import { AccountId, ThreadId, type AccountSummary } from "@t3tools/contracts";
import { describe, it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { TestClock } from "effect/testing";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts, makeHarness } from "../Accounts.testkit.ts";
import type { CodeCandidate } from "../signIn/messageCodes.ts";
import { signInCodes } from "./signInCodes.ts";

const found: CodeCandidate[] = [];
vi.mock("../signIn/codeSourcesHelper.ts", () => ({
  readCodesFresh: () => Effect.succeed(found),
}));

const requestedAt = Date.UTC(2026, 11, 8, 10);
const login = (accountId: string, sites: ReadonlyArray<string>): AccountSummary => ({
  accountId: AccountId.make(accountId),
  name: "Fixture",
  details: { kind: "website", sites: [...sites], username: `${accountId}-user` },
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
});
const text = (fields: Partial<CodeCandidate> = {}): CodeCandidate => ({
  key: "messages:1",
  code: "482913",
  source: "messages",
  at: requestedAt + 5_000,
  sender: "+15550100",
  toAccount: undefined,
  ...fields,
});
const scope = {
  threadId: ThreadId.make("thread-fixture"),
  projectId: undefined,
  unattended: false,
};

const withCodes = <A, E>(
  rows: ReadonlyArray<AccountSummary>,
  effect: Effect.Effect<A, E, AccountsService>,
) => {
  const kit = fakeAccounts({ accounts: rows });
  return effect.pipe(
    Effect.provideService(
      AccountsService,
      AccountsService.of({ ...kit.service, macCodesOn: Effect.succeed(true) }),
    ),
  );
};
const look = { since: requestedAt, requestedAt, host: "login.example.com" };

it.effect("a text bound to the site goes in alone, but not while another sign-in waits", () => {
  const one = login("acc_fixture1", ["https://login.example.com"]);
  const two = login("acc_fixture2", ["example.com"]);
  found.splice(0, found.length, text({ bound: "login.example.com" }));
  return withCodes(
    [one, two],
    Effect.gen(function* () {
      const first = yield* signInCodes(scope, one, "login|acc_fixture1");
      expect((yield* first.codes.look(look)).automatic?.code).toBe("482913");
      // A second login on the same registrable site starts waiting: either could have asked.
      const second = yield* signInCodes(scope, two, "login|acc_fixture2");
      const both = yield* first.codes.look(look);
      expect(both.automatic).toBeUndefined();
      expect(both.offered.map(({ code }) => code)).toEqual(["482913"]);
      yield* second.codes.release;
      expect((yield* first.codes.look(look)).automatic?.code).toBe("482913");
    }),
  );
});

it.effect("logins on other sites don't hold each other's codes back", () => {
  const one = login("acc_fixture1", ["example.com"]);
  const other = login("acc_fixture2", ["other.test"]);
  found.splice(0, found.length, text({ bound: "example.com" }));
  return withCodes(
    [one, other],
    Effect.gen(function* () {
      const first = yield* signInCodes(scope, one, "login|acc_fixture1");
      yield* signInCodes(scope, other, "login|acc_fixture2");
      expect((yield* first.codes.look({ ...look, host: "example.com" })).automatic?.code).toBe(
        "482913",
      );
    }),
  );
});

it.effect("a sender is trusted for the site once its code worked", () => {
  const one = login("acc_fixture1", ["example.com"]);
  found.splice(0, found.length, text());
  return withCodes(
    [one],
    Effect.gen(function* () {
      const codes = yield* signInCodes(scope, one, "login|acc_fixture1");
      const before = yield* codes.codes.look(look);
      expect(before.automatic).toBeUndefined();
      yield* codes.codes.used(before.offered[0]!);
      yield* codes.codes.worked;
      yield* codes.codes.release;
      // The next code from that sender, naming the service, goes in by itself.
      found.splice(0, found.length, text({ key: "messages:2", code: "118822" }));
      const again = yield* signInCodes(scope, one, "login|acc_fixture1");
      expect((yield* again.codes.look(look)).automatic?.code).toBe("118822");
    }),
  );
});

const account = {
  name: "Example",
  details: {
    kind: "website" as const,
    sites: ["https://example.com"],
    username: "me@example.org",
  },
};

type Look = Effect.Success<
  ReturnType<Effect.Success<ReturnType<typeof signInCodes>>["codes"]["look"]>
>;

const mailCode = (sourceId: string) => ({
  key: `${sourceId}:1`,
  code: "482913",
  source: "mail" as const,
  sourceId,
  at: 5_000,
  sender: "no-reply@example.com",
  toAccount: true,
});
const chatCode = {
  key: "whatsapp:1",
  code: "771204",
  source: "whatsapp" as const,
  sourceId: "whatsapp",
  at: 5_000,
  sender: "15550001111@s.whatsapp.net",
  senderName: "Example",
  toAccount: undefined,
};
const bothReady = Effect.succeed([
  { id: "mailbox:con_outlook", kind: "mailbox" as const, name: "Outlook", state: "ready" as const },
  { id: "whatsapp", kind: "whatsapp" as const, name: "WhatsApp", state: "ready" as const },
]);
const codesOf = ({ offered }: Look) => offered.map(({ code }) => code);

describe("sign-in codes from a connected mailbox", () => {
  it.effect.each(["empty", "timeout", "unavailable"] as const)(
    "reports %s without revealing any message or changing the choice",
    (issue) =>
      Effect.gen(function* () {
        const { service } = yield* makeHarness();
        yield* service.registerCodeReader({
          sources: bothReady,
          read: () =>
            issue === "timeout" ? Effect.never : Effect.succeed(issue === "empty" ? [] : undefined),
        });
        yield* service.setCodeSources({ messages: true, mailboxes: ["mailbox:con_outlook"] });
        const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
          Effect.provideService(AccountsService, service),
        );
        const look = codes.look({ since: 1000, requestedAt: 2000 });
        yield* look;
        yield* TestClock.adjust("5 seconds");
        yield* codes.settled;
        expect(yield* look).toEqual({ automatic: undefined, offered: [], codeIssue: issue });
        yield* service.setCodeSources({ messages: true, mailboxes: [] });
        expect(yield* look).toEqual({ automatic: undefined, offered: [] });
        yield* codes.release;
      }),
  );
  it.effect("stops reading a mailbox the moment it is turned off, mid-wait", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const reads: Array<string> = [];
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (sourceId) =>
          Effect.sync(() => {
            reads.push(sourceId);
            return sourceId === "whatsapp" ? [] : [mailCode(sourceId)];
          }),
      });
      yield* service.setCodeSources({
        messages: true,
        mailboxes: ["mailbox:con_outlook"],
        whatsapp: true,
      });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      const lookNow = codes.look({ since: 1_000, requestedAt: 2_000 });
      // The first look starts the read and doesn't wait for it; the next uses what it found.
      expect(yield* lookNow).toEqual({ automatic: undefined, offered: [] });
      yield* codes.settled;
      expect(codesOf(yield* lookNow)).toEqual(["482913"]);
      // A service is asked again only after a while, not at every look of the wait.
      yield* TestClock.adjust("2 seconds");
      yield* lookNow;
      expect(reads.toSorted()).toEqual(["mailbox:con_outlook", "whatsapp"]);
      // Turned off: the very next look no longer offers its code, before any new read ends.
      yield* service.setCodeSources({ messages: true, mailboxes: [] });
      reads.length = 0;
      expect(yield* lookNow).toEqual({ automatic: undefined, offered: [] });
      yield* codes.settled;
      yield* TestClock.adjust("20 seconds");
      yield* lookNow;
      yield* codes.settled;
      expect(reads).toEqual(["whatsapp", "whatsapp"]);
      yield* codes.release;
    }),
  );

  it.effect("never holds a wait on a connector that doesn't answer", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      // The mailbox's connector hangs on every read; WhatsApp answers.
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (sourceId) => (sourceId === "whatsapp" ? Effect.succeed([chatCode]) : Effect.never),
      });
      yield* service.setCodeSources({
        messages: true,
        mailboxes: ["mailbox:con_outlook"],
        whatsapp: true,
      });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      const lookNow = codes.look({ since: 1_000, requestedAt: 2_000 });
      // Every look returns while the read hangs, so the wait reads the person's click and its
      // deadline as before.
      const pending = yield* lookNow.pipe(Effect.andThen(lookNow), Effect.andThen(lookNow));
      expect(pending).toEqual({ automatic: undefined, offered: [] });
      expect(yield* codes.enabled).toBe(true);
      // The person's Insert on a card is taken while the read hangs.
      const { accountId } = yield* service.save({
        name: "Example",
        details: { kind: "website", sites: ["example.com"], username: "me@example.org" },
        secrets: {},
      });
      yield* service.setHandoff({
        handoffId: "hanging-read",
        threadId: scope.threadId,
        accountId,
        accountName: "Example",
        site: "example.com",
        kind: "code",
        codes: [
          {
            codeId: "chat",
            source: "messages",
            app: "whatsapp",
            sourceId: "whatsapp",
            at: "1970-01-01T00:00:05Z",
          },
        ],
        startedAt: "1970-01-01T00:00:00Z",
        expiresAt: "1970-01-01T00:03:00Z",
      });
      yield* service.insertHandoffCode("hanging-read", "chat");
      expect(yield* service.chosenHandoffCode("hanging-read")).toBe("chat");
      // The hung read gives up in a few seconds; what answered is offered.
      yield* TestClock.adjust("5 seconds");
      yield* codes.settled;
      expect(codesOf(yield* lookNow)).toEqual(["771204"]);
      yield* codes.release;
    }),
  );

  it.effect("a code from a source turned off is that source's alone to drop", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (sourceId) =>
          Effect.succeed(sourceId === "whatsapp" ? [chatCode] : [mailCode(sourceId)]),
      });
      yield* service.setCodeSources({
        messages: true,
        mailboxes: ["mailbox:con_outlook"],
        whatsapp: true,
      });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      const mailbox = mailCode("mailbox:con_outlook");
      expect(yield* codes.sourceOn(mailbox)).toBe(true);
      // WhatsApp stays on, so codes as a whole are on; the mailbox's own code is not.
      yield* service.setCodeSources({ messages: true, mailboxes: [] });
      expect(yield* codes.enabled).toBe(true);
      expect(yield* codes.sourceOn(mailbox)).toBe(false);
      expect(yield* codes.sourceOn(chatCode)).toBe(true);
      yield* codes.release;
    }),
  );

  it.effect("a second code step in one sign-in never offers the first step's code", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      // A mailbox that answers by day, as Outlook's search does: older mail comes back too.
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (sourceId) => Effect.succeed(sourceId === "whatsapp" ? [] : [mailCode(sourceId)]),
      });
      yield* service.setCodeSources({ messages: true, mailboxes: ["mailbox:con_outlook"] });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      const first = codes.look({ since: 1_000, requestedAt: 2_000 });
      yield* first;
      yield* codes.settled;
      expect(codesOf(yield* first)).toEqual(["482913"]);
      // The next step asks for a new code at 60 s, within the 10 s between reads.
      const second = codes.look({ since: 60_000, requestedAt: 60_000 });
      expect(yield* second).toEqual({ automatic: undefined, offered: [] });
      yield* codes.settled;
      expect(yield* second).toEqual({ automatic: undefined, offered: [], codeIssue: "empty" });
      yield* codes.release;
    }),
  );

  it.effect("drops the first step's codes though they came within the clock's slack", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      let answers = true;
      // Found at 55 s for a step that asked at 40 s; the next step asks at 60 s, and its reads fail.
      const late = { ...mailCode("mailbox:con_outlook"), at: 55_000 };
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (sourceId) =>
          Effect.succeed(sourceId === "whatsapp" ? [] : answers ? [late] : undefined),
      });
      yield* service.setCodeSources({ messages: true, mailboxes: ["mailbox:con_outlook"] });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      const first = codes.look({ since: 40_000, requestedAt: 40_000 });
      yield* first;
      yield* codes.settled;
      expect(codesOf(yield* first)).toEqual(["482913"]);
      answers = false;
      const second = codes.look({ since: 60_000, requestedAt: 60_000 });
      expect(yield* second).toEqual({ automatic: undefined, offered: [] });
      yield* codes.settled;
      expect(yield* second).toEqual({
        automatic: undefined,
        offered: [],
        codeIssue: "unavailable",
      });
      yield* codes.release;
    }),
  );

  it.effect("reads again at once for a new code step, and a late earlier read never lands", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const earlier = yield* Deferred.make<void>();
      const later = { ...chatCode, key: "whatsapp:2", code: "909090", at: 61_000 };
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (_sourceId, look) =>
          look.sinceMs < 0
            ? // The first step's read is slow, and finishes only after the second step's.
              Deferred.await(earlier).pipe(
                Effect.as([{ ...chatCode, at: 55_000 }]),
                Effect.uninterruptible,
              )
            : Effect.succeed([later]),
      });
      yield* service.setCodeSources({ messages: true, whatsapp: true });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      yield* codes.look({ since: 1_000, requestedAt: 2_000 });
      const second = codes.look({ since: 60_000, requestedAt: 60_000 });
      yield* second;
      yield* codes.settled;
      expect(codesOf(yield* second)).toEqual(["909090"]);
      yield* Deferred.succeed(earlier, undefined);
      yield* TestClock.adjust("1 second");
      expect(codesOf(yield* second)).toEqual(["909090"]);
      yield* codes.release;
    }),
  );

  it.effect("keeps a source's codes when a later read of it fails or times out", () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      let answers = true;
      yield* service.registerCodeReader({
        sources: bothReady,
        read: (sourceId) =>
          sourceId === "whatsapp"
            ? Effect.succeed([])
            : answers
              ? Effect.succeed([mailCode(sourceId)])
              : Effect.undefined,
      });
      yield* service.setCodeSources({
        messages: true,
        mailboxes: ["mailbox:con_outlook"],
        whatsapp: true,
      });
      const { codes } = yield* signInCodes(scope, account, "https://example.com|me").pipe(
        Effect.provideService(AccountsService, service),
      );
      const lookNow = codes.look({ since: 1_000, requestedAt: 2_000 });
      yield* lookNow;
      yield* codes.settled;
      expect(codesOf(yield* lookNow)).toEqual(["482913"]);
      answers = false;
      yield* TestClock.adjust("10 seconds");
      yield* lookNow;
      yield* codes.settled;
      expect(codesOf(yield* lookNow)).toEqual(["482913"]);
      yield* codes.release;
    }),
  );
});
