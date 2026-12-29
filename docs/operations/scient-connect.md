# Scient Connect operations

Scient Connect is T3 Connect run by Scient: the relay in `infra/relay`, Clerk sign-in, Cloudflare
tunnels, and the hosted app. This page is the Scient runbook. The inherited
[Connect setup reference](./02_connect-setup.md), [architecture note](../internals/06_t3-connect.md) and
[relay README](../../infra/relay/README.md) explain how the pieces work. Cloud copies and share
links run on a separate Worker; see [Scient Cloud operations](./scient-cloud.md).

## What runs where

| Piece      | Where                                                                          | Notes                                                                                           |
| ---------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Relay API  | `https://relay.scientfactory.com`                                              | Cloudflare Worker, Alchemy stage `prod`, placed in `aws:us-east-1`                              |
| Database   | PlanetScale org `scient`, Postgres `t3coderelay`, `us-east`, PS-5, no replicas | Reached through Cloudflare Hyperdrive                                                           |
| Tunnels    | `<stage>-<digest>.scientusercontent.com`                                       | One Cloudflare tunnel per linked computer                                                       |
| Hosted app | `https://app.scientfactory.com`                                                | Worker `scient-hosted-web`, static assets from `apps/web`                                       |
| Sign-in    | Clerk app "Scient", production instance on `clerk.scientfactory.com`           | Apple, Google, GitHub, email                                                                    |
| Logs       | Axiom org `scientfactory-mmof`, US East                                        | Datasets `t3-code-relay-traces-prod`, `t3-code-mobile-logs-prod`, `t3-code-mobile-metrics-prod` |

Cloudflare account `7335fe148c17fc00c2e9cd48fc9162c6` holds the relay, tunnels, both zones, the
hosted app, and Alchemy's state store (`alchemy-state-store` Worker with its Secrets Store).

Public ids live in `.env.example` (clients) and in the `scient-connect` GitHub environment
(deploys). Secrets are in the owner's Scient Accounts vault and in that environment's secrets:
`CLOUDFLARE_API_TOKEN`, `PLANETSCALE_API_TOKEN_ID`, `PLANETSCALE_API_TOKEN`, `AXIOM_TOKEN`,
`CLERK_SECRET_KEY`, `CLERK_LEGACY_SECRET_KEY`, `APPLE_SIGN_IN_PRIVATE_KEY` and `APNS_PRIVATE_KEY`.
Never put a secret in `.env.example` or a client build.

Account-deletion confirmations are disabled by default. A separately approved relay deployment
can opt in with `SCIENT_ACCOUNT_DELETION_EMAIL=true` in the deploy command's environment.
`deploy-relay.yml` does not pass it yet, so add it to the deploy step as part of that approval. Confirm the Cloudflare sender and the
`support@scientfactory.com` reply address before enabling it. The relay takes the primary address
from Clerk's signed deletion event when available, clears it after sending, and gives up one day
after cleanup finishes. While sending is off, cleanup still runs and no address is stored.

## Deploying

- **Relay:** `.github/workflows/deploy-relay.yml` runs `alchemy deploy --stage prod` on every push
  to `main`, in the `scient-connect` environment (main and `v*` tags only, no approval step).
  Alchemy changes only what differs, so most runs are no-ops. Run it by hand from **Actions** to
  apply a changed variable.
- **Hosted app:** after each stable publish, `release.yml` dispatches
  `.github/workflows/deploy-hosted-web.yml` on the release tag, which runs
  `infra/scient-web/build.sh --deploy`, so the hosted client matches the servers people run. To
  redeploy, run that workflow from **Actions** on a `v*` tag or `main`; the environment admits no
  other ref.
- **Desktop and server builds** read the four public values from `.env.example` in
  `release.yml`. Changing Clerk or the relay URL means editing `.env.example` and releasing.

For a manual production deploy, match the workflow's variables and secrets, including
the APNs credentials, then run `npx alchemy deploy --stage prod` from `infra/relay`. Set
`T3CODE_RELAY_CLIENT_CONFIG_ENV` to a file outside the repository, or the deploy rewrites the
repository-root `.env`. Reserve `APNS_ENABLED=false` for Android-only development deploys.

`deploy-relay.yml` passes `APNS_ENABLED=true` from the `scient-connect` environment.
Treat delivery claims as live during rollout. The desktop flag
`SCIENT_DESKTOP_IDENTITY.mobileAppEnabled` hides mobile client management and activity
publishing controls but does not disable relay delivery. Downloads remain available.

## Limits

Each account can hold `RELAY_DEFAULT_TUNNEL_LIMIT` computers at once (10 today). Change the
variable in the `scient-connect` environment and rerun the relay deploy; apps show the new cap
without an app release. For one account, add a row to `relay_managed_tunnel_limits`
(`user_id` is the Clerk user id, `max_tunnels` replaces the default) in the PlanetScale console.
A linked T3 Chat Pro (10) or Premier (100) plan raises the cap only where its limit is above the
default, and apps suggest only a plan that would raise it; an override replaces both. The relay and
the apps read the same calculation, `packages/contracts/src/scient/managedTunnelCap.ts`.

Uploads through a tunnel cross Cloudflare's edge on the tunnel zone, which is on the Free plan:
Cloudflare refuses any request body above 100 MB with a 413. The relay Worker is not on that path,
so no relay setting changes it. The server takes a file in one request only up to 50 MiB on a
tunnel; larger files, up to 2 GiB like a direct route, go in 8 MiB chunks, each checked by SHA-256,
through `/api/scient/attachments/chunked-upload`
(`packages/contracts/src/scient/chunkedAttachmentUpload.ts`). If the zone's plan or **Maximum
Upload Size** ever changes, keep the chunk size well below it. The edge also ends a request whose
response takes more than 100 seconds, so the server answers 202 at most 20 seconds after a
complete arrives, waits included, while it assembles a file, or after a restart checks one it
already stored, and keeps going; the client asks again. A file over 50 MiB the disk has no room
for gets a 507. While other uploads keep finishing as its free space is measured, or while the
server shuts down, it gets a 503, which the client sends again, in chunks or in one request.

Idle tunnels are deleted by the relay's reaper (`RELAY_TUNNEL_CLEANUP_MODE=enabled`) and come back
at the same address when the computer returns. Cloudflare charges per tunnel above 1,000 per
account, whether or not it is connected.

## Clerk

The production instance serves `clerk.scientfactory.com` (Frontend API) and
`accounts.scientfactory.com`; its DNS records are DNS-only CNAMEs in the `scientfactory.com` zone.
Its settings (dashboard **Native applications** and the Backend API):

- Redirect URLs `scient://app/`, `scient-next-dev://app/`,
  `http://127.0.0.1:34339/clerk/callback` and `http://127.0.0.1:34340/clerk/callback` (the
  desktop's local return page, release and development); `allowed_origins` `scient://app`,
  `scient-next-dev://app`, `https://app.scientfactory.com`.
- JWT template `scient-relay` with `{"aud": "scient-connect-relay"}`.
- OAuth application "Scient CLI": public, PKCE, redirect `http://127.0.0.1:34338/callback`,
  scopes `openid profile email offline_access`, device authorization grant on.
- Support email `support@scientfactory.com`, a Google Workspace group that accepts outside mail.
- On Clerk's Hobby plan, web and native sessions (desktop and phone) last up to 7 days.
  When the window's session ends, the computer stays linked through the server's own
  credentials. A [custom maximum lifetime](https://clerk.com/docs/guides/secure/session-options)
  requires a paid plan. Changes under **Sessions**, including a separate lifetime for
  **Native sessions**, apply only to new sessions.

Scient owns the sign-in apps behind the social buttons; each uses the redirect
`https://clerk.scientfactory.com/v1/oauth_callback`:

| Provider  | App                                                                                       | Owner account / notes                                 |
| --------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Google    | Google Cloud project `scient-514315`, web client "Scient sign-in (Clerk)", in production  | `yaacov@scientfactory.com`                            |
| GitHub    | OAuth app "Scient" (4008855) in the ScientFactory organization                            | Organization owners                                   |
| Microsoft | Entra app "Scient" `2156acfa-475a-4c73-a87d-dd62ecb3a11d`, any tenant + personal accounts | `yaacov@scientfactory.com`; secret expires 2028-11-09 |

Rotate the Microsoft secret before it expires: add a new one in Entra **Certificates & secrets**,
paste it into Clerk's Microsoft connection, then delete the old one. Microsoft shows the app as
unverified until publisher verification; some organizations block users from approving such apps.

The old development instance `live-osprey-129` stays for local testing only; release builds use
the production key in `.env.example`.

Builds up to v0.6.28 still sign in with the development instance, so the relay accepts its tokens
too while they update (`infra/relay/src/auth/ClerkInstances.ts`). Session tokens go to the instance
named in their issuer; command-line OAuth tokens try production, then development. The
`scient-connect` environment holds the development instance's publishable key as the
`CLERK_LEGACY_PUBLISHABLE_KEY` variable and its secret key as `CLERK_LEGACY_SECRET_KEY`. To end the
transition, delete both and redeploy; old builds' Connect then stops working. Accounts are separate
per instance: a person who signed in on both has two relay accounts, and computers linked under one
don't appear under the other.

## Account deletion

The phone app's Connect page in account settings offers **Delete account** (an App Store
requirement for apps with sign-up). It calls the relay's `DELETE /v1/me`, which unlinks every
computer (deleting its managed tunnel and DNS record), removes the account's relay rows, unlinks
T3 Chat when that is on, and finally deletes the Clerk user through the Backend API with the
secret key of the instance that issued the token. The Clerk user goes last, so a run that fails
part-way can be retried with the same sign-in; every step tolerates an earlier partial run. Rows
keyed by a computer's key (its credentials and agent activity) stay while another account still
links that computer. Logs and traces already exported to Axiom age out with its retention.

Apple requires that deleting an account also revokes its Sign in with Apple tokens (guideline
5.1.1(v), TN3194). Clerk signs iPhone users in with Apple's identity token alone and keeps no
Apple refresh token, so for a user with an Apple sign-in the phone first asks Apple for a fresh
authorization code (one Apple confirmation sheet), then posts it to
`POST /v1/me/apple-sign-in-revocations`. The relay redeems it at Apple's `/auth/token` with a client
secret signed by the Sign in with Apple key, and revokes the refresh token at `/auth/revoke`. A
failed or cancelled-by-Apple revocation is logged and the deletion still goes ahead, so deleting
never depends on Apple; cancelling the Apple sheet cancels the deletion. Configuration, in the
`scient-connect` environment: variables `APPLE_SIGN_IN_TEAM_ID`, `APPLE_SIGN_IN_KEY_ID` and
`APPLE_SIGN_IN_CLIENT_IDS` (comma-separated bundle IDs whose codes the relay redeems, today
`com.scientfactory.mobile`), and secret `APPLE_SIGN_IN_PRIVATE_KEY` (the `.p8` contents). Without
them the endpoint fails and deletion proceeds without revocation.

No Clerk dashboard setting is needed. Keep Clerk's own "Allow users to delete their accounts"
off: its button in the profile view would delete the Clerk user but leave the relay's records and
tunnels behind.

## Alerts

The relay creates its Axiom monitors and health dashboard only when `RELAY_ALERT_NOTIFIER_ID` is
set. The free Axiom plan allows 3 monitors and the relay defines 15, so the variable stays unset
until the org moves to Axiom Cloud. The email notifiers exist already: alerts
`eIxJI9kHKNNauiewYh`, warnings `VtZtPzOCgWVaX32B4p`.

## Aligning with T3

Scient Connect is T3 Connect with Scient's names and settings, so T3's Connect improvements arrive
in ordinary alignments. Review the Connect `SCIENT-FORK` regions in `infra/relay`, `apps/desktop`,
`apps/web`, `apps/server`, `packages` and `.github/workflows` (including `release.yml`), and the
public build settings in `.env.example`. The hosted-app workflow (`deploy-hosted-web.yml`) and
`infra/scient-web` are Scient's own.

Merging to `main` deploys the relay and applies its migrations to the live database. When an
alignment changes `infra/relay`:

- Read each new migration in `infra/relay/migrations/postgres`. Stop for a decision if one drops or
  rewrites existing data.
- Before merging, add any new relay variable or secret to the `scient-connect` environment and
  `deploy-relay.yml`.
- Keep T3 Chat off unless the owner turns it on.
- After merging, check the **Deploy Scient Connect relay** run and
  `https://relay.scientfactory.com/health`.

### Delivery job key rollout

Apply `20261228095028_delivery_attempts_job_key` before any later T3 relay migration.
The next migration's `snapshot.json` must name the job key snapshot as its parent in
`prevIds`. Alchemy rejects out-of-order migrations. If a later migration lands first,
stop and reconcile the unapplied migration with the new history before merging.

This step changes the primary key only. Keep **24 hours** of delivery attempts and both
lookup indexes (`created_at` for pruning and `user_id` for account deletion). Preserve
those choices in later T3 alignments, including the Drizzle snapshot. Never replace an
applied migration with the T3 version. The migration ledger hashes SQL, not the snapshot.
Alchemy can generate and run new SQL during deployment if the schema and snapshot diverge.
On each alignment, reconcile any reintroduced indexes and run this from `infra/relay`:

```sh
pnpm exec drizzle-kit generate --dialect postgresql --schema ./src/persistence/schema.ts --out ./migrations/postgres --explain --output json
```

Require `no_changes`. Review the SQL and schema together even when this check passes.

Before merging, confirm the migration isn't recorded in `relay_migrations` and the
current primary key is `id`. Verify that a recent backup can be restored in isolation,
including claims, indexes and the migration ledger. Stop if any check is unconfirmed.
With authorized read-only access to the target database, run:

```sql
SELECT max(split_part(name, '/', 1)) AS last_migration,
       bool_or(split_part(name, '/', 1) = '20261228095028_delivery_attempts_job_key') AS recorded
FROM relay_migrations;

SELECT conname, pg_get_constraintdef(oid) AS current_key
FROM pg_constraint
WHERE conrelid = 'relay_delivery_attempts'::regclass AND contype = 'p';

SELECT EXISTS (
  SELECT 1 FROM relay_delivery_attempts WHERE source_job_id IS NULL
) AS missing_job_ids,
EXISTS (
  SELECT 1 FROM pg_index
  WHERE indrelid = 'relay_delivery_attempts'::regclass
    AND indexrelid = to_regclass('idx_relay_delivery_attempts_source_job')
    AND indisvalid AND indisready AND indisunique AND NOT indisprimary
    AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = indexrelid)
    AND indpred IS NULL AND indexprs IS NULL
    AND indnkeyatts = 1 AND pg_get_indexdef(indexrelid, 1, true) = 'source_job_id'
) AS job_index_ready,
(SELECT count(*) = 2 FROM pg_index
  WHERE indrelid = 'relay_delivery_attempts'::regclass
    AND indisvalid AND indisready AND indnkeyatts = 1 AND indpred IS NULL AND indexprs IS NULL
    AND (indexrelid, pg_get_indexdef(indexrelid, 1, true)) IN (
      (to_regclass('idx_relay_delivery_attempts_created'), 'created_at'),
      (to_regclass('idx_relay_delivery_attempts_user'), 'user_id')
    )
) AS lookup_indexes_ready;

SELECT pg_size_pretty(pg_relation_size(relid)) AS heap,
       pg_size_pretty(pg_total_relation_size(relid)) AS total, n_live_tup, n_dead_tup
FROM pg_stat_user_tables WHERE relid = 'relay_delivery_attempts'::regclass;

SELECT l.mode, l.granted, count(*) AS locks,
       max(now() - a.xact_start) AS oldest_transaction
FROM pg_locks l LEFT JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.relation = 'relay_delivery_attempts'::regclass
  AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
GROUP BY l.mode, l.granted;
```

Require `20261228001646_host_request_approver` as the last migration, `recorded = false`,
`relay_delivery_attempts_pkey` on `id`, and `false, true, true` for the three data and
index checks. Preserve and investigate any missing job IDs. Stop if access limits hide
lock ages, requests are queued or long transactions are active.

The indexed null probe does **not** predict the time to scan the heap. Rehearse the
migration on an isolated restore at representative size and load. If the scan approaches
five seconds, plan a separate `NOT VALID` check and validation before the key swap.
Don't measure it by locking production. Get approval for a low-traffic window. The
migration reuses the job index, but checking for nulls can block claims under an exclusive
lock. Each lock wait is limited to three seconds and each statement to five seconds,
not the entire transaction. If a scan times out, stop and plan separate constraint validation
rather than extending the outage. The old worker can still be serving traffic after the key
changes. Confirm the Worker rollout as well as the ledger: match the deployed version
to `cloudflare.script_version.id` on fresh relay traces. Verify both lookup indexes.

If the migration committed but Worker deployment failed, the old five-minute cleanup job
still deletes by the now unindexed `id`. Check for scans and write pressure. Prioritize
completing the approved Worker rollout: resolve the failure and rerun **Deploy Scient
Connect relay** on the reviewed main revision within the approved window. If that cannot
be done safely, escalate rather than retrying blindly. For a large table, deploy and verify
job-based cleanup separately before swapping keys, once null IDs have been ruled out.

Any later push to `main` can retry a failed deploy. Check `relay_migrations` and the
primary key before the next push. If the migration is absent, confirm the key is still
`id` and repeat the preflight before retrying.

If recorded, confirm the key is `source_job_id`. **Do not revert the whole PR.** Removing
an applied migration can stop deployment before the Worker rolls back. Keep the entire
migration directory (SQL and snapshot) and the matching `infra/relay/src/persistence/schema.ts`.
Alchemy checks applied history, and restoring the old schema can cause Drizzle to generate
a reverse migration on deploy. Make any schema correction in a new forward migration.

A backup restore is disaster recovery, not a way to undo a key change. Restoring the
whole database can discard newer writes across all relay tables and revive deleted
accounts' records. With separate recovery approval, reconcile intervening writes and
deletion requests, replay affected account cleanups (including resetting `completed_at`
where needed), and reconcile Alchemy state with the restored ledger before reopening
traffic. Do not assume an unchanged deploy will reapply missing migrations.

Revert only the failing worker behavior. Keep the required `sourceJobId` on inserts,
prune by `sourceJobId` (the old `id` is no longer unique), and keep job IDs in
`AccountRecords.test.ts`. Run the relay tests and typecheck before deploying the rollback.

Compare equivalent busy periods before and after the change. Record table and index
size, database CPU and write load, delivery volume, failures and retries, account deletion
latency and the p95 duration of `relay.delivery_attempts.prune_expired`. Check the span's
`relay.delivery_attempts_prune.deleted` and `relay.delivery_attempts_prune.caught_up`
attributes. Empty batches alone cannot establish the cost of pruning under load.

Only propose shorter retention in a separate review if the measurements justify losing
diagnostic history. Preserve aggregate delivery outcomes first. A worker rollback cannot
restore expired records. Evaluate any removal of lookup indexes independently against
pruning and account deletion at the actual retained volume.

## Not yet on

- T3 Chat links: the relay has no `T3CHAT_LINK_SECRET`, so clients hide T3 Chat plans.
- Relay client tracing from the apps follows `outboundTelemetryEnabled`, which is off.
- Sealed relay state: T3 encrypts the secrets in Alchemy state with an AWS KMS key
  (`infra/state-key`). Scient has no AWS account for it, so `infra/relay/alchemy.run.ts` keeps
  `Cloudflare.state()` unsealed and `deploy-relay.yml` assumes no AWS role. Turning it on needs
  that account, the `infra/state-key` stack deployed by an administrator, and an
  `ALCHEMY_STATE_ROLE_ARN` variable on the `scient-connect` environment.
