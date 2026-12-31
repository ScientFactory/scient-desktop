import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import type { ReactNode, Ref } from "react";

import { ScientVoiceComposerControl } from "./ScientVoiceComposerControl.tsx";
import { useDictationReady, useDictationSetup } from "./useDictationSetup.ts";

/**
 * Citation comments consume an already configured voice setup. Model choice,
 * downloads and repair remain in the composer and Settings → Voice & Transcription.
 */
export function ScientVoiceCommentControl({
  disabled = false,
  environmentId,
  projectId,
  activeProviderInstanceId,
  onBusyChange,
  onTranscript,
  className,
  levels,
  finishRef,
}: {
  readonly disabled?: boolean;
  readonly activeProviderInstanceId?: ProviderInstanceId;
  readonly projectId?: ProjectId | null;
  readonly environmentId: EnvironmentId;
  readonly onBusyChange?: (busy: boolean, ownerKey: string) => void;
  readonly onTranscript: (text: string) => void;
  readonly className?: string;
  /** False while the comment is empty and shows the microphone's levels itself. */
  readonly levels?: boolean;
  /** Ends the recording and inserts it, for a button of the comment that needs its words. */
  readonly finishRef?: Ref<() => void>;
}): ReactNode {
  const gt = useGT();
  const ready = useDictationReady(
    useDictationSetup({ environmentId, projectId, activeProviderInstanceId }),
  );
  if (!ready) return null;
  return (
    <ScientVoiceComposerControl
      ariaLabel={gt`Dictate citation comment`}
      {...(className ? { className } : {})}
      disabled={disabled}
      environmentId={environmentId}
      {...(activeProviderInstanceId ? { activeProviderInstanceId } : {})}
      projectId={projectId ?? null}
      {...(onBusyChange ? { onBusyChange } : {})}
      onTranscript={onTranscript}
      presentation="compact"
      readyModelOnly
      levels={levels ?? true}
      {...(finishRef ? { finishRef } : {})}
    />
  );
}
