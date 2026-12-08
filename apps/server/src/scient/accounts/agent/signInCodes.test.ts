import { AccountId, ThreadId, type AccountSummary } from "@t3tools/contracts";
import { it } from "@effect/vitest";
import { expect, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import { AccountsService } from "../AccountsService.ts";
import { fakeAccounts } from "../Accounts.testkit.ts";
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
      AccountsService.of({ ...kit.service, codeSourcesOn: Effect.succeed(true) }),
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
