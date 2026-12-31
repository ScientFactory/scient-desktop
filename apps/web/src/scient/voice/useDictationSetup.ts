// What dictation needs from settings and connections, for any control that offers it.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useEffect, useState } from "react";

import { getClientSettings, useClientSettings } from "../../hooks/useSettings.ts";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment.ts";
import { useAtomCommand } from "../../state/use-atom-command.ts";
import { readDictationWords } from "../transcription/readDictationWords";
import { useAppleDictation } from "./appleDictation.ts";
import { useCatalogDictation } from "./catalogDictation";
import { useChatGptDictation } from "./chatGptDictation.ts";
import { useCloudDictation } from "./cloudDictation";
import { chooseDictationEngine, useDictationEngine } from "./dictationEngine.ts";
import { getVoiceBridge } from "./voiceClient.ts";
import { hasReadySelectedVoiceModel } from "./voiceModelReadiness.ts";
import {
  makeVoiceTranscriptCorrectionClient,
  voiceTranscriptCorrectionCommand,
} from "./voiceTranscriptCorrectionClient.ts";

export interface DictationSetupInput {
  readonly environmentId?: EnvironmentId | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly activeProviderInstanceId?: ProviderInstanceId | undefined;
  /** The chat's computer is not connected; dictation stays on while another one can transcribe. */
  readonly environmentUnavailable?: boolean;
}

export function useDictationSetup({
  environmentId,
  projectId,
  activeProviderInstanceId,
  environmentUnavailable = false,
}: DictationSetupInput) {
  const desktopVoice = getVoiceBridge();
  const correctionEnabled = useClientSettings(
    (settings) => settings.voiceTranscriptCorrectionEnabled,
  );
  const languagePreference = useClientSettings(
    (settings) => settings.voiceExtendedLanguagePreference ?? settings.voiceLanguagePreference,
  );
  const client = useCatalogDictation(languagePreference).setup;
  const engine = useDictationEngine();
  const cloud = useCloudDictation();
  const apple = useAppleDictation();
  const cloudEnvironmentId = useClientSettings(
    (settings) => settings.voiceCloudSelection?.environmentId,
  );
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const chatGpt = useChatGptDictation(
    environmentId,
    activeProviderInstanceId,
    environmentUnavailable,
  );
  const correctionClient = makeVoiceTranscriptCorrectionClient(
    useAtomCommand(voiceTranscriptCorrectionCommand, { reportFailure: false }),
  );
  const transcribesElsewhere =
    engine === "apple"
      ? apple !== null
      : engine === "chatgpt"
        ? chatGpt.transcriber !== null
        : engine === "cloud"
          ? cloud !== null && cloudEnvironmentId !== environmentId
          : client !== null && localEnvironmentId !== environmentId;
  return {
    engine,
    client,
    available:
      engine !== "off" && (client !== null || (desktopVoice !== null && engine !== "auto")),
    /** The computer that would transcribe is not connected. */
    disconnected: environmentUnavailable && !transcribesElsewhere,
    controller: {
      client,
      requestMicrophoneAccess: desktopVoice?.requestMicrophoneAccess,
      correctionClient,
      // The chat's computer corrects transcripts.
      correctionEnabled: correctionEnabled && !environmentUnavailable,
      correctionStillEnabled: () => getClientSettings().voiceTranscriptCorrectionEnabled,
      languagePreference,
      ...(environmentId && !environmentUnavailable
        ? {
            loadVocabulary: () => readDictationWords(environmentId, projectId, languagePreference),
          }
        : localEnvironmentId
          ? {
              loadVocabulary: () =>
                readDictationWords(localEnvironmentId, null, languagePreference),
            }
          : {}),
      engine,
      cloud,
      apple,
      chatGpt: chatGpt.transcriber,
      chatGptUnavailableMessage: chatGpt.unavailableMessage,
      chatGptUnavailableKind: chatGpt.connection.signInNeeded ? "sign-in" : "settings",
      onEngineChosen: (chosen: "local" | "chatgpt") => void chooseDictationEngine(chosen),
      ...(environmentId === undefined ? {} : { environmentId }),
    } as const,
  };
}

/**
 * Whether dictation is set up and can start here at once. Comment fields offer it only then: model
 * choice, downloads and repair stay in the composer and Settings.
 */
export function useDictationReady({
  engine,
  client,
  controller: { chatGpt, cloud, apple },
}: ReturnType<typeof useDictationSetup>): boolean {
  const [modelReady, setModelReady] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the voice client's model state when the client changes, ignoring stale completions
  useEffect(() => {
    if (!client) return;
    let current = true;
    void client
      .getModelsState()
      .then((snapshot) => {
        if (current) setModelReady(hasReadySelectedVoiceModel(snapshot));
      })
      .catch(() => {
        if (current) setModelReady(false);
      });
    return () => {
      current = false;
    };
  }, [client]);
  switch (engine) {
    case "off":
      return false;
    case "chatgpt":
      return chatGpt !== null;
    case "cloud":
      return cloud !== null;
    case "apple":
      return apple !== null;
    // Before an engine is chosen, a ChatGPT sign-in means the choice is still owed in the composer.
    case "auto":
      return client !== null && modelReady && chatGpt === null;
    case "local":
      return client !== null && modelReady;
  }
}
