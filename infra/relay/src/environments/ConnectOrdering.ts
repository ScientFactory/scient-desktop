// SCIENT-FORK:START — the identity outlives an account's replaceable link row.
import { CONNECT_REPORT_TYP, ConnectReport, type ConnectBinding } from "@t3tools/contracts/relay";
import { decodeRelayJwt, normalizeRelayIssuer, verifyRelayJwt } from "@t3tools/shared/relayJwt";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { sql } from "drizzle-orm";
import type { RelayDb } from "../db.ts";

type Db = RelayDb["Service"];
type Key = { readonly environmentId: string; readonly environmentPublicKey: string };
type Counters = { committed: string; retired: string; stopped: string; copy: string };

const whereKey = (key: Key) =>
  sql`environment_id = ${key.environmentId} and environment_public_key = ${key.environmentPublicKey}`;
const lock = (db: Db, key: Key) =>
  db.execute(
    sql`select pg_advisory_xact_lock(hashtext(${key.environmentId}), hashtext(${key.environmentPublicKey}))`,
  );
const read = (db: Db, key: Key) =>
  db
    .execute<Counters>(sql`select * from scient_connect_identities where ${whereKey(key)}`)
    .pipe(Effect.map((r) => r.rows[0]));

// Called once before provisioning, then again INSIDE the link/credential transaction.
export const admit = Effect.fn("connect.admit")(function* (
  db: Db,
  key: Key,
  generation: number | undefined,
  commit: boolean,
) {
  yield* lock(db, key);
  const row = yield* read(db, key);
  if (generation === undefined) return row === undefined;
  if (row && generation <= Math.max(Number(row.committed), Number(row.retired))) return false;
  yield* db.execute(sql`insert into scient_connect_identities(environment_id,environment_public_key,committed)
    values(${key.environmentId},${key.environmentPublicKey},${commit ? generation : 0})
    on conflict (environment_id,environment_public_key) do update set committed=greatest(scient_connect_identities.committed,excluded.committed)`);
  return true;
});

export const authenticate = Effect.fn("connect.authenticate")(function* (
  token: string,
  issuer: string,
) {
  const candidate = yield* decodeRelayJwt(token).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ConnectReport)),
  );
  const proof = yield* verifyRelayJwt(ConnectReport, {
    token,
    typ: CONNECT_REPORT_TYP,
    publicKey: candidate.environmentPublicKey,
    issuer: `t3-env:${candidate.environmentId}`,
    audience: normalizeRelayIssuer(issuer),
  });
  const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1000);
  if (
    proof.sub !== proof.environmentId ||
    proof.exp <= now ||
    proof.iat > now + 30 ||
    proof.exp - proof.iat > 300
  )
    return yield* Effect.fail("Invalid Connect report");
  return proof;
});

export const record = (db: Db, key: Key, report: ConnectReport["report"]) =>
  db.$client.withTransaction(
    Effect.gen(function* () {
      yield* lock(db, key);
      const previous = yield* read(db, key);
      const targets: string[] = [];
      if (report) {
        const { through, stopped, copy } = report;
        yield* db.execute(sql`insert into scient_connect_identities as current
      (environment_id,environment_public_key,retired,stopped,copy)
      values(${key.environmentId},${key.environmentPublicKey},${through},${stopped ? through : 0},${copy})
      on conflict (environment_id,environment_public_key) do update set
      retired=greatest(current.retired,excluded.retired), stopped=greatest(current.stopped,excluded.stopped),
      copy=case when excluded.retired > current.retired then excluded.copy
        when excluded.retired < current.retired or current.copy='stopped' or excluded.copy='pending' then current.copy
        else excluded.copy end`);
        const now = DateTime.formatIso(yield* DateTime.now);
        const links = yield* db.execute<{ user_id: string }>(sql`update relay_environment_links set
      revoked_at=coalesce(revoked_at,${now}), updated_at=${now}
      where ${whereKey(key)} and coalesce(connect_generation,0) <= ${through}
      returning user_id`);
        targets.push(...links.rows.map((row) => row.user_id));
        if (Number(previous?.committed ?? 0) <= through) {
          yield* db.execute(sql`update relay_environment_credentials set revoked_at=${now},updated_at=${now}
        where ${whereKey(key)} and revoked_at is null`);
        }
      }
      const retired = Math.max(Number(previous?.retired ?? 0), report?.through ?? 0);
      return { maximum: Math.max(Number(previous?.committed ?? 0), retired), retired, targets };
    }),
  );

export const outcome = Effect.fn("connect.outcome")(function* (
  db: Db,
  userId: string,
  key: Key & ConnectBinding,
) {
  const result = yield* db.execute<Counters & { generation: string; revoked: string | null }>(sql`
    select i.*,l.connect_generation as generation,l.revoked_at as revoked
    from scient_connect_identities i join relay_environment_links l using(environment_id,environment_public_key)
    where ${whereKey(key)} and l.user_id=${userId} and l.connect_generation >= ${key.generation}`);
  const row = result.rows[0];
  if (!row || Number(row.committed) > Number(row.generation))
    return { progress: "unknown" } as const;
  if (!row.revoked && Number(row.generation) > key.generation)
    return { progress: "changed" } as const;
  if (!row.revoked || Number(row.retired) < Number(row.generation))
    return { progress: "unknown" } as const;
  return {
    progress: Number(row.stopped) >= Number(row.generation) ? "stopped" : "saved",
    copy: row.copy === "failed" || row.copy === "stopped" ? row.copy : "pending",
  } as const;
});
// SCIENT-FORK:END

// Run both steps in the account deletion transaction. A crashed worker can leave an
// expired lease behind. A live worker must keep its lease until provider I/O finishes.
export const deleteExpiredOperations = (userId: string) =>
  sql`delete from scient_connect_operations where user_id=${userId}
      and expires_at < (extract(epoch from clock_timestamp()) * 1000)::bigint`;

export const requireIdleAccount = Effect.fn("Ordering.requireIdleAccount")(function* (
  db: Db,
  userId: string,
) {
  const remaining = yield* db.execute(
    sql`select 1 from scient_connect_operations where user_id=${userId} limit 1`,
  );
  if (remaining.rows.length) return yield* Effect.fail("Connect operation in progress" as const);
});

// Never keep a SQL transaction open across provider I/O. The provider itself also fences each
// allocation write and destructive call by its allocation generation.
export const exclusive = <A, E, R>(
  db: Db,
  target: { userId: string; environmentId: string },
  work: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.gen(function* () {
      const owner = sql`gen_random_uuid()::text`;
      const now = sql`(extract(epoch from clock_timestamp()) * 1000)::bigint`;
      const result = yield* db.execute<{
        owner: string;
      }>(sql`insert into scient_connect_operations as op (user_id,environment_id,owner,expires_at)
       values (${target.userId},${target.environmentId},${owner},${now}+600000)
       on conflict (user_id,environment_id) do update set owner=excluded.owner,expires_at=excluded.expires_at
       where op.expires_at < ${now} returning owner`);
      if (!result.rows[0]) return yield* Effect.fail("Connect operation in progress" as const);
      return result.rows[0].owner;
    }),
    () => work.pipe(Effect.timeout("8 minutes")),
    (owner) =>
      db
        .execute(sql`delete from scient_connect_operations where user_id=${target.userId}
     and environment_id=${target.environmentId} and owner=${owner}`)
        .pipe(Effect.ignore),
  );

// Run inside the same transaction as link replacement. Never carry a former account into
// a new generation, even if the linking request loses its HTTP response.
export const previousOwners = Effect.fn("Ordering.previousOwners")(function* (
  db: Db,
  key: Key,
  userId: string,
) {
  // Upsert reads webhook preferences before revoking these links.
  const rows = yield* db.execute<{
    user_id: string;
  }>(sql`select user_id from relay_environment_links
    where ${whereKey(key)} and user_id<>${userId} and revoked_at is null for update`);
  return rows.rows.map((row) => row.user_id);
});

export const currentCredential = Effect.fn("Ordering.currentCredential")(function* (
  db: Db,
  principal: Key & { readonly credentialId?: string },
) {
  if (!principal.credentialId) return false;
  const result = yield* db.execute(sql`select 1 from relay_environment_credentials
    where ${whereKey(principal)} and credential_id=${principal.credentialId} and revoked_at is null for update`);
  return result.rows.length === 1;
});
export const withIdentityLock = <A, E, R>(db: Db, key: Key, work: Effect.Effect<A, E, R>) =>
  db.$client.withTransaction(lock(db, key).pipe(Effect.andThen(work)));
