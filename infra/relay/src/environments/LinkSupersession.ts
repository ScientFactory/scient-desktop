// SCIENT-FORK:START link-supersession — whole file.
import { and, desc, eq, gte, isNotNull, lte, ne, or } from "drizzle-orm";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import { endpointKeyForTunnelName } from "../hooks/HeldHooks.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import {
  relayEnvironmentLinks as link,
  relayManagedEndpointAllocations as allocation,
} from "../persistence/schema.ts";
import {
  allocationSelection,
  type ManagedEndpointAllocation,
  ManagedEndpointAllocations,
} from "./ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "./ManagedEndpointProvider.ts";
import { MANAGED_TUNNEL_PENDING_WINDOW_MINUTES } from "./ManagedTunnelLimits.ts";

export const RequestDeadline = Context.Reference<number>(
  "relay.link_supersession.request_deadline",
  {
    defaultValue: () => Number.POSITIVE_INFINITY,
  },
);

interface ProvenLink {
  readonly userId: string;
  readonly environmentId: string;
  readonly environmentPublicKey: string;
}

// Protect provisioning writes newer than revocation until the reservation expires.
export const supersededAllocation = (
  db: RelayDb.RelayDb["Service"],
  input: ProvenLink,
  pendingCutoff: string,
) =>
  db
    .select(allocationSelection)
    .from(link)
    .innerJoin(
      allocation,
      and(eq(link.userId, allocation.userId), eq(link.environmentId, allocation.environmentId)),
    )
    .where(
      and(
        eq(link.environmentId, input.environmentId),
        eq(link.environmentPublicKey, input.environmentPublicKey),
        ne(link.userId, input.userId),
        isNotNull(link.revokedAt),
        or(
          gte(link.updatedAt, allocation.updatedAt),
          lte(allocation.updatedAt, pendingCutoff),
          // Recovery can finish while the switch waits for its lock. A release
          // can leave DNS to remove. Neither write is a pending reservation.
          eq(allocation.updatedAt, allocation.recoveryEnabledAt),
          eq(allocation.updatedAt, allocation.tunnelReleasedAt),
        ),
        isNotNull(allocation.tunnelId),
      ),
    )
    // One switch retires one owner. A later link can retry a failed teardown.
    .orderBy(desc(link.revokedAt))
    .limit(1)
    // Lock both rows through inbox clearing and the provider's generation claim.
    // A deleted and recreated allocation can have the same generation and inbox key.
    .for("update", { skipLocked: true });

export class LinkSupersession extends Context.Service<
  LinkSupersession,
  {
    readonly cleanup: (input: ProvenLink) => Effect.Effect<void>;
    readonly clearUnusedInbox: (target: ManagedEndpointAllocation) => Effect.Effect<void>;
  }
>()("t3code-relay/environments/LinkSupersession") {}

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const provider = yield* ManagedEndpointProvider.ManagedEndpointProvider;
  const inbox = yield* HookInbox.HookInbox;
  const { managedEndpointNamespace } = yield* RelayConfiguration.RelayConfiguration;

  const allocations = yield* ManagedEndpointAllocations;
  const clearInbox = Effect.fn("relay.link_supersession.clear_inbox")(function* ({
    tunnelName,
    environmentId,
  }: ManagedEndpointAllocation) {
    const endpointKey = managedEndpointNamespace
      ? endpointKeyForTunnelName(managedEndpointNamespace, tunnelName)
      : null;
    if (endpointKey !== null) {
      yield* inbox
        .clear({ endpointKey })
        .pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not clear superseded webhook inbox", { environmentId }),
          ),
        );
    }
  });

  const clearUnusedInbox = Effect.fn("relay.link_supersession.clear_unused_inbox")(function* (
    target: ManagedEndpointAllocation,
  ) {
    if (target.tunnelId === null) return;
    // The inbox key is shared with a subsequent link. Only clear while this tunnel still owns it.
    yield* allocations
      .withClaimedTunnel({ ...target, tunnelId: target.tunnelId }, clearInbox(target))
      .pipe(
        Effect.catch(() =>
          Effect.logWarning("Could not lock discarded tunnel for inbox cleanup", {
            environmentId: target.environmentId,
          }),
        ),
      );
  });

  const cleanup = Effect.fn("relay.link_supersession.cleanup")(function* (input: ProvenLink) {
    // Leave time for transaction finalizers and the response even after slow provisioning.
    const remaining = (yield* RequestDeadline) - (yield* Clock.currentTimeMillis) - 500;
    if (remaining <= 0) return;
    const { environmentId } = input;
    const teardown = Effect.gen(function* () {
      const pendingCutoff = DateTime.formatIso(
        DateTime.subtract(yield* DateTime.now, { minutes: MANAGED_TUNNEL_PENDING_WINDOW_MINUTES }),
      );
      const [target] = yield* supersededAllocation(db, input, pendingCutoff);
      if (!target) return;
      yield* clearInbox(target);
      yield* provider
        .deprovision({
          userId: target.userId,
          environmentId,
          target,
          forceDisconnect: true,
        })
        .pipe(
          // Commit the claim on provider failure. A timeout rolls back the transaction.
          Effect.catch((error) =>
            Effect.logWarning("Could not remove a superseded account's tunnel", {
              environmentId,
              stage: error.stage,
            }),
          ),
        );
    });
    yield* db.$client.withTransaction(teardown).pipe(
      Effect.timeout(Math.min(5_000, remaining)),
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Could not finish superseded link cleanup", {
              environmentId,
              errorTag: Option.getOrUndefined(Cause.findErrorOption(cause))?._tag ?? "Defect",
            }),
      ),
    );
  });

  return LinkSupersession.of({ cleanup, clearUnusedInbox });
});

export const layer = Layer.effect(LinkSupersession, make);
// SCIENT-FORK:END link-supersession
