import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import {
  cancelEnvironmentSpeechModelDownload,
  downloadEnvironmentSpeechModel,
  getEnvironmentSpeechModels,
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  openSpeechStream,
} from "@t3tools/client-runtime/voice-input";
import { chooseSetupSpeechModel } from "@t3tools/shared/speech";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type EnvironmentSpeechModel,
  type EnvironmentSpeechStatus,
  type SpeechStreamText,
} from "@t3tools/contracts/speech";
import type {
  VoiceLanguagePreference,
  VoiceTranscribeRequest,
  VoiceTranscriptionLanguage,
} from "@t3tools/contracts/voice";
import * as Option from "effect/Option";

import { isElectron } from "../../env";
import { useEnvironment } from "../../state/environments";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useStableCallback } from "../../hooks/useStableCallback";
import { PcmResampler } from "../../speech/pcmResampler";
import {
  getClientSettings,
  updateClientSettings,
  useClientSettings,
} from "../../hooks/useSettings";
import { preferredSpeechLanguages } from "../../speech/preferredSpeechLanguages";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { dictationCommand, makeDictationTranscriber } from "./chatGptDictation";
import type { VoiceJobTranscriber } from "./voiceProcessing";
import { chooseDictationEngine } from "./dictationEngine";
import { getVoiceBridge, type VoiceSetupClient } from "./voiceClient";
import { VOICE_CLIP_SAMPLE_RATE_HZ, decodeWavSamples } from "./voiceWavEncoder";

const dictationWaitCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:voice:dictation-wait",
  tag: WS_METHODS.voiceDictationWait,
  concurrency: { mode: "parallel" },
});

const HEBREW_TURBO = "vladkens/ivrit-whisper-large-v3-turbo-gguf";
const MULTILINGUAL_TURBO = "handy-computer/whisper-large-v3-turbo-gguf";

export function legacyDictationCatalogModel(
  hasLegacySelection: boolean,
  language: VoiceLanguagePreference,
  preferred: readonly string[],
): string | null {
  if (!hasLegacySelection) return null;
  return language === "he" || (language === "auto" && preferred[0] === "he")
    ? HEBREW_TURBO
    : MULTILINGUAL_TURBO;
}

/** Live text that trails the speaker by more than this distracts instead of helping. */
const LIVE_MAX_SECONDS_PER_30S = 10;

/** Whether this computer runs a streaming model fast enough to follow speech. */
export function followsSpeech(
  status: EnvironmentSpeechStatus,
  model: Pick<EnvironmentSpeechModel, "supportsStreaming" | "benchmark"> | undefined,
): boolean {
  if (!status.supported || !status.supportsStreamModel || !model?.supportsStreaming) return false;
  const seconds = model.benchmark?.secondsPer30s[status.benchmarkTier];
  return seconds == null
    ? status.benchmarkTier === "accelerated"
    : seconds <= LIVE_MAX_SECONDS_PER_30S;
}

/** One request may not run longer than the two minutes after which either side gives up. */
const WHOLE_MAX_TRANSCRIPTION_SECONDS = 90;
const WHOLE_MAX_MS = 600_000;

/**
 * How much audio a model hears as one recording, or null to send its pieces one by one. Models that
 * cannot stream, such as ivrit.ai's Hebrew ones, read context across the whole recording.
 */
export function wholeRecordingMaxMs(
  status: EnvironmentSpeechStatus,
  model: Pick<EnvironmentSpeechModel, "supportsStreaming" | "benchmark"> | undefined,
): number | null {
  if (!status.supported || !status.supportsStreamModel || !model || model.supportsStreaming)
    return null;
  const seconds = model.benchmark?.secondsPer30s[status.benchmarkTier];
  if (!seconds) return null;
  return Math.min(WHOLE_MAX_MS, (WHOLE_MAX_TRANSCRIPTION_SECONDS / seconds) * 30_000);
}

export function useCatalogDictation(language: VoiceLanguagePreference): {
  enabled: boolean;
  setup: VoiceSetupClient | null;
} {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const serverConfig = useEnvironment(environmentId)?.serverConfig;
  const enabled =
    isElectron &&
    environmentId !== null &&
    (!serverConfig || serverConfig.environment.capabilities.catalogDictation !== undefined);
  const run = useStableCallback(useAtomCommand(dictationCommand, { reportFailure: false }));
  const wait = useStableCallback(useAtomCommand(dictationWaitCommand, { reportFailure: false }));
  const selected = useClientSettings((settings) => settings.voiceCatalogModelId);
  if (!enabled || !environmentId || !prepared) return { enabled, setup: null };
  const read = async (explicitModelId = selected) => {
    const [status, catalog, legacy] = await Promise.all([
      runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared)),
      runEnvironmentSpeech(getEnvironmentSpeechModels(prepared, true)),
      explicitModelId
        ? undefined
        : getVoiceBridge()
            ?.hadLegacySelection?.()
            .catch(() => undefined),
    ]);
    const preferred = preferredSpeechLanguages();
    const migratedId = legacyDictationCatalogModel(Boolean(legacy), language, preferred);
    const recommended = chooseSetupSpeechModel(catalog.models, {
      selectedModelId: "",
      intent: language,
      preferred,
      benchmarkTier: status.supported ? status.benchmarkTier : undefined,
    });
    const selectedModelId = explicitModelId ?? migratedId ?? recommended?.model.id ?? null;
    return {
      runtimeAvailable: status.supported,
      ...(status.supported ? {} : { runtimeMessage: status.reason }),
      selectedModelId,
      recommendation: migratedId
        ? { modelId: migratedId, language: language === "auto" ? (preferred[0] ?? null) : language }
        : recommended
          ? { modelId: recommended.model.id, language: recommended.language }
          : null,
      activeDownloadModelId:
        catalog.models.find((model) => model.state === "downloading" || model.state === "verifying")
          ?.id ?? null,
      models: catalog.models.map((model) => ({
        id: model.id,
        displayName: model.name,
        description: model.description,
        byteSize: model.size,
        ...(recommended?.language && model.benchmark?.accuracy[recommended.language]
          ? { grade: model.benchmark.accuracy[recommended.language]?.grade }
          : {}),
        state:
          model.state === "installed"
            ? { state: "ready" as const }
            : model.state === "downloading" || model.state === "verifying"
              ? { state: "downloading" as const, downloadedBytes: model.downloaded ?? 0 }
              : { state: "missing" as const },
      })),
    };
  };

  const select = (id: string) => chooseDictationEngine("local", { voiceCatalogModelId: id });
  const capabilities = async (id: string) => {
    const [status, catalog] = await Promise.all([
      runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared)),
      runEnvironmentSpeech(getEnvironmentSpeechModels(prepared, true)),
    ]);
    return { status, model: catalog.models.find((model) => model.id === id) };
  };
  const openStream = async (input: {
    readonly modelId: string;
    readonly language: VoiceTranscriptionLanguage | undefined;
    readonly hints?: VoiceTranscribeRequest["hints"];
    readonly signal: AbortSignal;
    readonly onText?: (text: SpeechStreamText) => void;
  }) => {
    const url = await runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(prepared), {
      signal: input.signal,
    });
    return openSpeechStream({
      url,
      modelId: input.modelId,
      audioEncoding: "pcm16",
      partialText: input.onText !== undefined,
      options: {
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: input.language ?? "auto",
        speechSilenceFiltering: getClientSettings().speechSilenceFiltering,
        speechRemoveFillerWords: getClientSettings().speechRemoveFillerWords,
        ...(input.hints?.length ? { speechHints: input.hints } : {}),
      },
      signal: input.signal,
      canSend: () => true,
      onText: (text) => input.onText?.(text),
      onError: () => undefined,
    });
  };
  const forModel = (id: string): VoiceJobTranscriber => {
    const transcriber = makeDictationTranscriber(run, environmentId, {
      kind: "local",
      modelId: id,
    });
    return {
      transcribe: async (...args: Parameters<typeof transcriber.transcribe>) => {
        const result = await transcriber.transcribe(...args);
        if (result.text.trim() && !args[1]?.aborted && !getClientSettings().voiceCatalogDictated) {
          void updateClientSettings({ voiceCatalogDictated: true }).catch(() => undefined);
        }
        return result;
      },
      waitingForWorker: async (signal: AbortSignal) => {
        const result = await wait({ environmentId, input: undefined }, { signal });
        return result._tag === "Success" && result.value.waiting;
      },
      openLive: async ({ language: spoken, signal, onText }) => {
        if (!getClientSettings().speechStreaming) return null;
        const { status, model } = await capabilities(id);
        if (signal.aborted || !followsSpeech(status, model)) return null;
        if (spoken && !model?.languages.includes(spoken)) return null;
        return openStream({ modelId: id, language: spoken, signal, onText });
      },
      openWhole: async ({ hints, language: spoken }, signal) => {
        const { status, model } = await capabilities(id);
        const maxMs = wholeRecordingMaxMs(status, model);
        if (maxMs === null) return null;
        return {
          maxMs,
          transcribe: async (pieces) => {
            const stream = await openStream({
              modelId: id,
              language: spoken,
              ...(hints ? { hints } : {}),
              signal,
            });
            const resampler = new PcmResampler(VOICE_CLIP_SAMPLE_RATE_HZ);
            for (const piece of pieces) {
              const samples = decodeWavSamples(new Uint8Array(await piece.arrayBuffer()));
              stream.feed(resampler.push(samples));
              await stream.drained();
            }
            stream.feed(resampler.flush());
            return stream.finish();
          },
        };
      },
    };
  };
  const client: VoiceSetupClient = {
    ...forModel(selected ?? MULTILINGUAL_TURBO),
    getModelsState: () => read(),
    selectModel: async ({ modelId: id }) => {
      await select(id);
      return read(id);
    },
    downloadModel: async ({ modelId: id }) => {
      const result = await runEnvironmentSpeech(downloadEnvironmentSpeechModel(prepared, id));
      if (result.models.some((model) => model.id === id && model.state === "installed")) {
        await select(id);
      }
      return read(id);
    },
    cancelModelDownload: async ({ modelId: id }) => {
      await runEnvironmentSpeech(cancelEnvironmentSpeechModelDownload(prepared, id));
    },
    onModelDownloadProgress: (listener) => {
      let active = true;
      let timer: number | undefined;
      // Each poll waits for the last answer, so slow answers never pile up or arrive out of order.
      const poll = () => {
        timer = window.setTimeout(() => {
          void runEnvironmentSpeech(getEnvironmentSpeechModels(prepared, false))
            .then(({ models }) => {
              if (!active) return;
              const model = models.find(
                (item) => item.state === "downloading" || item.state === "verifying",
              );
              if (model) {
                listener({
                  modelId: model.id,
                  downloadedBytes: model.downloaded ?? 0,
                  totalBytes: model.size,
                });
              }
            })
            .catch(() => undefined)
            .finally(() => {
              if (active) poll();
            });
        }, 500);
      };
      poll();
      return () => {
        active = false;
        window.clearTimeout(timer);
      };
    },
    forModel,
  };
  return { enabled: true, setup: client };
}
