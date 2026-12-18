import type { RecordingEngineSelection, RecordingSessionType } from "@t3tools/contracts";

import { getClientSettings } from "../../hooks/useSettings";
import { TranscriptionRequestError, transcriptionCommand } from "../../rpc/transcription";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { dictationRecordingEngine } from "./recordingCaptureStore";

export type StartOutcome = "started" | "queued" | "no-engine";

/** Recordings saved on Stop with no engine ready: their page opens on the engine choice. */
export const awaitingEngine = new Set<string>();

/**
 * Transcribes recordings of one project with the saved settings. When none was chosen the server
 * tries the dictation engine, a ready local model and a signed-in ChatGPT; "no-engine" means
 * nothing could run, so the page asks once.
 */
export async function startTranscription(
  workspaceRoot: string,
  sources: readonly string[],
  options: {
    sessionType?: RecordingSessionType;
    previousId?: string;
    engine?: RecordingEngineSelection;
    language?: string;
  } = {},
): Promise<StartOutcome> {
  const prefer = dictationRecordingEngine(getClientSettings(), readPrimaryEnvironmentId());
  try {
    const { transcription } = await transcriptionCommand("start-default", workspaceRoot, {
      sources,
      ...(options.sessionType ? { sessionType: options.sessionType } : {}),
      ...(options.previousId ? { previousId: options.previousId } : {}),
      ...(options.engine ? { engine: options.engine } : {}),
      ...(options.language ? { language: options.language } : {}),
      ...(prefer ? { prefer } : {}),
    });
    return transcription;
  } catch (cause) {
    if (cause instanceof TranscriptionRequestError && cause.code === "model-unavailable")
      return "no-engine";
    throw cause;
  }
}
