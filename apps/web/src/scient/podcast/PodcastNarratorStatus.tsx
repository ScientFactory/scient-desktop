import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { Button } from "~/components/ui/button";
import { ensureClientSettingsHydrated } from "~/hooks/useSettings";
import { podcastCloudProviderNames } from "./podcastNarrator";
import type { PodcastAudio } from "./usePodcastAudio";

export function PodcastNarratorStatus({ audio }: { audio: PodcastAudio }) {
  const gt = useGT();
  const { narrator, narratorIssue, unavailable, cloudChoices } = audio;
  const cloudName =
    narrator.kind === "cloud"
      ? podcastCloudProviderNames[narrator.provider]
      : narrator.kind === "grok"
        ? podcastCloudProviderNames.xai
        : null;
  const cloudSettings =
    narratorIssue === "cloud-unselected" ||
    narratorIssue === "key-disconnected" ||
    narratorIssue === "cloud-unsupported";
  return (
    <div className="grid justify-items-start gap-1 text-xs text-muted-foreground">
      {cloudName && !unavailable && (
        <p>{gt`Narration sends the script to ${{ provider: cloudName }}.`}</p>
      )}
      {unavailable && <p role="status">{unavailable}</p>}
      {cloudSettings && (
        <Link className="underline" to="/settings/transcription" hash="podcast-cloud-key">
          {gt`Manage cloud narration`}
        </Link>
      )}
      {(narratorIssue === "off" ||
        narratorIssue === "chatgpt-unsupported" ||
        narratorIssue === "desktop-model-unavailable") && (
        <Link className="underline" to="/settings/transcription" hash="podcast-narration-model">
          {gt`Open narration settings`}
        </Link>
      )}
      {(narratorIssue === "phonon-unavailable" || narratorIssue === "grok-unavailable") && (
        <Link className="underline" to="/settings/providers">
          {gt`Manage Scient Agent`}
        </Link>
      )}
      {narratorIssue === "key-check-failed" && (
        <Button type="button" size="xs" variant="outline" onClick={cloudChoices.refresh}>
          {gt`Check again`}
        </Button>
      )}
      {narratorIssue === "settings-failed" && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void ensureClientSettingsHydrated().catch(() => undefined)}
        >
          {gt`Retry loading settings`}
        </Button>
      )}
    </div>
  );
}
