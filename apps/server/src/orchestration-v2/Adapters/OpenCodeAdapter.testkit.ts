import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import type { OpencodeClient, PermissionRuleset } from "@opencode-ai/sdk/v2";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderReplayEntry,
  type ProviderReplayTranscript,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Duration from "effect/Duration";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  makeOpenCodeAdapterV2Driver,
  openCodeChildPermissionRules,
  openCodePermissionRules,
} from "@t3tools/provider-opencode/server";
import { OpenCodeDriver } from "@t3tools/provider-opencode/server/driver";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { ProviderAdapterDriverCreateError } from "@t3tools/provider-core/server/adapterDriver";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { type OrchestratorV2ProviderReplayHarness } from "../../../testkit/ProviderReplayHarness.ts";
import {
  OPENCODE_DEFAULT_INSTANCE_ID,
  OPENCODE_PROVIDER,
  OPENCODE_SDK_PROTOCOL,
} from "@t3tools/provider-opencode/testing";
import {
  buildOpenCodeRuntimeGuidance,
  mapOpenCodeTurnStartError,
} from "../../provider/OpenCodeDriverComposition.ts";
import { buildScientOrchestrationSystemPrompt } from "../../provider/ScientProviderInstructions.ts";
import { buildScientRuntimeInstructions } from "../../provider/ScientRuntimeInstructions.ts";

const OPENCODE_SDK_REPLAY_PROTOCOL = OPENCODE_SDK_PROTOCOL;

const OpenCodeSdkReplayTranscript = Schema.Struct({
  provider: Schema.Literal(OPENCODE_PROVIDER),
  protocol: Schema.Literal(OPENCODE_SDK_REPLAY_PROTOCOL),
  version: Schema.String,
  scenario: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  entries: Schema.Array(ProviderReplayEntry),
});
export type OpenCodeSdkReplayTranscript = typeof OpenCodeSdkReplayTranscript.Type;
const decodeOpenCodeSdkReplayTranscript = Schema.decodeUnknownEffect(OpenCodeSdkReplayTranscript);

export class OpenCodeReplayTranscriptDecodeError extends Schema.TaggedError<OpenCodeReplayTranscriptDecodeError>()(
  "OpenCodeReplayTranscriptDecodeError",
  {
    driver: Schema.optional(Schema.String),
    protocol: Schema.optional(Schema.String),
    scenario: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode OpenCode replay transcript for scenario ${this.scenario ?? "<unknown>"}.`;
  }
}

export class OpenCodeReplayMismatchError extends Schema.TaggedError<OpenCodeReplayMismatchError>()(
  "OpenCodeReplayMismatchError",
  {
    scenario: Schema.String,
    cursor: Schema.Number,
    expected: Schema.Unknown,
    actual: Schema.Unknown,
  },
) {
  override get message(): string {
    return `OpenCode replay frame mismatch at cursor ${this.cursor} in scenario ${this.scenario}.`;
  }
}

export class OpenCodeReplayIncompleteError extends Schema.TaggedError<OpenCodeReplayIncompleteError>()(
  "OpenCodeReplayIncompleteError",
  {
    scenario: Schema.String,
    cursor: Schema.Number,
    remaining: Schema.Number,
  },
) {
  override get message(): string {
    return `OpenCode replay ended with ${this.remaining} unconsumed entries in scenario ${this.scenario}.`;
  }
}

export const OpenCodeReplayError = Schema.Union([
  OpenCodeReplayTranscriptDecodeError,
  OpenCodeReplayMismatchError,
  OpenCodeReplayIncompleteError,
]);
export type OpenCodeReplayError = typeof OpenCodeReplayError.Type;
export const OpenCodeOrchestratorReplayHarnessError = Schema.Union([
  OpenCodeReplayError,
  ProviderAdapterDriverCreateError,
]);
export type OpenCodeOrchestratorReplayHarnessError =
  typeof OpenCodeOrchestratorReplayHarnessError.Type;

function replayValueMatches(expected: unknown, actual: unknown): boolean {
  if (expected === "<any>" || expected === "<workspace>") return true;
  if (expected === "<string>") return typeof actual === "string" && actual.length > 0;
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      expected.length === actual.length &&
      expected.every((entry, index) => replayValueMatches(entry, actual[index]))
    );
  }
  if (typeof expected === "object" && expected !== null) {
    if (typeof actual !== "object" || actual === null) return false;
    return Object.entries(expected).every(([key, value]) =>
      replayValueMatches(value, (actual as Record<string, unknown>)[key]),
    );
  }
  return Object.is(expected, actual);
}

function frameRecord(frame: unknown): Record<string, unknown> | null {
  return typeof frame === "object" && frame !== null ? (frame as Record<string, unknown>) : null;
}

/** The recorded peer predates permission readback. Add explicit synthetic frames from the
 * scenario's declared policy before each prompt and after each wake (an owned session busy
 * again after idle), and read each recorded subagent write back as the peer reported it.
 */
export function materializeOpenCodeReplayPermissions(
  transcript: ProviderReplayTranscript,
  runtimePolicy: ProviderAdapterRuntimePolicy,
): ProviderReplayTranscript {
  const permission = openCodePermissionRules(runtimePolicy);
  const sessions = new Map<string, Record<string, unknown>>();
  const settled = new Set<string>();
  const entries: ProviderReplayEntry[] = [];
  const confirmation = (label: string, sessionId: string, nativeSession: object) => {
    const confirmed = { ...nativeSession, permission };
    return [
      {
        type: "expect_outbound",
        label: `${label}.update`,
        frame: { type: "session.update", input: { sessionID: sessionId, permission } },
      },
      {
        type: "emit_inbound",
        label: `${label}.update.response`,
        frame: { type: "sdk.response", operation: "session.update", data: confirmed },
      },
      {
        type: "expect_outbound",
        label: `${label}.get`,
        frame: { type: "session.get", input: { sessionID: sessionId } },
      },
      {
        type: "emit_inbound",
        label: `${label}.get.response`,
        frame: { type: "sdk.response", operation: "session.get", data: confirmed },
      },
    ] satisfies ReadonlyArray<ProviderReplayEntry>;
  };
  for (const entry of transcript.entries) {
    const frame = entry.type === "runtime_exit" ? null : frameRecord(entry.frame);
    const data = frameRecord(frame?.data);
    if (
      entry.type === "emit_inbound" &&
      frame?.type === "sdk.response" &&
      data !== null &&
      typeof data.id === "string" &&
      ["session.create", "session.get", "session.fork"].includes(String(frame.operation))
    ) {
      sessions.set(data.id, data);
    }
    if (entry.type === "expect_outbound" && frame?.type === "session.promptAsync") {
      const input = frameRecord(frame.input);
      const sessionId = input?.sessionID;
      const nativeSession = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
      if (nativeSession === undefined) {
        throw new Error(
          "Recorded OpenCode prompt has no owned session metadata for permission confirmation.",
        );
      }
      settled.delete(sessionId as string);
      entries.push(
        ...confirmation(
          `${entry.label ?? "prompt"}.synthetic-permission`,
          sessionId as string,
          nativeSession,
        ),
      );
    }
    entries.push(entry);
    // A recorded subagent rule write is read back with the rules the declared policy gives
    // that child, from the child rules recorded before the write.
    if (
      entry.type === "emit_inbound" &&
      frame?.type === "sdk.response" &&
      frame.operation === "session.update" &&
      data !== null &&
      typeof data.id === "string"
    ) {
      const recorded = sessions.get(data.id);
      const childPermission = openCodeChildPermissionRules(
        permission,
        Array.isArray(recorded?.permission) ? (recorded.permission as PermissionRuleset) : [],
      );
      const label = `${entry.label ?? "session.update"}.synthetic-readback`;
      entries.push(
        {
          type: "expect_outbound",
          label,
          frame: { type: "session.get", input: { sessionID: data.id } },
        },
        {
          type: "emit_inbound",
          label: `${label}.response`,
          frame: {
            type: "sdk.response",
            operation: "session.get",
            data: { ...recorded, id: data.id, permission: childPermission },
          },
        },
      );
    }
    const event = frame?.type === "sdk.event" ? frameRecord(frame.event) : null;
    const properties = frameRecord(event?.properties);
    const statusSession = properties?.sessionID;
    if (
      entry.type === "emit_inbound" &&
      event?.type === "session.status" &&
      typeof statusSession === "string" &&
      sessions.has(statusSession)
    ) {
      const status = frameRecord(properties?.status)?.type;
      if (status === "idle") settled.add(statusSession);
      else if (status === "busy" && settled.delete(statusSession)) {
        entries.push(
          ...confirmation(
            `${entry.label ?? "wake"}.synthetic-permission`,
            statusSession,
            sessions.get(statusSession)!,
          ),
        );
      }
    }
  }
  return {
    ...transcript,
    entries,
    metadata: {
      ...transcript.metadata,
      alignmentPermissionAdaptation:
        "Synthetic per-turn update/get frames use explicit scenario policy; recorded prompts/native events retained.",
    },
  };
}

function materializeMessageIds(value: unknown, messageIds: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => materializeMessageIds(entry, messageIds));
  const record = frameRecord(value);
  if (record === null) return value;
  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [
      key,
      typeof entry === "string" &&
      (key === "id" ||
        key === "messageID" ||
        key === "parentID" ||
        key === "inboxID" ||
        key === "before")
        ? (messageIds.get(entry) ?? entry)
        : materializeMessageIds(entry, messageIds),
    ]),
  );
}

export class OpenCodeReplayController {
  private cursor = 0;
  exited = false;
  exits = 0;

  get finished(): boolean {
    return this.cursor >= this.transcript.entries.length;
  }
  private readonly waiters = new Set<() => void>();
  private failure: unknown = null;
  private readonly transcript: ProviderReplayTranscript;
  private messageIds = new Map<string, string>();

  constructor(transcript: ProviderReplayTranscript) {
    this.transcript = transcript;
  }

  async expectOutbound(
    actual: unknown,
    options?: { readonly waitForInbound?: boolean },
  ): Promise<void> {
    try {
      if (options?.waitForInbound === true) {
        while (this.transcript.entries[this.cursor]?.type === "emit_inbound") {
          this.throwFailure();
          await this.changed();
        }
        this.throwFailure();
      }
      const entry = this.transcript.entries[this.cursor];
      const expectedFrame = entry?.type === "expect_outbound" ? frameRecord(entry.frame) : null;
      const actualFrame = frameRecord(actual);
      const messageIds = new Map(this.messageIds);
      let conflictingMessageId = false;
      const idKey = expectedFrame?.type === "session.promptAsync" ? "messageID" : "id";
      if (
        (expectedFrame?.type === "session.promptAsync" ||
          expectedFrame?.type === "session.prompt") &&
        actualFrame?.type === expectedFrame.type
      ) {
        const recordedId = frameRecord(expectedFrame.input)?.[idKey];
        const actualId = frameRecord(actualFrame.input)?.[idKey];
        if (
          typeof recordedId === "string" &&
          typeof actualId === "string" &&
          recordedId !== "<any>" &&
          recordedId !== "<workspace>" &&
          !messageIds.has(recordedId)
        ) {
          conflictingMessageId = [...messageIds.values()].includes(actualId);
          if (!conflictingMessageId) messageIds.set(recordedId, actualId);
        }
      }
      const expected =
        entry?.type === "expect_outbound"
          ? materializeMessageIds(entry.frame, messageIds)
          : (entry ?? null);
      if (
        conflictingMessageId ||
        entry?.type !== "expect_outbound" ||
        !replayValueMatches(expected, actual)
      ) {
        throw new OpenCodeReplayMismatchError({
          scenario: this.transcript.scenario,
          cursor: this.cursor,
          expected,
          actual,
        });
      }
      this.messageIds = messageIds;
      this.advance();
    } catch (cause) {
      this.fail(cause);
      throw cause;
    }
  }

  async response(operation: string): Promise<unknown> {
    while (true) {
      this.throwFailure();
      const entry = this.transcript.entries[this.cursor];
      if (entry?.type === "emit_inbound") {
        const frame = frameRecord(entry.frame);
        if (frame?.type === "sdk.response" && frame.operation === operation) {
          if (entry.afterMs !== undefined && entry.afterMs > 0) {
            await Effect.runPromise(Effect.sleep(Duration.millis(entry.afterMs)));
          }
          const data = materializeMessageIds(frame.data, this.messageIds);
          this.advance();
          return data;
        }
      }
      if (entry?.type === "runtime_exit") {
        const mismatch = new OpenCodeReplayMismatchError({
          scenario: this.transcript.scenario,
          cursor: this.cursor,
          expected: { type: "sdk.response", operation },
          actual: entry,
        });
        this.fail(mismatch);
        throw mismatch;
      }
      await this.changed();
    }
  }

  async untilEventsDelivered(): Promise<void> {
    while (true) {
      this.throwFailure();
      const entry = this.transcript.entries[this.cursor];
      if (entry?.type !== "emit_inbound" || frameRecord(entry.frame)?.type !== "sdk.event") return;
      await this.changed();
    }
  }

  /** Waits for events and responses to be consumed so concurrent HTTP requests cannot match earlier answers. */
  async untilInboundDelivered(): Promise<void> {
    while (true) {
      this.throwFailure();
      if (this.transcript.entries[this.cursor]?.type !== "emit_inbound") return;
      await this.changed();
    }
  }

  async *events(
    signal?: AbortSignal,
    beforeEmit?: (label: string | undefined) => Promise<void>,
  ): AsyncIterable<unknown> {
    while (true) {
      if (signal?.aborted === true) return;
      this.throwFailure();
      const entry = this.transcript.entries[this.cursor];
      if (entry?.type === "emit_inbound") {
        const frame = frameRecord(entry.frame);
        if (frame?.type === "sdk.event") {
          if (beforeEmit !== undefined) await beforeEmit(entry.label);
          if (entry.afterMs !== undefined && entry.afterMs > 0) {
            await Effect.runPromise(Effect.sleep(Duration.millis(entry.afterMs)));
          }
          const event = materializeMessageIds(frame.event, this.messageIds);
          this.advance();
          yield event;
          continue;
        }
      }
      if (entry?.type === "runtime_exit") {
        this.advance();
        if (entry.status === "success") {
          this.exited = true;
          this.exits += 1;
          return;
        }
        const mismatch = new OpenCodeReplayMismatchError({
          scenario: this.transcript.scenario,
          cursor: this.cursor - 1,
          expected: { status: "success" },
          actual: entry,
        });
        this.fail(mismatch);
        throw mismatch;
      }
      await this.changed(signal);
    }
  }

  assertComplete(): void {
    while (this.transcript.entries[this.cursor]?.type === "runtime_exit") {
      const exit = this.transcript.entries[this.cursor];
      if (exit?.type !== "runtime_exit" || exit.status !== "success") break;
      this.cursor += 1;
    }
    this.throwFailure();
    if (this.cursor !== this.transcript.entries.length) {
      throw new OpenCodeReplayIncompleteError({
        scenario: this.transcript.scenario,
        cursor: this.cursor,
        remaining: this.transcript.entries.length - this.cursor,
      });
    }
  }

  private advance(): void {
    this.cursor += 1;
    for (const waiter of this.waiters) waiter();
    this.waiters.clear();
  }

  private fail(cause: unknown): void {
    this.failure = cause;
    for (const waiter of this.waiters) waiter();
    this.waiters.clear();
  }

  private throwFailure(): void {
    if (this.failure !== null) throw this.failure;
  }

  private changed(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", done);
        this.waiters.delete(done);
        resolve();
      };
      this.waiters.add(done);
      signal?.addEventListener("abort", done, { once: true });
      if (signal?.aborted === true) done();
    });
  }
}

function makeReplayClient(controller: OpenCodeReplayController): OpencodeClient {
  const request = async (operation: string, input: unknown) => {
    await controller.expectOutbound({ type: operation, input });
    return { data: await controller.response(operation) };
  };
  return {
    event: {
      subscribe: async (_input?: unknown, options?: { readonly signal?: AbortSignal }) => {
        await controller.expectOutbound({ type: "event.subscribe" });
        return { stream: controller.events(options?.signal) };
      },
    },
    session: {
      create: (input: unknown) => request("session.create", input),
      get: (input: unknown) => request("session.get", input),
      children: (input: unknown) => request("session.children", input),
      update: (input: unknown) => request("session.update", input),
      messages: (input: unknown) => request("session.messages", input),
      promptAsync: (input: unknown) => request("session.promptAsync", input),
      abort: (input: unknown) => request("session.abort", input),
      revert: (input: unknown) => request("session.revert", input),
      unrevert: (input: unknown) => request("session.unrevert", input),
      fork: (input: unknown) => request("session.fork", input),
    },
    permission: {
      reply: (input: unknown) => request("permission.reply", input),
    },
    question: {
      reply: (input: unknown) => request("question.reply", input),
    },
    mcp: {
      status: () => request("mcp.status", {}),
      add: (input: unknown) => request("mcp.add", input),
    },
  } as unknown as OpencodeClient;
}

function layerOpenCodeReplayRuntime(transcript: OpenCodeSdkReplayTranscript) {
  return Layer.effect(
    OpenCodeRuntime.OpenCodeRuntime,
    Effect.gen(function* () {
      const controller = new OpenCodeReplayController(transcript);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          controller.assertComplete();
        }),
      );
      const client = makeReplayClient(controller);
      return OpenCodeRuntime.OpenCodeRuntime.of({
        startOpenCodeServerProcess: () =>
          Effect.fail(
            new OpenCodeRuntime.OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: "OpenCode replay uses an external in-memory SDK boundary.",
            }),
          ),
        connectToOpenCodeServer: () =>
          Effect.succeed({
            url: "replay://opencode",
            version: "0.0.0-replay",
            exitCode: null,
            external: true,
          }),
        runOpenCodeCommand: () =>
          Effect.fail(
            new OpenCodeRuntime.OpenCodeRuntimeError({
              operation: "runOpenCodeCommand",
              detail: "OpenCode replay does not execute commands.",
            }),
          ),
        createOpenCodeSdkClient: () => Effect.succeed(client),
        loadOpenCodeInventory: () =>
          Effect.fail(
            new OpenCodeRuntime.OpenCodeRuntimeError({
              operation: "loadOpenCodeInventory",
              detail: "OpenCode replay does not load inventory.",
            }),
          ),
        loadOpenCodeSkills: () =>
          Effect.fail(
            new OpenCodeRuntime.OpenCodeRuntimeError({
              operation: "loadOpenCodeSkills",
              detail: "OpenCode replay does not load skills.",
            }),
          ),
      } satisfies OpenCodeRuntime.OpenCodeRuntime["Service"]);
    }),
  );
}

function layerOpenCodeProviderAdapterRegistryReplay(transcript: OpenCodeSdkReplayTranscript) {
  // SCIENT-FORK:START opencode replay registry uses the Scient runtime guidance and instructions
  const OpenCodeAdapterDriver = makeOpenCodeAdapterV2Driver({
    runtimeGuidance: buildOpenCodeRuntimeGuidance,
    orchestrationSystemPrompt: buildScientOrchestrationSystemPrompt,
    runtimeInstructions: buildScientRuntimeInstructions,
    mapTurnStartError: mapOpenCodeTurnStartError,
  });
  // SCIENT-FORK:END
  return ProviderAdapterRegistry.layerFromAdaptersEffect(
    OpenCodeAdapterDriver.create({
      instanceId: OPENCODE_DEFAULT_INSTANCE_ID,
      environment: [],
      displayName: undefined,
      enabled: true,
      config: { ...OpenCodeDriver.defaultConfig(), serverUrl: "replay://opencode" },
    }).pipe(Effect.map((adapter) => [adapter])),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerOpenCodeReplayRuntime(transcript),
        TestProviderHost.layer(),
        IdAllocator.layer,
        Layer.succeed(
          ProviderEventLoggers.ProviderEventLoggers,
          ProviderEventLoggers.NoOpProviderEventLoggers,
        ),
      ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    ),
  );
}

function transcriptMetadata(transcript: ProviderReplayTranscript) {
  return {
    provider: transcript.provider,
    protocol: transcript.protocol,
    scenario: transcript.scenario,
  };
}

export const OpenCodeOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  OpenCodeSdkReplayTranscript,
  OpenCodeOrchestratorReplayHarnessError
> = {
  driver: OPENCODE_PROVIDER,
  decodeTranscript: (transcript) =>
    decodeOpenCodeSdkReplayTranscript(transcript).pipe(
      Effect.mapError(
        (cause) =>
          new OpenCodeReplayTranscriptDecodeError({
            ...transcriptMetadata(transcript),
            cause,
          }),
      ),
    ),
  makeProviderAdapterRegistryLayer: layerOpenCodeProviderAdapterRegistryReplay,
};
