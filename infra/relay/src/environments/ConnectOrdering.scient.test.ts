import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makePgliteRelayDb } from "../../testkit/PGliteRelayDb.ts";
import * as RelayDb from "../db.ts";
import * as AccountRecords from "../account/AccountRecords.ts";
import { admit, record, outcome, exclusive } from "./ConnectOrdering.ts";

it.effect(
  "retires pending proofs, preserves newer owners and never treats ordinary removal as shutdown",
  () =>
    Effect.gen(function* () {
      const { effectDb: db, pg } = yield* makePgliteRelayDb;
      const key = { environmentId: "studio", environmentPublicKey: "test-key" };
      const observed = { ...key, generation: 7 };
      const check = (generation: number | undefined, commit = true) =>
        db.$client.withTransaction(admit(db, key, generation, commit));
      const query = (q: string) => Effect.promise(() => pg.exec(q));
      expect(yield* check(7)).toBe(true);
      expect(yield* check(7)).toBe(false);
      yield* query(`insert into relay_environment_links(user_id,environment_id,environment_public_key,endpoint_http_base_url,endpoint_ws_base_url,endpoint_provider_kind,created_at,updated_at,connect_generation)
    values('alice','studio','test-key','https://example.test','wss://example.test','cloudflare_tunnel','today','today',7);
    insert into relay_environment_credentials(credential_id,environment_id,environment_public_key,credential_hash,created_at,updated_at)
    values ('c','studio','test-key','hash','today','today');
    update relay_environment_links set revoked_at='now'`);
      expect(yield* outcome(db, "alice", observed)).toEqual({ progress: "unknown" });
      yield* exclusive(
        db,
        { ...key, userId: "alice" },
        Effect.gen(function* () {
          expect(yield* check(8, false)).toBe(true);
          yield* record(db, key, { through: 8, stopped: false, copy: "pending" });
          expect(yield* check(8)).toBe(false);
        }),
      );
      expect(yield* outcome(db, "alice", observed)).toEqual({ progress: "saved", copy: "pending" });
      yield* record(db, key, { through: 8, stopped: true, copy: "stopped" });
      yield* record(db, key, { through: 8, stopped: false, copy: "pending" });
      for (const _phone of [1, 2])
        expect(yield* outcome(db, "alice", observed)).toEqual({
          progress: "stopped",
          copy: "stopped",
        });
      expect(yield* outcome(db, "bob", observed)).toEqual({ progress: "unknown" });
      expect(yield* check(9)).toBe(true);
      yield* query(
        "update relay_environment_links set connect_generation=9,revoked_at=null; update relay_environment_credentials set revoked_at=null",
      );
      yield* record(db, key, { through: 8, stopped: true, copy: "failed" });
      expect(yield* outcome(db, "alice", observed)).toEqual({ progress: "changed" });
      expect(
        (yield* Effect.promise(() =>
          pg.query("select revoked_at from relay_environment_credentials"),
        )).rows,
      ).toEqual([{ revoked_at: null }]);
      yield* query("delete from relay_environment_links");
      expect(yield* check(undefined)).toBe(false);
      expect(yield* check(9)).toBe(false);
      expect(yield* outcome(db, "alice", observed)).toEqual({ progress: "unknown" });
    }),
);

it.effect("account deletion retries without releasing an active Connect operation", () =>
  Effect.gen(function* () {
    const { effectDb: db } = yield* makePgliteRelayDb;
    const records = yield* AccountRecords.make.pipe(Effect.provideService(RelayDb.RelayDb, db));
    const target = { userId: "alice", environmentId: "studio" };
    yield* exclusive(
      db,
      target,
      Effect.gen(function* () {
        expect((yield* Effect.flip(records.deleteForUser(target)))._tag).toBe(
          "AccountRecordsPersistenceError",
        );
        expect(yield* Effect.flip(exclusive(db, target, Effect.void))).toBe(
          "Connect operation in progress",
        );
      }),
    );
    yield* records.deleteForUser(target);
  }),
);
