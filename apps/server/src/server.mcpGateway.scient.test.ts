import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { MCP_GATEWAY_PATH_PREFIX } from "./mcp/McpGateway.ts";
import {
  buildAppUnderTest,
  fetchEffect,
  getHttpServerUrl,
  NodeHttpServerTest,
} from "./server.testkit.ts";

// T3 answers 401 here when its gateway is mounted, whatever its settings say.
it.effect("doesn't serve T3's MCP gateway", () =>
  Effect.gen(function* () {
    yield* buildAppUnderTest();
    const post = (path: string) =>
      Effect.flatMap(getHttpServerUrl(path), (url) =>
        fetchEffect(url, {
          method: "POST",
          headers: { authorization: "Bearer made-up", "content-type": "application/json" },
          body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
        }),
      ).pipe(Effect.map((response) => response.status));
    assert.strictEqual(yield* post(`${MCP_GATEWAY_PATH_PREFIX}logs`), 404);
    // The same request to a mounted MCP route is refused for its credential.
    assert.strictEqual(yield* post("/mcp"), 401);
  }).pipe(
    Effect.provide(
      NodeHttpServerTest.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
