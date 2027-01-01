import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { SquareIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { textDirection } from "../../textDirection";
import { VoiceElapsed } from "./VoiceElapsed";
import type { VoiceDraftOrigin } from "./voiceDraftDelivery";
import { useVoiceDraftJobs } from "./voiceProcessing";
import {
  commitVoiceRecording,
  usePresentedVoiceOwners,
  useVoiceRecording,
  type VoiceRecordingView,
} from "./voiceRecording";

/** Dictation whose own composer is off screen: which thread it belongs to, a way back, and Stop. */
export function VoiceRecordingIndicator({
  hidden = false,
  overModal = false,
}: {
  readonly hidden?: boolean;
  /** Above a modal rather than below the thread's header, whose title it must not cover. */
  readonly overModal?: boolean;
}) {
  const recording = useVoiceRecording();
  const jobs = useVoiceDraftJobs();
  const presented = usePresentedVoiceOwners();
  if (hidden) return null;
  const away =
    recording?.origin && recording.phase === "recording" && !presented.has(recording.ownerKey)
      ? { recording, origin: recording.origin }
      : null;
  const awayJobs = [...jobs.values()].flatMap(({ id, ownerKey, origin }) =>
    origin && !presented.has(ownerKey) ? [{ id, origin }] : [],
  );
  if (!away && awayJobs.length === 0) return null;
  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 z-100 flex flex-col items-center gap-1 px-4",
        overModal ? "top-3" : "top-[calc(var(--workspace-topbar-height)+--spacing(1))]",
      )}
    >
      {away ? <AwayRecording recording={away.recording} origin={away.origin} /> : null}
      {awayJobs.map(({ id, origin }) => (
        <AwayPill key={id} origin={origin} icon={<Spinner size="sm" aria-hidden="true" />}>
          <span className="shrink-0 pe-2.5 text-muted-foreground text-xs" role="status">
            <T>Transcribing…</T>
          </span>
        </AwayPill>
      ))}
    </div>
  );
}

function AwayRecording({
  recording,
  origin,
}: {
  readonly recording: VoiceRecordingView;
  readonly origin: VoiceDraftOrigin;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const stop = () => commitVoiceRecording(recording.id, false);
  const shortcutLabel = useDictationShortcut({
    keybindings,
    terminalOpen: false,
    disabled: false,
    // Escape keeps its meaning in what is on screen; a recording made elsewhere is not discarded.
    menuOpen: true,
    speech: {
      available: true,
      state: { phase: recording.phase },
      start: () => Promise.resolve(),
      stop,
      cancel: () => undefined,
      bindRecording: () => ({ stop, cancel: () => undefined }),
    },
  });
  const label = gt`Stop and insert`;
  return (
    <AwayPill
      origin={origin}
      icon={<span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive" />}
    >
      <VoiceElapsed startedAt={recording.startedAt} />
      <SharedTooltipTrigger
        render={
          <Button
            aria-label={label}
            className="shrink-0"
            onClick={() => void stop()}
            size="icon-sm-pill"
            variant="ghost"
          />
        }
        label={
          <>
            {label}
            {shortcutLabel ? ` (${shortcutLabel})` : ""}
          </>
        }
      >
        <SquareIcon className="fill-current" />
      </SharedTooltipTrigger>
    </AwayPill>
  );
}

function AwayPill({
  origin,
  icon,
  children,
}: {
  readonly origin: VoiceDraftOrigin;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const title = origin.title || gt`Untitled thread`;
  return (
    <div
      className="pointer-events-auto flex max-w-full items-center gap-1 rounded-full bg-popover p-0.5 shadow-lg/5 [-webkit-app-region:no-drag]"
      data-scient-voice-away="true"
    >
      <Button
        aria-label={gt`Return to ${{ title }}`}
        className="min-w-0 shrink"
        onClick={origin.open}
        size="sm-pill"
        variant="ghost"
      >
        {icon}
        <span className="max-w-64 truncate" dir={textDirection(title)}>
          {title}
        </span>
      </Button>
      {children}
    </div>
  );
}
