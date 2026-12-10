import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { mcpToolSession } from "./AcpMcpStdioBridge.ts";

// A CLI session carries its credential on every request and never leaves a server session open.
describe("scoped MCP tool session", () => {
  it.effect("authenticates and terminates its session", () =>
    Effect.gen(function* () {
      const requests: Array<Request> = [];
      const result = yield* Effect.gen(function* () {
        const session = yield* mcpToolSession({
          endpoint: "http://127.0.0.1:1/mcp",
          authorization: "Bearer synthetic-cli-token",
          clientName: "scient-thread-cli",
          fetchImplementation: async (url, init) => {
            const request = new Request(url, init);
            requests.push(request);
            if (request.method === "DELETE") return new Response(null, { status: 204 });
            const body = JSON.parse(String(init?.body)) as { id?: string; method: string };
            if (body.method === "notifications/initialized")
              return new Response(null, { status: 202 });
            return Response.json(
              {
                jsonrpc: "2.0",
                id: body.id,
                result:
                  body.method === "initialize"
                    ? { protocolVersion: "2025-06-18" }
                    : { structuredContent: { accepted: true } },
              },
              { headers: { "mcp-session-id": "synthetic-session" } },
            );
          },
        });
        return yield* session.call("scient_thread_list", {});
      }).pipe(Effect.scoped);

      expect(result).toEqual({ structuredContent: { accepted: true } });
      expect(requests.map((request) => request.method)).toEqual(["POST", "POST", "POST", "DELETE"]);
      for (const request of requests) {
        expect(request.url).toBe("http://127.0.0.1:1/mcp");
        expect(request.headers.get("authorization")).toBe("Bearer synthetic-cli-token");
      }
      expect(requests.at(-1)?.headers.get("mcp-session-id")).toBe("synthetic-session");
      expect(requests.at(-1)?.headers.get("mcp-protocol-version")).toBe("2025-06-18");
    }),
  );

  it.effect.each(["initialize", "notifications/initialized", "tools/call"])(
    "terminates an opened session when %s fails",
    (failedMethod) =>
      Effect.gen(function* () {
        const requests: Array<Request> = [];
        const result = yield* mcpToolSession({
          endpoint: "http://127.0.0.1:1/mcp",
          authorization: "Bearer synthetic-cli-token",
          clientName: "scient-thread-cli",
          fetchImplementation: async (url, init) => {
            const request = new Request(url, init);
            requests.push(request);
            if (request.method === "DELETE") return new Response(null, { status: 204 });
            const body = JSON.parse(String(init?.body)) as { id?: string; method: string };
            if (body.method === failedMethod)
              return new Response("synthetic failure", {
                status: 503,
                headers: { "mcp-session-id": "synthetic-session" },
              });
            if (body.method === "notifications/initialized")
              return new Response(null, { status: 202 });
            return Response.json(
              { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } },
              { headers: { "mcp-session-id": "synthetic-session" } },
            );
          },
        }).pipe(
          Effect.flatMap((session) => session.call("scient_thread_list", {})),
          Effect.scoped,
          Effect.exit,
        );

        expect(result._tag).toBe("Failure");
        expect(requests.at(-1)?.method).toBe("DELETE");
        expect(requests.at(-1)?.headers.get("authorization")).toBe("Bearer synthetic-cli-token");
        expect(requests.at(-1)?.headers.get("mcp-session-id")).toBe("synthetic-session");
      }),
  );
});
