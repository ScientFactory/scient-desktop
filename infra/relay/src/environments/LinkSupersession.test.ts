import { describe, expect, it } from "@effect/vitest";
import { eq } from "drizzle-orm";
import * as Effect from "effect/Effect";

import { makePgliteRelayDb } from "../../testkit/PGliteRelayDb.ts";
import { relayEnvironmentLinks, relayManagedEndpointAllocations } from "../persistence/schema.ts";
import { supersededAllocation } from "./LinkSupersession.ts";

const NOW = "2026-11-13T00:00:00.000Z";
const LATER = "2026-11-13T00:00:00.001Z";

describe("link supersession", () => {
  it.effect(
    "selects only a revoked matching identity outside the pending provisioning window",
    () =>
      Effect.gen(function* () {
        const { effectDb } = yield* makePgliteRelayDb;
        const input = { userId: "new-owner", environmentId: "env", environmentPublicKey: "key" };
        const candidates = [
          { ...input },
          { ...input, userId: "still-active", revokedAt: null },
          { ...input, userId: "different-key", environmentPublicKey: "other-key" },
          { ...input, userId: "elsewhere", environmentId: "other-env" },
          { ...input, userId: "reprovisioning" },
          { ...input, userId: "no-allocation" },
        ];
        yield* effectDb.insert(relayEnvironmentLinks).values(
          [...candidates, { ...input, userId: "old-owner" }].map((candidate) => ({
            endpointHttpBaseUrl: "https://e",
            endpointWsBaseUrl: "wss://e",
            endpointProviderKind: "cloudflare_tunnel",
            createdAt: NOW,
            updatedAt: NOW,
            revokedAt: NOW,
            ...candidate,
          })),
        );
        const allocation = (candidate: typeof input) => ({
          userId: candidate.userId,
          environmentId: candidate.environmentId,
          hostname: candidate.userId,
          tunnelName: candidate.userId,
          tunnelId: candidate.userId,
          generation: 7,
          createdAt: NOW,
          updatedAt: candidate.userId === "reprovisioning" ? LATER : NOW,
        });
        yield* effectDb
          .insert(relayManagedEndpointAllocations)
          .values(candidates.filter(({ userId }) => userId !== "no-allocation").map(allocation));
        expect(yield* supersededAllocation(effectDb, input, NOW)).toEqual([]);
        // A refresh that failed after the switch is eligible once its reservation expires.
        expect(yield* supersededAllocation(effectDb, input, LATER)).toMatchObject([
          { userId: "reprovisioning", generation: 7 },
        ]);
        yield* effectDb
          .insert(relayManagedEndpointAllocations)
          .values(allocation({ ...input, userId: "old-owner" }));
        expect(yield* supersededAllocation(effectDb, input, NOW)).toMatchObject([
          { userId: "old-owner", generation: 7 },
        ]);
        // The switch timestamps revocation before waiting for recovery to finish.
        yield* effectDb
          .update(relayManagedEndpointAllocations)
          .set({
            updatedAt: LATER,
            recoveryEnabledAt: LATER,
            recoveryEnvironmentPublicKey: input.environmentPublicKey,
          })
          .where(eq(relayManagedEndpointAllocations.userId, "old-owner"));
        expect(yield* supersededAllocation(effectDb, input, NOW)).toMatchObject([
          { userId: "old-owner", generation: 7 },
        ]);
      }),
  );
});
