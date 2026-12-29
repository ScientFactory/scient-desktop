import {
  DEFAULT_RECORDING_DEFAULTS,
  type RecordingEngineSelection,
} from "@t3tools/contracts/settings";
import { type RecordingSessionType } from "@t3tools/contracts/recordingSession";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";

import {
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { usePrimarySettings } from "../../hooks/useSettings";
import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { transcriptionCommand } from "../../rpc/transcription";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../../state/environments";
import { resolveChatGptConnection } from "../voice/chatGptDictation";
import { transcribingChatGpt, useRecordingEngineGroups } from "./recordingEngines";
import { startTranscription } from "./startTranscription";
import { useRecordingRead } from "./useRecordingRead";

/**
 * The exception to the saved settings: transcribe this recording again with another engine or
 * language, chosen in the page's menu. Correction and Words follow the saved settings.
 */
export function TranscribeAgainMenu({
  project,
  source,
  previousId,
  sessionType,
  disabled = false,
  onStarted,
}: {
  project: string;
  source: string;
  previousId?: string | undefined;
  sessionType?: RecordingSessionType | undefined;
  disabled?: boolean;
  onStarted: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const saved =
    usePrimarySettings((settings) => settings.recordingDefaults) ?? DEFAULT_RECORDING_DEFAULTS;
  const [language, setLanguage] = useState(saved.language ?? "auto");
  const environmentId = usePrimaryEnvironmentId();
  const providers = useEnvironmentProviders();
  const chatgpt = transcribingChatGpt(
    resolveChatGptConnection(environmentId ? (providers.get(environmentId) ?? []) : []).signedIn,
  );
  const inventory = useRecordingRead(disabled ? "" : `${project}:${language}`, (signal) =>
    transcriptionCommand("inventory", project, { language }, signal),
  );
  const groups = useRecordingEngineGroups({
    chatgpt,
    local: (inventory.data?.local ?? []).filter(({ installed }) => installed),
    cloud: (inventory.data?.cloud ?? []).map((engine) => ({
      id: engine.id,
      model: engine.model,
      account:
        engine.origin && URL.canParse(engine.origin)
          ? new URL(engine.origin).host
          : (engine.accountName?.trim() ?? engine.provider),
    })),
  });
  const languages = [...new Set(["auto", saved.language ?? "auto", "en", "he", "ar"])];
  const run = async (engine: RecordingEngineSelection) => {
    try {
      const outcome = await startTranscription(project, [source], {
        engine,
        language,
        ...(previousId ? { previousId } : {}),
        ...(sessionType ? { sessionType } : {}),
      });
      if (outcome === "no-engine")
        toastManager.add({ type: "error", title: gt`This engine is unavailable` });
      onStarted();
    } catch {
      toastManager.add({ type: "error", title: gt`Could not start the transcription` });
    }
  };
  return (
    <MenuSub>
      <MenuSubTrigger disabled={disabled}>{gt`Transcribe again`}</MenuSubTrigger>
      <MenuSubPopup>
        <MenuSub>
          <MenuSubTrigger>
            {gt`Language`}
            <span className="ms-auto ps-3 text-muted-foreground">
              {language === "auto" ? gt`Automatic` : speechLanguageLabel(language, locale)}
            </span>
          </MenuSubTrigger>
          <MenuSubPopup>
            <MenuRadioGroup value={language} onValueChange={(value) => setLanguage(String(value))}>
              {languages.map((code) => (
                <MenuRadioItem key={code} value={code}>
                  {code === "auto" ? gt`Automatic` : speechLanguageLabel(code, locale)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubPopup>
        </MenuSub>
        {groups.map((group) => (
          <MenuGroup key={group.key}>
            <MenuSeparator />
            <MenuGroupLabel>{group.label}</MenuGroupLabel>
            {group.options.map((option) => (
              <MenuItem key={option.key} onClick={() => void run(option.selection)}>
                {option.label}
              </MenuItem>
            ))}
          </MenuGroup>
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}
