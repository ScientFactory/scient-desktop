import * as ServerSettings from "../../serverSettings.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as CodexReplay from "effect-codex-app-server/replay";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  codexReplayPreamble,
  makeCodexReplayHarness,
  makeCodexReplayTranscript,
} from "./CodexAdapter.replay.testkit.ts";

const nativeThreadId = "mcp-sign-in-browser-thread";
const authorizationUrl =
  "https://linear.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A50123%2Fcallback&state=s1";

const signInEntries = (): Array<CodexReplay.CodexAppServerReplayEntry> => [
  ...codexReplayPreamble({ nativeThreadId, nativeTurnId: "unused", prompt: "work" }).slice(0, 5),
  {
    type: "expect_outbound",
    label: "mcpServerStatus/list",
    frame: {
      id: 3,
      method: "mcpServerStatus/list",
      params: { serverName: "linear", threadId: nativeThreadId, detail: "toolsAndAuthOnly" },
    },
  },
  {
    type: "emit_inbound",
    label: "mcpServerStatus/list",
    frame: { id: 3, result: { data: [] } },
  },
  {
    type: "expect_outbound",
    label: "mcpServer/oauth/login",
    frame: {
      id: 4,
      method: "mcpServer/oauth/login",
      params: { name: "linear", threadId: nativeThreadId },
    },
  },
  {
    type: "emit_inbound",
    label: "mcpServer/oauth/login",
    frame: { id: 4, result: { authorizationUrl } },
  },
  {
    type: "emit_inbound",
    label: "mcpServer/oauthLogin/completed",
    frame: {
      method: "mcpServer/oauthLogin/completed",
      params: { name: "linear", threadId: nativeThreadId, success: true },
    },
  },
];

const layer = Layer.mergeAll(
  IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layerSecureRandom)),
  ServerSettings.layerTest().pipe(Layer.orDie),
  McpProviderSessions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
);

describe("CodexAdapter MCP sign-in without a pasted address", () => {
  it.effect("finishes once Codex reports its own callback page was reached", () =>
    Effect.gen(function* () {
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "codex-mcp-sign-in-browser",
          entries: signInEntries(),
        }),
      );
      const mcpSignIn = harness.runtime.mcpSignIn!;
      const input = { providerThread: harness.providerThread, server: "linear" };
      assert.deepEqual(yield* mcpSignIn.start(input), { authorizationUrl });
      yield* mcpSignIn.complete({ ...input, callbackUrl: undefined });
    }).pipe(Effect.provide(layer)),
  );
});
