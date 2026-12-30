import { getClientSettings, useClientSettings } from "../../hooks/useSettings";
// Dictation with ChatGPT: the recording goes to a Scient Agent or Codex signed in to ChatGPT, which
// sends it to ChatGPT's own transcription service. This computer's goes first, since the microphone
// is here; the chat's computer takes over when this one has no sign-in or fails.
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  ChatGptDictationError,
  type DictationInput,
} from "@t3tools/contracts/scient/chatGptDictation";
import {
  defaultInstanceIdForDriver,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { voiceLanguageRequestFields } from "@t3tools/contracts/voice";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import { getMessages, msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";

import type { MessageResolver } from "../../i18n/messages.ts";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { appAtomRegistry } from "../../rpc/atomRegistry.ts";
import { readEnvironmentProviders, useEnvironmentProviders } from "../../state/environments.ts";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment.ts";
import { useAtomCommand } from "../../state/use-atom-command.ts";
import { scientAgentChatGptSignedIn } from "../liveVoice/liveVoiceAvailability.ts";
import { dictationFailureReason } from "./voiceErrorPresentation.ts";
import type { VoiceJobTranscriber } from "./voiceProcessing.ts";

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

/** A provider whose sign-in is not known: its check is still running, or did not finish. */
function signInUnconfirmed(provider: ServerProvider): boolean {
  if (!provider.enabled) return false;
  if (provider.driver === "scient")
    return (
      provider.probePending === true ||
      (provider.installed && scientAgentChatGptSignedIn(provider) === undefined)
    );
  return (
    provider.driver === "codex" &&
    (provider.probePending === true ||
      (provider.installed &&
        provider.auth.status === "unknown" &&
        provider.auth.required !== false))
  );
}

/** Why no instance can dictate: an update, a sign-in that is not confirmed yet, or a missing one. */
export function chatGptDictationUnavailableMessage(
  providers: ReadonlyArray<ServerProvider> | undefined,
  m: MessageResolver,
): string {
  if (
    (providers ?? []).some(
      (provider) => signedInToChatGpt(provider) && agentTooOldToDictate(provider),
    )
  )
    return UPDATE_TO_DICTATE_MESSAGE;
  return (providers ?? []).some(signInUnconfirmed)
    ? m(msg("Couldn't confirm your ChatGPT sign-in yet. Try again in a moment."))
    : SIGN_IN_TO_DICTATE_MESSAGE;
}

/** The failure to show, with the typed error as its cause for `dictationFailureReason`. */
async function dictationFailure(cause: Cause.Cause<unknown>): Promise<Error> {
  for (const reason of cause.reasons) {
    if (reason._tag === "Fail" && reason.error instanceof Error && reason.error.message)
      return new Error(reason.error.message, { cause: reason.error });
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
    transcribe: async (request, signal, onComputer) => {
      onComputer?.({
        transcribedOn:
          environmentId === appAtomRegistry.get(localEnvironmentIdAtom) ? "local" : "linked",
        switchedComputer: false,
      });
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
      if (result._tag === "Failure") throw await dictationFailure(result.cause);
      return { text: result.value.text };
    },
  };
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

/** A signed-in ChatGPT connection and the environment it runs in. */
export interface ChatGptDictationRoute {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}

/**
 * The connections that can transcribe now, in the order to try them: this computer's, then the
 * chat's. A connection the user picked is the only one used, on the first computer that has it.
 */
export function chatGptDictationRoutes(input: {
  readonly localEnvironmentId: EnvironmentId | null;
  /** The chat's environment; its active provider is preferred there. */
  readonly environmentId: EnvironmentId | undefined;
  readonly readProviders: (id: EnvironmentId) => ReadonlyArray<ServerProvider> | undefined;
  readonly pinned: ProviderInstanceId | null;
  readonly active: ProviderInstanceId | undefined;
}): ReadonlyArray<ChatGptDictationRoute> {
  const { localEnvironmentId, environmentId, readProviders, pinned, active } = input;
  const routes: ChatGptDictationRoute[] = [];
  for (const id of new Set([localEnvironmentId, environmentId])) {
    if (!id) continue;
    const connection = resolveChatGptConnection(
      readProviders(id) ?? [],
      pinned,
      id === environmentId ? active : undefined,
    );
    if (connection.ready && connection.selected)
      routes.push({ environmentId: id, instanceId: connection.selected.instanceId });
    if (pinned && connection.selected) break;
  }
  return routes;
}

/** Enough for nearly every clip at its length; past it the other computer is the better bet. */
const switchAfterMs = (audioMs: number) => 8_000 + audioMs * 0.2;

/** A fault of the recording, or of the account's allowance, follows it to any computer. */
function anotherComputerMayHelp(error: unknown): boolean {
  const reason = dictationFailureReason(error);
  return reason !== "invalid-audio" && reason !== "rate-limited";
}

/**
 * Transcribes with the first route that works. Routes are read when a recording is sent, so a retry
 * uses a sign-in or connection that came back since.
 */
export function makeSwitchingTranscriber(
  readRoutes: () => ReadonlyArray<ChatGptDictationRoute>,
  transcriberFor: (route: ChatGptDictationRoute) => VoiceJobTranscriber,
  unavailableMessage: () => Promise<string>,
): VoiceJobTranscriber {
  return {
    transcribe: async (request, signal, onComputer) => {
      const routes = readRoutes();
      let firstFailure: unknown;
      for (const [index, route] of routes.entries()) {
        const signals = signal ? [signal] : [];
        if (index < routes.length - 1)
          signals.push(AbortSignal.timeout(switchAfterMs(request.durationMs)));
        try {
          return await transcriberFor(route).transcribe(
            request,
            signals.length ? AbortSignal.any(signals) : undefined,
            (computer) => onComputer?.({ ...computer, switchedComputer: index > 0 }),
          );
        } catch (error) {
          if (signal?.aborted || !anotherComputerMayHelp(error)) throw error;
          // The preferred computer's failure is the one worth fixing.
          firstFailure ??= error;
        }
      }
      throw firstFailure ?? new Error(await unavailableMessage());
    },
  };
}

export interface ChatGptDictation {
  /** The connection in the given environment, whichever computer dictation would use. */
  readonly connection: ReturnType<typeof resolveChatGptConnection>;
  readonly pinned: ProviderInstanceId | null;

  /** Null while neither this computer nor the chat's can dictate with ChatGPT. */
  readonly transcriber: VoiceJobTranscriber | null;
  /** What to tell the user while `transcriber` is null. */
  readonly unavailableMessage: string;
}

/** ChatGPT dictation for a chat in this environment, on this computer or the chat's. */
export function useChatGptDictation(
  environmentId: EnvironmentId | undefined,
  active?: ProviderInstanceId,
  /** The chat's computer is not connected, so only this one can be offered. */
  environmentUnavailable = false,
): ChatGptDictation {
  const m = useMessages();
  const providersByEnvironment = useEnvironmentProviders();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const run = useAtomCommand(dictationCommand, { reportFailure: false });
  const pinned = useClientSettings((settings) => settings.voiceChatGptInstanceId) ?? null;
  const environmentIds = [localEnvironmentId, environmentId].filter((id) => id != null);
  const providersOf = (read: typeof readEnvironmentProviders) =>
    environmentIds.flatMap((id) => read(id) ?? []);
  const routes = chatGptDictationRoutes({
    localEnvironmentId,
    environmentId: environmentUnavailable ? undefined : environmentId,
    readProviders: (id) => providersByEnvironment.get(id),
    pinned,
    active,
  });
  return {
    connection: resolveChatGptConnection(
      (environmentId === undefined ? undefined : providersByEnvironment.get(environmentId)) ?? [],
      pinned,
      active,
    ),
    pinned,
    transcriber:
      routes.length === 0
        ? null
        : makeSwitchingTranscriber(
            () =>
              chatGptDictationRoutes({
                localEnvironmentId: appAtomRegistry.get(localEnvironmentIdAtom),
                environmentId,
                readProviders: readEnvironmentProviders,
                pinned: getClientSettings().voiceChatGptInstanceId ?? null,
                active,
              }),
            (route) =>
              makeDictationTranscriber(run, route.environmentId, {
                kind: "chatgpt",
                instanceId: route.instanceId,
              }),
            async () =>
              chatGptDictationUnavailableMessage(
                providersOf(readEnvironmentProviders),
                await getMessages(),
              ),
          ),
    unavailableMessage: chatGptDictationUnavailableMessage(
      providersOf((id) => providersByEnvironment.get(id)),
      m,
    ),
  };
}
