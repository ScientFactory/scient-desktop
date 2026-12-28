// oxlint-disable effecttsgo/node-builtin-import -- The pure native-session launch key preserves its persisted identity.
import * as NodeCrypto from "node:crypto";

import { CodexSettings } from "@t3tools/contracts/settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as CodexErrors from "effect-codex-app-server/errors";

import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  ProviderAdapterTurnStartError,
  type ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { isPreAcceptanceRejectionCode } from "./NativeTurnReceipts.ts";

/** Stop can win during Codex setup. A silent success would leave the run waiting for a receipt. */
export const checkCodexPromptAdmission = Effect.fnUntraced(function* (
  input: ProviderAdapterTurnInput,
) {
  if (input.shouldStartProviderTurn && !(yield* input.shouldStartProviderTurn())) {
    return yield* new ProviderAdapterTurnStartError({
      driver: input.providerThread.driver,
      threadId: input.threadId,
      providerThreadId: input.providerThread.id,
      runId: input.runId,
      cause: "The Codex turn was stopped before its prompt was sent.",
      refusedBeforePrompt: true,
    });
  }
});

const encodeRuntime = Schema.encodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      settings: CodexSettings,
      command: Schema.String,
      args: Schema.Array(Schema.String),
      shell: Schema.Boolean,
      environment: Schema.Record(Schema.String, Schema.UndefinedOr(Schema.String)),
    }),
  ),
);

/** Hash exactly the immutable inputs handed to open; never persist credentials. */
export const codexLaunchConfiguration = (input: {
  readonly settings: CodexSettings;
  readonly launch: {
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly shell: boolean;
  };
  readonly environment: Readonly<Record<string, string | undefined>>;
}): string =>
  `codex-launch:v1:${NodeCrypto.createHash("sha256")
    .update(
      encodeRuntime({
        version: 1,
        settings: input.settings,
        ...input.launch,
        environment: Object.fromEntries(
          Object.entries(input.environment).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        ),
      }),
    )
    .digest("hex")}`;

/** Context windows Codex reported for root turns, per exact launch configuration and selection. */
export const makeCodexModelContextWindows = (instanceId: ProviderInstanceId) => {
  const modelWindows: Array<{
    readonly configuration: string;
    readonly selection: ModelSelection;
    window: number;
  }> = [];
  return {
    record: (
      configuration: string,
      context: {
        readonly subagent: unknown;
        readonly input: { readonly modelSelection: ModelSelection };
      },
      window: number | null | undefined,
    ): void => {
      if (
        context.subagent === null &&
        context.input.modelSelection.instanceId === instanceId &&
        typeof window === "number" &&
        Number.isFinite(window) &&
        window > 0
      ) {
        const known = modelWindows.find(
          (report) =>
            report.configuration === configuration &&
            modelSelectionsEqual(report.selection, context.input.modelSelection),
        );
        if (known) known.window = window;
        else
          modelWindows.push({
            configuration,
            selection: context.input.modelSelection,
            window,
          });
      }
    },
    get: (configuration: string, selection: ModelSelection): number | undefined =>
      selection.instanceId === instanceId
        ? modelWindows.find(
            (report) =>
              report.configuration === configuration &&
              modelSelectionsEqual(report.selection, selection),
          )?.window
        : undefined,
  };
};

const isCodexRequestError = Schema.is(CodexErrors.CodexAppServerRequestError);

/**
 * Only an in-flight native start owns this observation. Exact input identity
 * fences thread/run/root/attempt/instance, and survives native completion
 * removing activeTurns before the request's response arrives.
 */
export const makeCodexStartReceipts = (input: {
  readonly driver: ProviderDriverKind;
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
}) => {
  const rootStartReceipts = new Map<
    ProviderAdapterTurnInput,
    OrchestrationV2ProviderTurn | undefined
  >();
  return {
    /** This records only a possibly offered request, never a native cursor or receipt. */
    offered: (turnInput: ProviderAdapterTurnInput): OrchestrationV2ProviderTurn => ({
      id: input.idAllocator.derive.providerTurn({
        driver: input.driver,
        nativeTurnId: `offered:${turnInput.attemptId}`,
      }),
      providerThreadId: turnInput.providerThread.id,
      nodeId: turnInput.rootNodeId,
      runAttemptId: turnInput.attemptId,
      nativeTurnRef: null,
      ordinal: turnInput.providerTurnOrdinal,
      status: "pending",
      nativeAcceptance: "unknown",
      startedAt: null,
      completedAt: null,
    }),
    begin: (turnInput: ProviderAdapterTurnInput): void => {
      rootStartReceipts.set(turnInput, undefined);
    },
    observe: (turnInput: ProviderAdapterTurnInput, providerTurn: OrchestrationV2ProviderTurn) => {
      if (rootStartReceipts.has(turnInput)) {
        rootStartReceipts.set(turnInput, providerTurn);
      }
    },
    /** A failed start reports the native receipt, or the offered turn with its acceptance. */
    settle:
      (turnInput: ProviderAdapterTurnInput, offered: () => OrchestrationV2ProviderTurn) =>
      <A, E, R>(request: Effect.Effect<A, E, R>) =>
        request.pipe(
          Effect.mapError(
            (cause) =>
              new ProviderAdapterTurnStartError({
                driver: input.driver,
                threadId: turnInput.threadId,
                providerThreadId: turnInput.providerThread.id,
                runId: turnInput.runId,
                providerTurn: rootStartReceipts.get(turnInput) ?? {
                  ...offered(),
                  nativeAcceptance:
                    isCodexRequestError(cause) && isPreAcceptanceRejectionCode(cause.code)
                      ? "pending"
                      : "unknown",
                },
                cause,
              }),
          ),
          Effect.ensuring(Effect.sync(() => rootStartReceipts.delete(turnInput))),
        ),
  };
};
