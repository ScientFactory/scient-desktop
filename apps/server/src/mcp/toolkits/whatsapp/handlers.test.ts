import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type WhatsAppStatus, WhatsAppToolError } from "@t3tools/contracts/scient/whatsapp";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as ServerConfig from "../../../config.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import { WhatsAppService } from "../../../scient/whatsapp/WhatsAppService.ts";
import { WhatsAppTalk } from "../../../scient/whatsapp/WhatsAppTalk.ts";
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
const scientAccount = {
  status: Effect.succeed({
    state: { _tag: "Linked", account: "+222", connection: "connected" },
    deviceName: "x",
    platformSupported: true,
  }),
  sendText: (input: unknown) => {
    calls.push({ operation: "scient", input });
    return Effect.succeed({ messageId: "S", to: "77@lid" });
  },
} as unknown as NonNullable<WhatsAppService["Service"]["scient"]>;
const layerWhatsAppMock = Layer.mock(WhatsAppService)({
  scient: scientAccount,
  status: Effect.succeed({
    state: { _tag: "Linked", account: "+111", connection: "connected" },
    deviceName: "x",
    platformSupported: true,
  }),
  forward: (input) => {
    calls.push({ operation: "forward", input });
    return Effect.succeed({ messageId: "F", to: input.to });
  },
  changeChat: (input) => {
    calls.push({ operation: "changeChat", input });
    return Effect.succeed({ chat: input.chat, action: input.action });
  },
  history: (chat) => {
    calls.push({ operation: "history", input: chat });
    return Effect.succeed({ chat, received: false });
  },
  act: (input) => {
    calls.push({ operation: input.kind, input });
    return Effect.succeed({ messageId: "M", to: input.chat });
  },
  deleteForEveryone: (input) => {
    calls.push({ operation: "delete", input });
    return Effect.succeed({ messageId: "D", to: input.chat });
  },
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
    return /missing|lost/u.test(input.path)
      ? Effect.fail(
          new WhatsAppToolError({
            code: input.path.includes("lost") ? "send-uncertain" : "invalid-input",
            message: "Can't read it.",
          }),
        )
      : Effect.succeed({
          messageId: `F${calls.length}`,
          to: "972501234567@s.whatsapp.net",
        });
  },
});

const layerTalkMock = Layer.mock(WhatsAppTalk)({
  command: (input, caller) => {
    calls.push({ operation: caller ?? "", input });
    return Effect.succeed({
      enabled: true,
      notify: true,
      chats: [],
      threads: [
        {
          id: ThreadId.make("t"),
          title: "Notes",
          project: "Thesis",
          projectId: ProjectId.make("p"),
          agent: "a",
          permissions: "Full access",
        },
      ],
      conversations: [
        {
          chat: "123456789@g.us",
          name: "Lab",
          kind: "group",
          threadId: ThreadId.make("t"),
          linked: true,
          people: [{ jid: "77@lid", name: "Dana" }],
        },
      ],
    });
  },
});

const layerTest = McpHttpServer.layerWhatsAppToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provideMerge(Layer.merge(layerWhatsAppMock, layerTalkMock)),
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
  from: McpSchema.McpServerClient["Service"] = client,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(McpSchema.McpServerClient, from),
      Effect.provideService(
        McpSchema.McpRequestContext,
        McpSchema.McpRequestContext.of({
          clientId: from.clientId,
          protocolVersion: from.protocolVersion,
          clientCapabilities: from.clientCapabilities,
        }),
      ),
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

const target = { chat: "123456789@g.us", id: "A" };
const actions = {
  whatsapp_react: { ...target, emoji: "👍" },
  whatsapp_vote: { ...target, options: ["A"] },
  whatsapp_create_poll: { chat: target.chat, question: "Where?", options: ["A", "B"] },
  whatsapp_edit: { ...target, text: "updated" },
  whatsapp_delete: target,
  whatsapp_forward: { ...target, to: "123456789@s.whatsapp.net" },
  whatsapp_chat_state: { chat: target.chat, action: "pin" },
  whatsapp_pin: { ...target, for: "7d" },
  whatsapp_history: { chat: target.chat },
};

it.effect(
  "routes exact targets, preserves empty reaction removal and never turns a voice request into text",
  () =>
    Effect.gen(function* () {
      calls.length = 0;
      for (const [name, params] of Object.entries({
        ...actions,
        whatsapp_react: { ...target, emoji: "" },
      })) {
        expect((yield* call(name, params)).isError, name).toBe(false);
      }
      expect(
        (yield* call("whatsapp_send", { to: target.chat, voiceNote: true, text: "hi" })).isError,
      ).toBe(true);
      yield* call("whatsapp_send", { to: target.chat, file: "/tmp/audio.ogg", voiceNote: true });
      expect(calls).toMatchObject([
        { operation: "react", input: { ...target, emoji: "" } },
        { operation: "vote", input: actions.whatsapp_vote },
        { operation: "poll", input: actions.whatsapp_create_poll },
        { operation: "edit", input: actions.whatsapp_edit },
        { operation: "delete", input: target },
        { operation: "forward", input: actions.whatsapp_forward },
        { operation: "changeChat", input: actions.whatsapp_chat_state },
        { operation: "pin", input: actions.whatsapp_pin },
        { operation: "history", input: target.chat },
        { operation: "sendFile", input: { path: "/tmp/audio.ogg", voiceNote: true } },
      ]);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("connects this thread by default and changes only the settings it was given", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const chat = target.chat;
    const list = yield* call("whatsapp_connection", { action: "list" });
    expect(list.structuredContent).toEqual({
      enabled: true,
      connections: [
        {
          chat,
          name: "Lab",
          threadId: "t",
          thread: "Notes (Thesis)",
          connected: true,
          answers: "mention",
          people: ["77@lid"],
        },
      ],
    });
    yield* call("whatsapp_connection", { action: "connect", chat });
    yield* call("whatsapp_connection", { action: "update", chat, answers: "always", people: [] });
    yield* call("whatsapp_connection", { action: "update", chat, follow: true });
    yield* call("whatsapp_connection", { action: "disconnect", chat });
    expect((yield* call("whatsapp_connection", { action: "connect" })).isError).toBe(true);
    expect(calls.map((c) => c.input)).toEqual([
      { action: "inspect" },
      { action: "connect", chat, threadId },
      { action: "chat", chat, answers: "always", people: [] },
      { action: "chat", chat, watch: threadId },
      { action: "disconnect", chat },
    ]);
    // The bridge learns which thread asks, to refuse someone else's request.
    expect(calls.every((c) => c.operation === threadId)).toBe(true);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("sends a location or a contact card alone, and tags people only in a text", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const to = target.chat;
    const location = { latitude: 32.1, longitude: 34.8, name: "Lab" };
    const contact = { name: "Dana", phones: ["+972501234567"] };
    yield* call("whatsapp_send", { to, location });
    yield* call("whatsapp_send", { to, contact });
    yield* call("whatsapp_send", { to, text: "@77 hi", mentions: ["77@lid"] });
    for (const mixed of [
      { location, text: "here" },
      { location, contact },
      { file: "/a.png", text: "@77", mentions: ["77@lid"] },
      { sticker: true, text: "hi" },
    ])
      expect((yield* call("whatsapp_send", { to, ...mixed })).isError).toBe(true);
    expect(calls).toMatchObject([
      { operation: "location", input: { chat: to, ...location } },
      { operation: "contact", input: { chat: to, ...contact } },
      { operation: "sendText", input: { to, text: "@77 hi", mentions: ["77@lid"] } },
    ]);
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

it.effect("sends from the user's number unless told to use Scient's", () =>
  Effect.gen(function* () {
    calls.length = 0;
    yield* call("whatsapp_send", { to: "77@lid", text: "hi" });
    const result = yield* call("whatsapp_send", { to: "77@lid", text: "hi", account: "scient" });
    expect(calls.map((c) => c.operation)).toEqual(["sendText", "scient"]);
    expect(result.structuredContent).toMatchObject({ messageId: "S", from: "+222" });
    expect((yield* call("whatsapp_status", {})).structuredContent).toMatchObject({
      account: "+111",
      scient: { account: "+222" },
    });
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

it.effect("sends several files in order and says which were left when one fails", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const result = yield* call("whatsapp_send", {
      to: "+972501234567",
      file: ["/a.png", "/b.png", "/missing.png", "/d.png"],
      text: "The charts",
      replyTo: "Q",
    });
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toEqual({
      messageId: "F1",
      to: "972501234567@s.whatsapp.net",
      messageIds: ["F1", "F2"],
      notSent: {
        files: ["/missing.png", "/d.png"],
        reason: "invalid-input: Can't read it.",
      },
    });
    // Only the first carries the caption and the quote, and nothing follows the failure.
    expect(calls.map((c) => c.input)).toMatchObject([
      { path: "/a.png", caption: "The charts", replyTo: "Q" },
      { path: "/b.png" },
      { path: "/missing.png" },
    ]);
    expect(calls[1]?.input).not.toHaveProperty("caption");
    // A file that may have arrived is never listed as left out.
    const lost = yield* call("whatsapp_send", {
      to: "+972501234567",
      file: ["/a.png", "/lost.png", "/d.png"],
    });
    expect(lost.structuredContent).toMatchObject({
      unconfirmed: "/lost.png",
      notSent: { files: ["/d.png"] },
    });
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
  Layer.provideMerge(Layer.merge(layerWhatsAppMock, layerTalkMock)),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-whatsapp-test-" })),
  Layer.provide(NodeServices.layer),
);

it.effect("asks before sending a file from a conversation below full access", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const file = "/Users/me/.ssh/id_ed25519";
    const send = { to: "+972501234567", file };
    // This client can't ask anyone, so nothing goes.
    const refused = yield* call("whatsapp_send", send);
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("can't ask the user");
    yield* call("whatsapp_send", { to: "+972501234567", text: "hi" });
    expect(calls.map((c) => c.operation)).toEqual(["sendText"]);

    calls.length = 0;
    const questions: string[] = [];
    const answered = (action: "accept" | "decline") =>
      callAs(
        threadScope(["whatsapp"]),
        "whatsapp_send",
        send,
        McpSchema.McpServerClient.of({
          ...client,
          clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
          getClient: Effect.succeed({
            listRoots: () => Effect.die("unused"),
            createMessage: () => Effect.die("unused"),
            elicit: (request) =>
              Effect.sync(() => {
                questions.push(request.message);
                return action === "accept"
                  ? { action: "accept" as const, content: {} }
                  : { action: "decline" as const };
              }),
          }),
        }),
      );
    expect((yield* answered("decline")).isError).toBe(true);
    expect(calls).toEqual([]);
    expect((yield* answered("accept")).isError).toBe(false);
    expect(calls).toMatchObject([{ operation: "sendFile", input: { path: file } }]);
    // The person sees the whole path and where it goes.
    expect(questions[0]).toContain(file);
    expect(questions[0]).toContain("+972501234567");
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
  Layer.provideMerge(Layer.merge(layerWhatsAppMock, layerTalkMock)),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-whatsapp-linked-" })),
  Layer.provide(NodeServices.layer),
);

it.effect("checks local and linked grants and denies every mutation to read-only clients", () =>
  Effect.gen(function* () {
    calls.length = 0;
    forwarded.length = 0;
    const scope = {
      ...threadScope(["whatsapp"]),
      thread: undefined,
      client: { sessionId: "readonly", label: "Reader", access: "read-only" as const },
    };
    for (const [name, params] of Object.entries(actions)) {
      expect((yield* callAs(scope, name, params)).isError, name).toBe(true);
      expect((yield* call(name, params, [])).isError, name).toBe(true);
      expect((yield* call(name, { ...params, environmentId: box }, [])).isError, name).toBe(true);
    }
    for (const name of ["whatsapp_attachment", "whatsapp_poll"])
      expect((yield* call(name, target, [])).isError, name).toBe(true);
    expect(calls).toEqual([]);
    expect(forwarded).toEqual([]);
  }).pipe(Effect.provide(layerLinked)),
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
