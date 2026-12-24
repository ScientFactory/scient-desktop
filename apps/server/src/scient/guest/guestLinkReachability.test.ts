import { describe, expect, it } from "@effect/vitest";
import type { EnvironmentConnectReachability } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ConnectReachability from "../../cloud/ConnectReachability.ts";
import { requireReachableGuestHost } from "./guestLinkReachability.ts";

const reachable: EnvironmentConnectReachability = {
  status: "reachable",
  checkedAt: "2026-11-10T00:00:00.000Z",
  readyConnections: 4,
  protocol: "quic",
};
const unreachable: EnvironmentConnectReachability = {
  status: "unreachable",
  checkedAt: "2026-11-10T00:00:00.000Z",
  cause: "no_connector",
  reason: "Cloudflare has no live connection from this machine for the tunnel.",
  hint: null,
  fix: "Restart Scient.",
};

const withReachability = (checked: EnvironmentConnectReachability) =>
  Layer.mock(ConnectReachability.ConnectReachability)({ check: Effect.succeed(checked) });

describe("requireReachableGuestHost", () => {
  it.effect("allows a link while other devices can reach the server", () =>
    requireReachableGuestHost().pipe(Effect.provide(withReachability(reachable))),
  );

  it.effect("refuses a link while other devices cannot reach the server", () =>
    Effect.gen(function* () {
      const layer = withReachability(unreachable);
      const error = yield* requireReachableGuestHost().pipe(Effect.provide(layer), Effect.flip);
      expect(error.reason).toBe("connect_unavailable");
    }),
  );
});
