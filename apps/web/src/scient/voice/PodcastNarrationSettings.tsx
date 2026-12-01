import { useGT } from "gt-react";
import { AudioLinesIcon } from "lucide-react";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { TranscriptionSelect } from "./TranscriptionSelect";
import {
  PodcastSpeechModelSetup,
  supportsPodcastModelManagement,
} from "../podcast/PodcastSpeechModelSetup";

export function PodcastNarrationSettings() {
  const gt = useGT();
  const narrationModel = useClientSettings((settings) => settings.podcastSpeechModel);
  const narrationModels = [
    {
      value: "q8",
      label: gt("Kokoro-82M"),
      description: gt("English podcast narration · about 96 MB"),
    },
    {
      value: "fp32",
      label: gt("Kokoro-82M full precision"),
      description: gt("English podcast narration · about 329 MB"),
    },
  ] as const;
  return (
    <SettingsSection
      title={gt("Text to speech")}
      icon={<AudioLinesIcon className="size-4 text-muted-foreground" />}
    >
      <SettingsRow
        id="podcast-narration-model"
        title={gt("Narrate podcasts with")}
        description={gt(
          "Generate audio uses this local model for podcast narration. It downloads on first use.",
        )}
        descriptionSize="compact"
        control={
          <div className="w-full @min-[32rem]/settings-row:w-60">
            <TranscriptionSelect
              label={gt("Narrate podcasts with")}
              value={narrationModel}
              options={narrationModels}
              onChange={(podcastSpeechModel) => void updateClientSettings({ podcastSpeechModel })}
              width="fluid"
            />
          </div>
        }
      />
      {supportsPodcastModelManagement() &&
        narrationModels.map(({ value, label, description }) => (
          <SettingsRow
            key={value}
            id={`podcast-model-${value}`}
            title={label}
            description={description}
            control={<PodcastSpeechModelSetup model={value} />}
          />
        ))}
    </SettingsSection>
  );
}
