import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";

import {
  COPILOT_TEST_LAYER,
  FakeCopilotRuntime,
  makeFakeCopilotAdapter,
} from "./fakeCopilotSdk.ts";

const THREAD_ID = ThreadId.make("thread:copilot-mcp");

describe("CopilotAdapter (Scient)", () => {
  it.layer(COPILOT_TEST_LAYER)((it) => {
    it.effect.each([
      { configureMcp: true, servers: ["notes", "scient"] },
      // A session opened without host MCP must not pick up the thread's credential.
      { configureMcp: false, servers: [] },
    ])("gives Copilot Scient's tools and connectors: $configureMcp", ({ configureMcp, servers }) =>
      Effect.scoped(
        Effect.gen(function* () {
          yield* (yield* McpProviderSessions).set({
            environmentId: EnvironmentId.make("environment"),
            threadId: THREAD_ID,
            providerSessionId: "credential",
            providerInstanceId: ProviderInstanceId.make("copilot-test"),
            endpoint: "http://127.0.0.1:1/mcp",
            authorizationHeader: "Bearer thread",
            capabilities: new Set(),
            connectors: [
              {
                connectorId: "connector:notes",
                serverName: "notes",
                displayName: "Notes",
                url: "http://127.0.0.1:1/mcp/connectors/notes",
              },
            ],
          });
          const copilot = new FakeCopilotRuntime();
          const adapter = yield* makeFakeCopilotAdapter(copilot);
          const harness = yield* AdapterHarness.open(
            {
              ...adapter,
              openSession: (input) => adapter.openSession({ ...input, configureMcp }),
            },
            { cwd: "/work/project", model: "auto", threadId: THREAD_ID },
          );
          yield* (yield* harness.ensureThread()).turn("Hello");
          const delivered = copilot.session.options.mcp?.servers ?? {};
          assert.sameMembers(Object.keys(delivered), servers);
          for (const server of Object.values(delivered)) {
            assert.deepInclude(server, { headers: { Authorization: "Bearer thread" } });
          }
        }),
      ),
    );
  });
});
