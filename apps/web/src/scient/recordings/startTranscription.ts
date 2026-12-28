import { dictationRecordingEngine } from "../voice/dictationRecordingEngine";
import type { RecordingEngineSelection } from "@t3tools/contracts/settings";
import type { RecordingSessionType } from "@t3tools/contracts/recordingSession";

import { getClientSettings } from "../../hooks/useSettings";
import { isTranscriptionRequestError, transcriptionCommand } from "../../rpc/transcription";
import { readPrimaryEnvironmentId } from "../../state/environments";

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
    await followNewest(workspaceRoot, sources);
    return transcription;
  } catch (cause) {
    if (isTranscriptionRequestError(cause) && cause.code === "model-unavailable")
      return "no-engine";
    throw cause;
  }
}

/**
 * A session shows the transcript version someone picked. A new transcription or correction of the
 * part replaces that choice, so the page shows the newest one when it is done.
 */
export async function followNewest(workspaceRoot: string, sources: readonly string[]) {
  try {
    const { sessions } = await transcriptionCommand("session", workspaceRoot, {
      command: { kind: "list" },
    });
    for (const session of sessions) {
      if (session.archived || session.trashed) continue;
      let version = session.version;
      for (const part of session.parts) {
        if (!part.revision || !sources.includes(part.source)) continue;
        const result = await transcriptionCommand("session", workspaceRoot, {
          command: { kind: "select-revision", id: session.id, version, partId: part.id },
        });
        version = result.session?.version ?? version + 1;
      }
    }
  } catch {
    // The transcription has started; the page then shows the version chosen before.
  }
}
