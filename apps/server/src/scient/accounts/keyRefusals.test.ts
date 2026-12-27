import { AccountId } from "@t3tools/contracts/scient/accounts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { makeHarness } from "./Accounts.testkit.ts";
import { typedDigest } from "./AccountsService.ts";
import { withKeyUse } from "./keyRefusals.ts";

const accountId = AccountId.make("acc_synthetic1");
const at = "2026-11-26T00:00:00.000Z";
const report = (kind: "connector" | "voice", outcome: "refused" | "ok", version = "v1") => ({
  accountId,
  use: { kind, id: kind + "-1" },
  version,
  at,
  outcome,
});

describe("withKeyUse", () => {
  it("keeps failures separate even after two uses refuse the same version", () => {
    const first = withKeyUse([], report("connector", "refused"));
    expect(first.key).toBe("unchanged");
    expect(first.refusals).toHaveLength(1);
    // The same use refusing again is still one use.
    expect(withKeyUse(first.refusals, report("connector", "refused")).key).toBe("unchanged");
    // A new value starts clean: the old version's refusal doesn't count.
    expect(withKeyUse(first.refusals, report("voice", "refused", "v2")).key).toBe("unchanged");
    const second = withKeyUse(first.refusals, report("voice", "refused"));
    expect(second.key).toBe("unchanged");
    const works = withKeyUse(second.refusals, report("voice", "ok"));
    expect(works.key).toBe("works");
    expect(works.refusals.map(({ use }) => use.kind)).toEqual(["connector"]);
  });
});

const savedKey = Effect.fn("savedKey")(function* () {
  const { service, operations } = yield* makeHarness();
  const save = (value: string, id?: AccountId) =>
    service.save({
      ...(id ? { accountId: id } : {}),
      name: "OpenRouter",
      details: { kind: "api-key", sites: ["openrouter.ai"], auth: { type: "bearer" } },
      secrets: { token: { type: "scient", value } },
    });
  const { accountId: id } = yield* save("first-value");
  return { service, operations, id, replace: (value: string) => save(value, id) };
});

it.effect("shows refusals on their uses without inferring an invalid key", () =>
  Effect.gen(function* () {
    const { service, id, replace } = yield* savedKey();
    const first = typedDigest("first-value");
    yield* service.reportKeyUse!(id, { kind: "connector", id: "con_a" }, "refused", first);
    const once = yield* service.snapshot;
    expect(once.keyRefusals?.map(({ use }) => use.kind)).toEqual(["connector"]);
    expect(once.accounts[0]?.signIn?.state).not.toBe("failed");
    yield* service.reportKeyUse!(id, { kind: "voice", id: "engine-1" }, "refused", first);
    expect((yield* service.snapshot).accounts[0]?.signIn?.state).not.toBe("failed");
    expect((yield* service.snapshot).needsYou).toMatchObject([{ reviewKey: true }]);
    yield* service.reportKeyUse!(id, { kind: "request", id: "other" }, "ok", first);
    expect((yield* service.snapshot).needsYou).toHaveLength(1);
    yield* service.reportKeyUse!(id, { kind: "voice", id: "engine-1" }, "ok", first);
    expect((yield* service.snapshot).needsYou).toBeUndefined();
    // A new value starts clean.
    yield* replace("second-value");
    expect((yield* service.snapshot).keyRefusals).toEqual([]);
    // Late answers about the value it replaced count for nothing.
    yield* service.reportKeyUse!(id, { kind: "connector", id: "con_a" }, "refused", first);
    yield* service.reportKeyUse!(id, { kind: "voice", id: "engine-1" }, "refused", first);
    const later = yield* service.snapshot;
    expect(later.keyRefusals).toEqual([]);
    expect(later.accounts[0]?.signIn?.state).not.toBe("failed");
  }),
);

it.effect(
  "marks a key working at its value's first success, and writes nothing for later ones",
  () =>
    Effect.gen(function* () {
      const { service, operations, id, replace } = yield* savedKey();
      const use = { kind: "connector", id: "con_a" } as const;
      expect((yield* service.snapshot).accounts[0]?.signIn).toBeUndefined();
      yield* service.reportKeyUse!(id, use, "ok", typedDigest("first-value"));
      const first = (yield* service.snapshot).accounts[0]?.signIn;
      expect(first?.state).toBe("signed-in");
      const writes = operations.length;
      yield* service.reportKeyUse!(id, use, "ok", typedDigest("first-value"));
      expect(operations.length).toBe(writes);
      // A new value is untried again, and an answer about the old one says nothing of it.
      yield* replace("second-value");
      yield* service.reportKeyUse!(id, use, "ok", typedDigest("first-value"));
      expect((yield* service.snapshot).accounts[0]?.signIn).toBeUndefined();
    }),
);

it.effect("asks the person once to replace a refused key, until a new value replaces it", () =>
  Effect.gen(function* () {
    const { service, id, replace } = yield* savedKey();
    const refuse = (kind: "connector" | "voice" | "request", value: string) =>
      service.reportKeyUse!(
        id,
        { kind, id: kind + "-1" },
        kind === "voice" ? "invalid" : "refused",
        typedDigest(value),
      );
    const needs = Effect.map(service.snapshot, (snapshot) => snapshot.needsYou ?? []);
    yield* refuse("connector", "first-value");
    expect(yield* needs).toEqual([]);
    yield* refuse("voice", "first-value");
    const asked = yield* needs;
    expect(asked).toMatchObject([
      { needId: `key:${id}`, name: "OpenRouter", detail: "Key refused", accountId: id },
    ]);
    yield* replace("second-value");
    expect(yield* needs).toEqual([]);
    // The new value refused too asks again, once: dismissed, a third use refusing it asks nothing.
    yield* refuse("connector", "second-value");
    yield* refuse("voice", "second-value");
    expect(yield* needs).toHaveLength(1);
    yield* service.clearNeedsYou(asked[0]!.needId);
    yield* refuse("request", "second-value");
    expect(yield* needs).toEqual([]);
  }),
);

it.effect(
  "keeps one-off denials inline and clears invalid-key evidence on another successful use",
  () =>
    Effect.gen(function* () {
      const { service, operations } = yield* makeHarness();
      const { accountId: id } = yield* service.save({
        name: "Example",
        details: { kind: "api-key", sites: ["example.org"], auth: { type: "bearer" } },
        secrets: { token: { type: "scient", value: "synthetic" } },
      });
      const send = (
        kind: "request" | "voice" | "text-generator",
        outcome: "ok" | "permission" | "invalid",
      ) =>
        service.reportKeyUse!(id, { kind, id: kind + "-one" }, outcome, typedDigest("synthetic"));
      yield* send("request", "permission");
      expect((yield* service.snapshot).needsYou).toBeUndefined();
      yield* send("request", "invalid");
      expect((yield* service.snapshot).accounts[0]?.signIn?.state).toBe("failed");
      yield* send("voice", "ok");
      const recovered = yield* service.snapshot;
      expect(recovered.accounts[0]?.signIn?.state).toBe("signed-in");
      expect(recovered.keyRefusals).toEqual([]);
      expect(recovered.needsYou).toBeUndefined();
      yield* send("text-generator", "permission");
      const before = operations.length;
      yield* send("voice", "ok");
      expect(operations).toHaveLength(before);
      expect((yield* service.snapshot).needsYou).toMatchObject([{ reviewKey: true }]);
    }),
);

it.effect("stores one invalid-key report across request paths without rewriting it", () =>
  Effect.gen(function* () {
    const { service, operations, id, replace } = yield* savedKey();
    const digest = typedDigest("first-value");
    const send = (path: string) =>
      service.reportKeyUse!(id, { kind: "request", id: typedDigest(path) }, "invalid", digest);
    yield* send("/items/0");
    const before = yield* service.snapshot;
    expect(before.keyRefusals).toMatchObject([{ reason: "invalid" }]);
    const writes = operations.length;
    for (let i = 1; i < 100; i++) yield* send("/items/" + i);
    const after = yield* service.snapshot;
    expect(after.keyRefusals).toHaveLength(1);
    expect(after.needsYou).toEqual(before.needsYou);
    expect(operations).toHaveLength(writes);
    const connector = { kind: "connector", id: "con_a" } as const;
    yield* service.reportKeyUse!(id, connector, "invalid", digest);
    const marked = yield* service.snapshot;
    expect(marked.keyRefusals).toMatchObject([
      { use: { kind: "request" }, reason: "invalid" },
      { use: connector, reason: "invalid" },
    ]);
    const markedWrites = operations.length;
    yield* send("/items/another");
    expect(operations).toHaveLength(markedWrites);
    yield* replace("new-value");
    yield* send("/late");
    expect((yield* service.snapshot).keyRefusals).toEqual([]);
  }),
);

it.effect("keeps one permission repair until the exact operation works", () =>
  Effect.gen(function* () {
    const { service } = yield* makeHarness();
    const { accountId: id } = yield* service.save({
      name: "Example",
      details: { kind: "api-key", sites: ["example.org"], auth: { type: "bearer" } },
      secrets: { token: { type: "scient", value: "synthetic" } },
    });
    const send = (operation: string, outcome: "ok" | "permission") =>
      service.reportKeyUse!(
        id,
        { kind: "text-generator", id: operation },
        outcome,
        typedDigest("synthetic"),
      );
    yield* send("write", "permission");
    yield* send("read", "ok");
    const pending = yield* service.snapshot;
    expect(pending.needsYou).toMatchObject([
      { reviewKey: true, detail: expect.stringContaining("permissions") },
    ]);
    expect(pending.keyRefusals).toMatchObject([{ reason: "permission", use: { id: "write" } }]);
    yield* send("write", "ok");
    expect((yield* service.snapshot).needsYou).toBeUndefined();
  }),
);

it.effect(
  "a phone repair replaces only the current rejected value and preserves the destination",
  () =>
    Effect.gen(function* () {
      const { service } = yield* makeHarness();
      const { accountId: id } = yield* service.save({
        name: "API",
        details: { kind: "api-key", sites: ["example.org"], auth: { type: "bearer" } },
        secrets: { token: { type: "scient", value: "first" } },
      });
      yield* service.reportKeyUse!(
        id,
        { kind: "voice", id: "voice-1" },
        "invalid",
        typedDigest("first"),
      );
      const before = yield* service.snapshot;
      const repair = {
        accountId: id,
        name: "Edited",
        details: { kind: "api-key", sites: ["other.example"], auth: { type: "bearer" } },
        secrets: { token: { type: "scient", value: "second" } },
        keyRepair: { updatedAt: before.accounts[0]!.updatedAt, since: before.needsYou![0]!.since },
      } as const;
      expect(
        (yield* service
          .save({
            ...repair,
            keyRepair: { ...repair.keyRepair, since: "2022-01-01T00:00:00.000Z" },
          })
          .pipe(Effect.flip)).reason,
      ).toBe("conflict");
      yield* service.save(repair);
      const after = yield* service.snapshot;
      expect(after.accounts[0]).toMatchObject({
        name: "API",
        details: before.accounts[0]!.details,
      });
      expect(after.needsYou).toBeUndefined();
      expect((yield* service.save(repair).pipe(Effect.flip)).reason).toBe("conflict");
    }),
);
