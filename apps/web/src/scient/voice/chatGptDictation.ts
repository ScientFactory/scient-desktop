import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
// Dictation with ChatGPT: the recording goes to the environment's Scient Agent or Codex, which
// sends it to ChatGPT's own transcription service with its ChatGPT sign-in.
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  ChatGptDictationError,
  defaultInstanceIdForDriver,
  type DictationInput,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type VoiceCancelTranscriptionRequest,
  type VoiceTranscribeRequest,
  voiceLanguageRequestFields,
  WS_METHODS,
} from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { useEnvironmentProviders } from "../../state/environments.ts";
import { useAtomCommand } from "../../state/use-atom-command.ts";
import { scientAgentChatGptSignedIn } from "../liveVoice/liveVoiceAvailability.ts";
import { LastingDictationError } from "./dictationPieces";

/** Sends one recording to a dictation engine. */
export interface VoiceJobTranscriber {
  readonly transcribe: (
    request: VoiceTranscribeRequest,
    signal?: AbortSignal,
  ) => Promise<{ readonly text: string }>;
  readonly waitingForWorker?: (signal: AbortSignal) => Promise<boolean>;
  readonly cancelTranscriptionRequest?: (request: VoiceCancelTranscriptionRequest) => Promise<void>;
}

export const SIGN_IN_TO_DICTATE_MESSAGE = new ChatGptDictationError({ reason: "signed-out" })
  .message;
const UPDATE_TO_DICTATE_MESSAGE = new ChatGptDictationError({ reason: "update-required" }).message;

/** The first Scient Agent release with dictation; the server refuses an older one. */
const SCIENT_AGENT_DICTATION_VERSION = "0.1.9";

export const dictationCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:voice:dictate",
  tag: WS_METHODS.voiceDictate,
  concurrency: { mode: "parallel" },
});

/** The environment's Accounts engines, with whether each can still dictate. */
export const cloudDictationChoicesCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:voice:cloud-choices",
  tag: WS_METHODS.voiceCloudChoices,
});

function signedInToChatGpt(provider: ServerProvider): boolean {
  if (!provider.enabled) return false;
  if (provider.driver === "scient") return scientAgentChatGptSignedIn(provider) === true;
  return (
    provider.driver === "codex" &&
    provider.auth.status === "authenticated" &&
    provider.auth.type === "chatgpt"
  );
}

function agentTooOldToDictate(provider: ServerProvider): boolean {
  const version = provider.version;
  return (
    provider.driver === "scient" &&
    Boolean(version) &&
    compareSemverVersions(version ?? "", SCIENT_AGENT_DICTATION_VERSION) < 0
  );
}

/** Why no instance can dictate: an update when only an outdated Scient Agent is signed in. */
export function chatGptDictationUnavailableMessage(
  providers: ReadonlyArray<ServerProvider> | undefined,
): string {
  return (providers ?? []).some(
    (provider) => signedInToChatGpt(provider) && agentTooOldToDictate(provider),
  )
    ? UPDATE_TO_DICTATE_MESSAGE
    : SIGN_IN_TO_DICTATE_MESSAGE;
}

/** Refusals that sending the same audio again cannot change: sign-in, key, quota, language, audio. */
const LASTING_REFUSALS = new Set<string>([
  "signed-out",
  "update-required",
  "invalid-audio",
  "model-not-found",
  "unsupported-language",
  "consent-required",
  "key-rejected",
  "rate-limited",
]);

function lastingRefusal(error: Error): boolean {
  const { _tag: tag, reason } = error as { readonly _tag?: unknown; readonly reason?: unknown };
  if (tag === "EnvironmentAuthorizationError") return true;
  return (
    (tag === "DictationError" || tag === "ChatGptDictationError") &&
    typeof reason === "string" &&
    LASTING_REFUSALS.has(reason)
  );
}

async function failure(cause: Cause.Cause<unknown>): Promise<Error> {
  for (const reason of cause.reasons) {
    if (reason._tag === "Fail" && reason.error instanceof Error && reason.error.message)
      return lastingRefusal(reason.error)
        ? new LastingDictationError({ message: reason.error.message })
        : new Error(reason.error.message);
  }
  return new Error((await getMessages())(msg("Dictation isn't responding. Try again.")));
}

export function makeDictationTranscriber<E>(
  run: (
    target: {
      readonly environmentId: EnvironmentId;
      readonly input: DictationInput;
    },
    options?: { readonly signal: AbortSignal },
  ) => Promise<AtomCommandResult<{ readonly text: string }, E>>,
  environmentId: EnvironmentId,
  selection: DictationInput["selection"],
): VoiceJobTranscriber {
  return {
    transcribe: async (request, signal) => {
      const target = {
        environmentId,
        input: {
          selection,
          ...(selection.kind === "local"
            ? {
                silenceFiltering: getClientSettings().speechSilenceFiltering,
                removeFillerWords: getClientSettings().speechRemoveFillerWords,
              }
            : {}),
          audioBase64: request.audioBase64,
          ...(selection.kind !== "chatgpt" && request.hints?.length
            ? { hints: request.hints }
            : {}),
          ...voiceLanguageRequestFields(request.language),
        },
      };
      const result = signal ? await run(target, { signal }) : await run(target);
      if (result._tag === "Failure") throw await failure(result.cause);
      return { text: result.value.text };
    },
  };
}

function makeChatGptDictationTranscriber<E>(
  run: Parameters<typeof makeDictationTranscriber<E>>[0],
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
): VoiceJobTranscriber {
  return makeDictationTranscriber(run, environmentId, { kind: "chatgpt", instanceId });
}

export function resolveChatGptConnection(
  providers: readonly ServerProvider[],
  pinned?: ProviderInstanceId | null,
  active?: ProviderInstanceId,
) {
  const choices = providers.filter(
    (provider) => provider.enabled && (provider.driver === "codex" || provider.driver === "scient"),
  );
  const signedIn = choices.filter(
    (provider) => signedInToChatGpt(provider) && !agentTooOldToDictate(provider),
  );
  const codex = signedIn.filter((provider) => provider.driver === "codex");
  const candidates = codex.length ? codex : signedIn;
  const fallback =
    candidates.find(
      (provider) => provider.instanceId === defaultInstanceIdForDriver(provider.driver),
    ) ?? candidates[0];
  const selected = pinned
    ? choices.find((provider) => provider.instanceId === pinned)
    : (signedIn.find((provider) => provider.instanceId === active) ??
      fallback ??
      (choices.length === 1 ? choices[0] : undefined));
  const ready = selected !== undefined && signedIn.includes(selected);
  // SCIENT-FORK: the agent whose ChatGPT sign-in would let dictation work again, if that is all it needs.
  const toSignIn = ready ? undefined : (selected ?? choices[0]);
  return {
    choices,
    signedIn,
    selected,
    ready,
    signInNeeded:
      toSignIn !== undefined && !signedInToChatGpt(toSignIn) && !agentTooOldToDictate(toSignIn)
        ? toSignIn
        : undefined,
  };
}

/** Whether this provider's ChatGPT sign-in is still being checked. */
function chatGptSignInUnknown(provider: ServerProvider): boolean {
  if (provider.probePending === true) return true;
  return provider.driver === "codex"
    ? provider.auth.status === "unknown"
    : provider.installed && scientAgentChatGptSignedIn(provider) === undefined;
}

/**
 * Why no connection is ready yet: a sign-in still being checked (providers not listed yet count),
 * or a connection pinned in Transcription settings that is gone.
 */
export function chatGptDictationWait(
  providers: readonly ServerProvider[] | undefined,
  pinned: ProviderInstanceId | null,
  connection: ReturnType<typeof resolveChatGptConnection>,
): "pending" | "pin-missing" | null {
  if (connection.ready) return null;
  if (providers === undefined) return "pending";
  if (pinned && !connection.selected) return "pin-missing";
  const unknown = connection.selected
    ? chatGptSignInUnknown(connection.selected)
    : connection.choices.some(chatGptSignInUnknown);
  return unknown ? "pending" : null;
}

/** The ChatGPT connection a dictation is for, frozen when recording starts. */
export type ChatGptDictationTarget = {
  /** The connection signed in, pinned or picked then; null while automatic still checks several. */
  readonly instanceId: ProviderInstanceId | null;
  /** The chat's provider, which automatic prefers among those still being checked. */
  readonly active: ProviderInstanceId | null;
};

/**
 * Whether the connection a dictation is for can send now. A frozen connection never moves to
 * another; automatic, with several still being checked, takes the first to turn out signed in.
 */
export function chatGptDictationReadiness(
  providers: readonly ServerProvider[] | undefined,
  target: ChatGptDictationTarget,
):
  | { readonly kind: "ready"; readonly instanceId: ProviderInstanceId }
  | { readonly kind: "pending" }
  | { readonly kind: "signed-out"; readonly message: string } {
  if (providers === undefined) return { kind: "pending" };
  const message = chatGptDictationUnavailableMessage(providers);
  if (target.instanceId !== null) {
    const provider = providers.find(
      (candidate) => candidate.instanceId === target.instanceId && candidate.enabled,
    );
    if (!provider) return { kind: "signed-out", message };
    if (signedInToChatGpt(provider) && !agentTooOldToDictate(provider))
      return { kind: "ready", instanceId: provider.instanceId };
    return chatGptSignInUnknown(provider)
      ? { kind: "pending" }
      : { kind: "signed-out", message: chatGptDictationUnavailableMessage([provider]) };
  }
  const connection = resolveChatGptConnection(providers, null, target.active ?? undefined);
  if (connection.ready && connection.selected)
    return { kind: "ready", instanceId: connection.selected.instanceId };
  return chatGptDictationWait(providers, null, connection) === "pending"
    ? { kind: "pending" }
    : { kind: "signed-out", message };
}

export interface ChatGptDictation {
  readonly connection: ReturnType<typeof resolveChatGptConnection>;
  readonly pinned: ProviderInstanceId | null;

  /** Null while no provider here can dictate with ChatGPT. */
  readonly transcriber: VoiceJobTranscriber | null;
  /** What to tell the user while `transcriber` is null. */
  readonly unavailableMessage: string;
}

/** ChatGPT dictation in this environment, through its Scient Agent or Codex. */
export function useChatGptDictation(
  environmentId: EnvironmentId | undefined,
  active?: ProviderInstanceId,
): ChatGptDictation {
  const providersByEnvironment = useEnvironmentProviders();
  const run = useAtomCommand(dictationCommand, { reportFailure: false });
  const providers =
    environmentId === undefined ? undefined : providersByEnvironment.get(environmentId);
  const pinned = useClientSettings((settings) => settings.voiceChatGptInstanceId) ?? null;
  const connection = resolveChatGptConnection(providers ?? [], pinned, active);
  const instanceId = connection.ready ? (connection.selected?.instanceId ?? null) : null;
  return {
    connection,
    pinned,
    transcriber:
      environmentId === undefined || instanceId === null
        ? null
        : makeChatGptDictationTranscriber(run, environmentId, instanceId),
    unavailableMessage: chatGptDictationUnavailableMessage(providers),
  };
}
