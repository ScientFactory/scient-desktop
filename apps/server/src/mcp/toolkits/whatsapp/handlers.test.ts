import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type WhatsAppStatus,
  WhatsAppToolError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import { WhatsAppService } from "../../../scient/whatsapp/WhatsAppService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { summarizeStatus } from "./handlers.ts";

const threadId = ThreadId.make("thread-whatsapp-test");
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const calls: Array<{ readonly operation: string; readonly input: unknown }> = [];
const layerWhatsAppMock = Layer.mock(WhatsAppService)({
  sendText: (input) => {
    calls.push({ operation: "sendText", input });
    return Effect.fail(
      new WhatsAppToolError({
        code: "first-message-from-phone",
        message: "Send the first message to this person from your phone.",
      }),
    );
  },
  sendFile: (input) => {
    calls.push({ operation: "sendFile", input });
    return Effect.succeed({ messageId: "F1", to: "972501234567@s.whatsapp.net" });
  },
});

const layerTest = McpHttpServer.layerWhatsAppToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provideMerge(layerWhatsAppMock),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-whatsapp-test-" })),
  Layer.provide(NodeServices.layer),
);

const here = EnvironmentId.make("environment-whatsapp-test");
const box = EnvironmentId.make("environment-box");

const threadScope = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: here,
  requestNamespace: "provider-session-whatsapp-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-whatsapp-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(capabilities),
  issuedAt: 1,
});

const callAs = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const call = (
  name: string,
  args: Record<string, unknown>,
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability> = ["whatsapp"],
) => callAs(threadScope(capabilities), name, args);

it.effect("refuses every WhatsApp tool without the whatsapp grant", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const read = yield* call("whatsapp_chats", {}, ["orchestration"]);
    const send = yield* call("whatsapp_send", { to: "+972501234567", text: "hi" }, [
      "orchestration",
    ]);
    expect(read.isError).toBe(true);
    expect(send.isError).toBe(true);
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sends to one recipient only", () =>
  Effect.gen(function* () {
    calls.length = 0;
    for (const to of ["Dana Levi", "+972501234567, +972507654321"]) {
      const refused = yield* call("whatsapp_send", { to, text: "hi" }).pipe(Effect.flip);
      expect(refused).toBeInstanceOf(McpSchema.InvalidParams);
    }
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sends one file with its caption, and refuses a send with neither", () =>
  Effect.gen(function* () {
    calls.length = 0;
    yield* call("whatsapp_send", {
      to: "+972501234567",
      file: "/Users/me/outbox/chart.png",
      text: "The chart",
      asDocument: true,
    });
    yield* call("whatsapp_send", { to: "+972501234567" });
    expect(calls).toEqual([
      {
        operation: "sendFile",
        input: {
          to: "+972501234567",
          path: "/Users/me/outbox/chart.png",
          caption: "The chart",
          replyTo: undefined,
          asDocument: true,
        },
      },
    ]);
  }).pipe(Effect.provide(layerTest)),
);

const layerRestricted = McpHttpServer.layerWhatsAppToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(
    Layer.effect(
      ThreadManagement.ThreadManagementService,
      Effect.map(ThreadManagement.ThreadManagementService, (real) =>
        ThreadManagement.ThreadManagementService.of({
          ...real,
          getThreadShell: (id) =>
            Effect.succeed(
              McpToolAccessTestkit.liveThreadShell(id, { runtimeMode: "approval-required" }),
            ),
        }),
      ),
    ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer)),
  ),
  Layer.provideMerge(layerWhatsAppMock),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-whatsapp-test-" })),
  Layer.provide(NodeServices.layer),
);

it.effect("sends a file only for a conversation with full access", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const refused = yield* call("whatsapp_send", {
      to: "+972501234567",
      file: "/Users/me/.ssh/id_ed25519",
    });
    yield* call("whatsapp_send", { to: "+972501234567", text: "hi" });
    expect(JSON.stringify(refused)).toContain("full access");
    expect(calls.map((c) => c.operation)).toEqual(["sendText"]);
  }).pipe(Effect.provide(layerRestricted)),
);

const forwarded: Array<{ readonly tool: string; readonly environmentId: string }> = [];
// Stands in for the linked machine, which checks its link's own `whatsapp` grant.
const layerLinked = McpHttpServer.layerWhatsAppToolkit.pipe(
  Layer.provide(
    Layer.mock(PeerForwarding.PeerForwarding)({
      call: (_scope, tool, environmentId) =>
        Effect.sync(() => {
          forwarded.push({ tool: tool.name, environmentId });
          return (
            tool.name === "whatsapp_send"
              ? { messageId: "message-box", to: "972501234567@s.whatsapp.net" }
              : { chats: [] }
          ) as never;
        }),
    }),
  ),
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provideMerge(layerWhatsAppMock),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-whatsapp-linked-" })),
  Layer.provide(NodeServices.layer),
);

it.effect("sends a call naming a linked machine there, for a caller with the grant here", () =>
  Effect.gen(function* () {
    calls.length = 0;
    forwarded.length = 0;
    const read = yield* call("whatsapp_chats", { environmentId: box });
    const send = yield* call("whatsapp_send", {
      environmentId: box,
      to: "+972501234567",
      text: "hi",
    });
    expect(read.isError).toBe(false);
    expect(send.isError).toBe(false);
    expect(forwarded).toEqual([
      { tool: "whatsapp_chats", environmentId: box },
      { tool: "whatsapp_send", environmentId: box },
    ]);
    expect(calls).toEqual([]);
  }).pipe(Effect.provide(layerLinked)),
);

it.effect("keeps a linked machine's WhatsApp from a caller without the grant here", () =>
  Effect.gen(function* () {
    forwarded.length = 0;
    const outside: McpInvocationContext.McpInvocationScope = {
      ...threadScope(["orchestration", "worktree", "pull-requests"]),
      requestNamespace: "client:outside",
      thread: undefined,
      client: { sessionId: "outside", label: "Outside agent", access: "full-access" },
    };
    for (const scope of [outside, threadScope(["orchestration"])]) {
      const read = yield* callAs(scope, "whatsapp_status", { environmentId: box });
      const send = yield* callAs(scope, "whatsapp_send", {
        environmentId: box,
        to: "+972501234567",
        text: "hi",
      });
      expect(read.isError).toBe(true);
      expect(send.isError).toBe(true);
    }
    expect(forwarded).toEqual([]);
  }).pipe(Effect.provide(layerLinked)),
);

const status = (state: WhatsAppStatus["state"]): WhatsAppStatus => ({
  state,
  deviceName: "Test Mac",
  platformSupported: true,
});

it("never gives the agent the QR code, and states when a restriction ends", () => {
  const linking = summarizeStatus(status({ _tag: "AwaitingScan", qr: "2@secret", issuedAt: 1 }));
  expect(JSON.stringify(linking)).not.toContain("2@secret");
  expect(linking).toMatchObject({ linked: false, state: "awaiting-scan" });

  expect(
    summarizeStatus(status({ _tag: "Restricted", until: Date.UTC(2026, 11, 1, 9, 30) })),
  ).toMatchObject({ state: "restricted", restrictedUntil: "2026-12-01T09:30:00.000Z" });

  expect(summarizeStatus(status({ _tag: "Unlinked" })).next).toContain(
    "Settings → Extensions → WhatsApp",
  );
});
