import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../../config.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { claudeTaskOutputRoot } from "./ClaudeTaskOutputTail.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import {
  makeReplayServerConfig,
  type OrchestratorV2ProviderReplayHarness,
} from "../../../testkit/ProviderReplayHarness.ts";
import type { ProviderReplayGate } from "@t3tools/provider-testing/replayGate";
import {
  ClaudeAgentSdkReplayTranscript,
  type ClaudeQueryOpenFrame,
  type ClaudeQueryRunner,
  replayQueryRunnerError,
  nativeSessionIdFor,
  ClaudeOrchestratorReplayHarnessError,
  ClaudeReplayTranscriptDecodeError,
  metadataFromTranscript,
} from "./ClaudeAdapter.replay-protocol.testkit.ts";
import { makeReplayQueryRunner } from "./ClaudeAdapter.replay-query.testkit.ts";

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});

// SCIENT-FORK:START — simulate the SDK's on-disk session for native fork replays.
const writeReplaySession = Effect.fnUntraced(function* (directory: string, sessionId: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.writeFileString(
    path.join(directory, `${sessionId}.jsonl`),
    `{"type":"user","message":{"role":"user","content":"replay"},"sessionId":"${sessionId}"}\n`,
    { flag: "wx" },
  );
});
// SCIENT-FORK:END

function replayQueryRunnerService(
  transcript: ClaudeAgentSdkReplayTranscript,
  queryRunner: ClaudeQueryRunner,
): ClaudeAdapter.ClaudeAgentSdkQueryRunner["Service"] {
  const replay = <A>(run: () => A) =>
    Effect.try({
      try: run,
      catch: (cause) => replayQueryRunnerError(transcript, cause),
    });
  return ClaudeAdapter.ClaudeAgentSdkQueryRunner.of({
    allocateSessionId: Effect.succeed(nativeSessionIdFor(transcript)),
    open: (input) => replay(() => queryRunner.open(input)),
    // SCIENT-FORK:START — the adapter publishes the SDK's copy from its isolated home.
    forkSession: (input) =>
      Effect.gen(function* () {
        const fork = yield* replay(() => queryRunner.forkSession(input));
        const home = input.environment.CLAUDE_CONFIG_DIR;
        if (!home) return yield* Effect.die("Missing replay fork home");
        const path = yield* Path.Path;
        yield* writeReplaySession(path.join(home, "projects", "c"), fork.sessionId).pipe(
          Effect.orDie,
        );
        return fork;
      }).pipe(Effect.provide(NodeServices.layer)),
    // SCIENT-FORK:END
    subagentLaunchToolUseId: (input) => replay(() => queryRunner.subagentLaunchToolUseId(input)),
    subagentModel: () => Effect.succeed(null),
    assertComplete: replay(() => queryRunner.assertComplete()),
  });
}

function layerClaudeAgentSdkReplay(
  transcript: ClaudeAgentSdkReplayTranscript,
  options: {
    readonly replayGate?: ProviderReplayGate;
    readonly queryRunner?: ClaudeQueryRunner;
  } = {},
): Layer.Layer<ClaudeAdapter.ClaudeAgentSdkQueryRunner> {
  if (options.queryRunner !== undefined) {
    return Layer.succeed(
      ClaudeAdapter.ClaudeAgentSdkQueryRunner,
      replayQueryRunnerService(transcript, options.queryRunner),
    );
  }
  const queryRunner = makeReplayQueryRunner(transcript, options);
  return Layer.effect(
    ClaudeAdapter.ClaudeAgentSdkQueryRunner,
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          queryRunner.assertComplete();
        }),
      );
      return replayQueryRunnerService(transcript, queryRunner);
    }),
  );
}

/** Replays write recorded Bash output to task_started files under a scenario-owned CLAUDE_CODE_TMPDIR. */
const writeReplayTaskOutputFiles = Effect.fn("ClaudeReplay.writeTaskOutputFiles")(function* (
  transcript: ClaudeAgentSdkReplayTranscript,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tmpRoot = yield* fileSystem.makeTempDirectoryScoped({ prefix: "claude-replay-tasks-" });
  const frames = transcript.entries.flatMap((entry) =>
    entry.type === "emit_inbound" && typeof entry.frame === "object" && entry.frame !== null
      ? [entry.frame as Record<string, unknown>]
      : [],
  );
  const outputByToolUseId = new Map<string, string>();
  for (const frame of frames) {
    const result = frame.tool_use_result as Record<string, unknown> | undefined;
    const content = (frame.message as { readonly content?: unknown } | undefined)?.content;
    if (typeof result?.stdout !== "string" || !Array.isArray(content)) continue;
    const toolResult = content.find(
      (block): block is { readonly tool_use_id: string } =>
        block?.type === "tool_result" && typeof block.tool_use_id === "string",
    );
    if (toolResult === undefined) continue;
    const stderr = typeof result.stderr === "string" ? result.stderr : "";
    outputByToolUseId.set(toolResult.tool_use_id, `${result.stdout}${stderr}`);
  }
  const root = claudeTaskOutputRoot(
    { CLAUDE_CODE_TMPDIR: tmpRoot },
    path,
    null,
    yield* HostProcess.Platform,
  );
  for (const frame of frames) {
    if (frame.type !== "system" || frame.subtype !== "task_started") continue;
    if (frame.task_type !== "local_bash" || frame.is_backgrounded !== false) continue;
    const output =
      typeof frame.tool_use_id === "string" ? outputByToolUseId.get(frame.tool_use_id) : undefined;
    if (root === undefined || output === undefined || typeof frame.session_id !== "string") {
      continue;
    }
    const tasks = path.join(root, "replay-project", frame.session_id, "tasks");
    yield* fileSystem.makeDirectory(tasks, { recursive: true });
    yield* fileSystem.writeFileString(path.join(tasks, `${String(frame.task_id)}.output`), output);
  }
  return tmpRoot;
});

/** A Claude home holding a saved conversation for each session the replay resumes, as the CLI leaves it. */
const writeReplayResumedSessions = Effect.fn("ClaudeReplay.writeResumedSessions")(function* (
  transcript: ClaudeAgentSdkReplayTranscript,
) {
  const resumedIds = new Set<string>();
  // SCIENT-FORK:START — seed the sources, but let recorded forks create their own copies.
  const forkedIds = new Set<string>();
  for (const entry of transcript.entries) {
    if (entry.type !== "expect_outbound" && entry.type !== "emit_inbound") continue;
    if (typeof entry.frame !== "object" || entry.frame === null) continue;
    const frame = entry.frame as Record<string, unknown>;
    if (entry.type === "emit_inbound") {
      if (frame.type === "session.forked" && typeof frame.sessionId === "string") {
        forkedIds.add(frame.sessionId);
      }
      continue;
    }
    if (frame.type === "session.fork" && typeof frame.sessionId === "string") {
      resumedIds.add(frame.sessionId);
    }
    if (frame.type !== "query.open") continue;
    const resume = (entry.frame as ClaudeQueryOpenFrame).options.resume;
    if (typeof resume === "string") resumedIds.add(resume);
  }
  for (const sessionId of forkedIds) resumedIds.delete(sessionId);
  // SCIENT-FORK:END
  if (resumedIds.size === 0) return undefined;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "claude-replay-home-" });
  const projectDir = path.join(configDir, "projects", "replay-project");
  yield* fileSystem.makeDirectory(projectDir, { recursive: true });
  for (const sessionId of resumedIds) {
    yield* writeReplaySession(projectDir, sessionId);
  }
  return configDir;
});

function layerClaudeProviderAdapterRegistryReplay(
  transcript: ClaudeAgentSdkReplayTranscript,
  options: {
    readonly replayGate?: ProviderReplayGate;
    readonly queryRunner?: ClaudeQueryRunner;
  } = {},
) {
  const layerServerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    makeReplayServerConfig(transcript.scenario).pipe(Effect.orDie),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));
  return Layer.unwrap(
    Effect.all([
      writeReplayTaskOutputFiles(transcript),
      writeReplayResumedSessions(transcript),
    ]).pipe(
      Effect.orDie,
      Effect.map(([tmpRoot, configDir]) =>
        ProviderAdapterRegistry.layerFromAdaptersEffect(
          ClaudeAdapter.createClaudeAdapter(
            {
              instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
              displayName: undefined,
              environment: [
                { name: "CLAUDE_CODE_TMPDIR", value: tmpRoot, sensitive: false },
                ...(configDir === undefined
                  ? []
                  : [{ name: "CLAUDE_CONFIG_DIR", value: configDir, sensitive: false }]),
              ],
              enabled: true,
              config: DEFAULT_CLAUDE_SETTINGS,
            },
            {},
          ).pipe(Effect.map((adapter) => [adapter])),
        ),
      ),
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerClaudeAgentSdkReplay(transcript, options),
        IdAllocator.layer,
        ProviderInstallationGate.layer,
        layerServerConfig,
      ).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
    ),
  );
}

const decodeClaudeAgentSdkReplayTranscript = Schema.decodeUnknownEffect(
  ClaudeAgentSdkReplayTranscript,
);

export const ClaudeOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  ClaudeAgentSdkReplayTranscript,
  ClaudeOrchestratorReplayHarnessError
> = {
  driver: ClaudeAdapter.CLAUDE_PROVIDER,
  decodeTranscript: (transcript) =>
    decodeClaudeAgentSdkReplayTranscript(transcript).pipe(
      Effect.mapError(
        (cause) =>
          new ClaudeReplayTranscriptDecodeError({
            ...metadataFromTranscript(transcript),
            cause,
          }),
      ),
    ),
  makeProviderAdapterRegistryLayer: (transcript, options) =>
    layerClaudeProviderAdapterRegistryReplay(transcript, options),
};

export function makeClaudeRestartReplayHarness(transcript: ClaudeAgentSdkReplayTranscript) {
  const queryRunner = makeReplayQueryRunner(transcript);
  return {
    harness: {
      ...ClaudeOrchestratorReplayHarness,
      makeProviderAdapterRegistryLayer: (replayed) =>
        layerClaudeProviderAdapterRegistryReplay(replayed, { queryRunner }),
    } satisfies typeof ClaudeOrchestratorReplayHarness,
    assertComplete: replayQueryRunnerService(transcript, queryRunner).assertComplete,
  };
}
export {
  CLAUDE_AGENT_SDK_REPLAY_PROTOCOL,
  claudeBackgroundWakeResultLabel,
  ClaudeReplayTranscriptDecodeError,
  ClaudeReplayExhaustedError,
  ClaudeReplayUnexpectedOutboundError,
  ClaudeReplayFrameMismatchError,
  ClaudeReplayRuntimeExitError,
  ClaudeReplayIncompleteError,
  ClaudeReplayDriverError,
  ClaudeAgentSdkReplayError,
  ClaudeOrchestratorReplayHarnessError,
} from "./ClaudeAdapter.replay-protocol.testkit.ts";

export { recordClaudeAgentSdkReplayTranscript } from "./ClaudeAdapter.recording.testkit.ts";
