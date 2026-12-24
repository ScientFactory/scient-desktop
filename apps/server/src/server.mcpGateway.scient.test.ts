import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expectTypeOf } from "vite-plus/test";

import type { CommandRelay } from "./mcp/CommandRelay.ts";
import type { McpClientOAuth } from "./mcp/McpClientOAuth.ts";
import { MCP_GATEWAY_PATH_PREFIX, type McpGateway } from "./mcp/McpGateway.ts";
import type { AgentMcpServers } from "./mcp/AgentMcpServers.ts";
import type { layerApplication } from "./server.ts";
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

// Sessions look these services up as optional, so mounting them in server.ts alone would compile and
// start routing. The type check is what catches it: this fails when any is provided there.
it("doesn't provide T3's gateway services to the real server", () => {
  type Provided = Layer.Success<typeof layerApplication>;
  expectTypeOf<Extract<Provided, McpGateway | McpClientOAuth | CommandRelay>>().toBeNever();
  // A service mounted the same way is visible, so the check above can't pass on an empty type.
  expectTypeOf<Extract<Provided, AgentMcpServers>>().not.toBeNever();
});
