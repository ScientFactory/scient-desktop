import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  PersonalDetailsInput,
  PersonalDetailsResult,
} from "@t3tools/contracts/scient/accounts";
import { openPageSecrets, pageSealKey } from "@t3tools/shared/scientPageSeal";
import { makeSignInAttempts } from "./agent/signInAttempts.ts";
import { handoffDetail, ordinaryDetailAction } from "./detailHandoff.ts";

const key = pageSealKey("desktop fixture");
const projectId = ProjectId.make("work");
const input = {
  action: "insert",
  id: "entry",
  revision: "one",
  tabId: "tab",
  token: "focus",
  target: {
    origin: "https://event.example",
    runtime: JSON.stringify(["local", "chat", null, "tab"]),
    profileId: "work",
    review: true,
    kind: "id",
  },
} as const;
const row = {
  kind: "id",
  id: "entry",
  version: "first",
  label: "ID",
  purpose: "",
  profiles: [],
  accounts: [],
  projects: [],
  cards: [],
} as const;
const result: PersonalDetailsResult = {
  revision: "one",
  items: [row],
  value: Redacted.make("SYNTHETIC-315"),
};
const insert = { ...input, target: { ...input.target, review: false } };
it.effect(
  "returns a masked review and a separate sealed insertion only after reserving the tab",
  () =>
    Effect.gen(function* () {
      const attempts = makeSignInAttempts();
      const run = (req: PersonalDetailsInput, pageKey: Buffer | undefined) =>
        handoffDetail(req, result, pageKey, Effect.succeed(attempts));
      const review: PersonalDetailsResult = yield* run(input, key);
      expect(review.value).toBeUndefined();
      expect(openPageSecrets(key, Redacted.value(review.delivery!))?.text).toBe("•••• 315");
      expect(attempts.privateSignIns.holdsDetails("tab")).toBe(false);
      for (const request of [
        { ...insert, revision: "old" },
        { ...insert, tabId: "other" },
        { ...insert, target: { ...insert.target, kind: "email" as const } },
      ])
        yield* Effect.flip(run(request, key));
      yield* Effect.flip(run(insert, undefined));
      expect(attempts.privateSignIns.holdsDetails("tab")).toBe(false);
      const delivered: PersonalDetailsResult = yield* run(insert, key);
      expect(delivered.value).toBeUndefined();
      expect(delivered.items).toEqual([]);
      expect(openPageSecrets(key, Redacted.value(delivered.delivery!))?.text).toBe("SYNTHETIC-315");
      expect(attempts.privateSignIns.holdsDetails("tab")).toBe(true);
      yield* run({ action: "release", tabId: "tab", token: "focus" }, key);
      expect(attempts.privateSignIns.holdsDetails("tab")).toBe(false);
    }),
);

it.effect("handoff depends on actual project readership, including ordinary fields", () =>
  Effect.gen(function* () {
    for (const shared of [false, true]) {
      const attempts = makeSignInAttempts();
      const email = { ...row, kind: "email" as const, projects: shared ? [projectId] : [] };
      yield* handoffDetail(
        { ...insert, projectId, target: { ...insert.target, kind: "email" } },
        { ...result, items: [email] },
        key,
        Effect.succeed(attempts),
      );
      expect(attempts.privateSignIns.holdsDetails("tab")).toBe(!shared);
    }
  }),
);

it("only counts actions known to be ordinary before lookup", () => {
  const place = {
    origin: input.target.origin,
    profileId: "work",
    label: "Name",
    kind: "name" as const,
  };
  expect(ordinaryDetailAction({ action: "suggest", place })).toBe(true);
  expect(
    ordinaryDetailAction({ action: "save", fields: { ...row, kind: "phone" }, revision: "one" }),
  ).toBe(true);
  for (const kind of ["signature", "id", "private"] as const) {
    expect(ordinaryDetailAction({ action: "suggest", place: { ...place, kind } })).toBe(false);
    expect(
      ordinaryDetailAction({ action: "save", fields: { ...row, kind }, revision: "one" }),
    ).toBe(false);
  }
  for (const request of [
    input,
    insert,
    { action: "show", id: "entry", revision: "one" },
    { action: "list" },
    { action: "release", tabId: "tab", token: "focus" },
  ] as const)
    expect(ordinaryDetailAction(request)).toBe(false);
});
