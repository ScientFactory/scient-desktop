import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  resolveRemoteDpopWebSocketConnectionUrl,
  resolveRemoteWebSocketConnectionUrl,
} from "./remote.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RpcHttp from "../rpc/http.ts";

const recordedFetch = (response: Response) => {
  const calls: Array<readonly [input: RequestInfo | URL, init: RequestInit]> = [];
  const fetchFn = ((input, init) => {
    calls.push([input, init ?? {}]);
    return calls.length === 1
      ? Promise.resolve(response)
      : Promise.reject(new Error("Unexpected fetch call"));
  }) satisfies typeof fetch;
  return { fetchFn, calls };
};

describe("remote environment authorization (Scient)", () => {
  // Privacy: neither auth mode reads the Connect account, its credential or the analytics device.
  it.effect.each(["bearer", "dpop"] as const)(
    "does not collect owner identities during %s authentication",
    (method) =>
      Effect.gen(function* () {
        const fetch = recordedFetch(
          Response.json({ ticket: "ws-ticket", expiresAt: "2026-05-01T12:05:00.000Z" }),
        );
        const endpoint = {
          wsBaseUrl: "wss://remote.example.com/",
          httpBaseUrl: "https://remote.example.com/",
        };
        const connection =
          method === "bearer"
            ? resolveRemoteWebSocketConnectionUrl({ ...endpoint, bearerToken: "bearer-token" })
            : resolveRemoteDpopWebSocketConnectionUrl({
                ...endpoint,
                accessToken: "access-token",
                createProof: () => Effect.succeed("dpop-proof"),
              });
        const url = new URL(
          yield* connection.pipe(
            Effect.provide(RpcHttp.layerRemoteHttpClient(fetch.fetchFn)),
            Effect.provideService(
              ClientCapabilities.CloudSession,
              ClientCapabilities.CloudSession.of({
                identity: Effect.die("Unexpected telemetry account read"),
                clerkToken: Effect.die("Unexpected Connect credential read"),
              }),
            ),
            Effect.provideService(ClientCapabilities.AnalyticsDevice, {
              id: Effect.die("Unexpected analytics device read"),
            }),
          ),
        );

        expect(url.searchParams.get("wsTicket")).toBe("ws-ticket");
        expect(url.searchParams.has("clientOwner")).toBe(false);
        expect(url.searchParams.has("clientDevice")).toBe(false);
        expect(fetch.calls).toHaveLength(1);
        const [input, init] = fetch.calls[0]!;
        expect(String(input)).toBe("https://remote.example.com/api/auth/websocket-ticket/rpc");
        expect(init.headers).toEqual(
          expect.objectContaining(
            method === "bearer"
              ? { authorization: "Bearer bearer-token" }
              : { authorization: "DPoP access-token", dpop: "dpop-proof" },
          ),
        );
      }),
  );
});
