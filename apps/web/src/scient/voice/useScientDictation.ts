// SCIENT-OWNED: what T3's speech hook needs to dictate with ChatGPT: which sign-in transcribes, and
// whether a first dictation should offer ChatGPT beside this computer.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentPresentation } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as Atom from "effect/reactivity/Atom";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentProviders } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import {
  chatGptDictationChoices,
  chatGptDictationUnavailableMessage,
  chatGptDictationWait,
  resolveChatGptConnection,
} from "./chatGptDictation";
import type { ScientDictationContext } from "./dictationDestination";

const NO_PRESENTATION = Atom.make<EnvironmentPresentation | null>(null);

/** True when the environment can run Scient dictation (`voice.dictate`). */
export function useScientDictationSupported(environmentId: EnvironmentId | null): boolean {
  // Selects one capability, so unrelated server config updates do not re-render the mic (as T3's).
  return useAtomValue(
    environmentId === null
      ? NO_PRESENTATION
      : environmentPresentations.presentationAtom(environmentId),
    (presentation) =>
      presentation?.serverConfig?.environment.capabilities.catalogDictation !== undefined,
  );
}

/** The providers of the environment Scient dictation runs on, as they change. */
export function useScientDictationProviders(
  environmentId: EnvironmentId | null,
): readonly ServerProvider[] | undefined {
  const providersByEnvironment = useEnvironmentProviders();
  return environmentId ? providersByEnvironment.get(environmentId) : undefined;
}

/** ChatGPT dictation through `environmentId`: the chat's own sign-in first, then the pinned one. */
export function useScientDictationContext(
  environmentId: EnvironmentId | null,
  active?: ProviderInstanceId,
): ScientDictationContext {
  const providersByEnvironment = useEnvironmentProviders();
  const providers = environmentId ? providersByEnvironment.get(environmentId) : undefined;
  const pinned = useClientSettings((settings) => settings.voiceChatGptInstanceId) ?? null;
  const connection = resolveChatGptConnection(providers ?? [], pinned, active);
  return {
    chatGptInstanceId: connection.ready ? (connection.selected?.instanceId ?? null) : null,
    chatGptUnavailableMessage: chatGptDictationUnavailableMessage(providers),
    chatGptWait: chatGptDictationWait(providers, pinned, connection),
    chatGptTarget: {
      eligible: pinned
        ? [pinned]
        : connection.ready && connection.selected
          ? [connection.selected.instanceId]
          : providers
            ? chatGptDictationChoices(providers)
            : null,
      active: active ?? null,
    },
  };
}
