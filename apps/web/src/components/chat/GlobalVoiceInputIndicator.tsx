import { useGT, useMessages } from "gt-react";
// SCIENT-FORK:START — a recording held for a sign-in, and Retries that went to the clipboard.
import { useLayoutEffect, useRef } from "react";
import { CopiedTranscriptPill } from "../../scient/voice/CopiedTranscriptPill";
// SCIENT-FORK:END
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

import { useVoiceTranscriptionDestination } from "../../speech/useEnvironmentSpeechInput";
import {
  IDLE_VOICE_STATE,
  // SCIENT-FORK:START
  holdVoiceInputForSignIn,
  releaseVoiceInputSignInHolds,
  // SCIENT-FORK:END
  useRetainedVoiceInputSession,
  useVoiceInputSessionSnapshot,
  useVoiceOwnerPresented,
} from "../../speech/voiceInputSession";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { resolveSpeechPresentation, StopGlyph, useQuietNoSpeech } from "./ComposerSpeechButton";
import { VoiceInputErrorPill } from "./VoiceInputErrorPill";
import { VOICE_LEVEL_PILL_METER, VOICE_LEVEL_PILL_SURFACE } from "./VoiceInputPill";
import { VoiceLevelLine } from "./VoiceLevelLine";

/**
 * Keeps the chosen destination's dictation alive across navigation and, while the draft it
 * records into is off screen, names that draft so it can be stopped or returned to.
 */
export function GlobalVoiceInputIndicator({ hidden = false }: { hidden?: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const { session } = useRetainedVoiceInputSession(useVoiceTranscriptionDestination());
  // SCIENT-FORK:START
  const { state, target, scientCopies = [] } = useVoiceInputSessionSnapshot(session);
  // SCIENT-FORK:END
  const presented = useVoiceOwnerPresented(target?.ownerKey ?? null);
  // The draft's own composer shows this note while it is on screen; off screen it shows here.
  const heardNothing = useQuietNoSpeech(
    hidden || presented || !session ? IDLE_VOICE_STATE : state,
    () => session?.cancel(),
  );
  // SCIENT-FORK:START — while Settings covers the window, a recording kept for a sign-in stays,
  // whatever Settings closes behind it; back from Settings it is the person's again. The window's
  // own indicator is hidden while Settings is open; the one inside Settings never is. A layout
  // effect, so the hold is in place before the editors Settings closes release their recordings.
  const wasHidden = useRef(hidden);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a sign-in recording while Settings covers the window
  useLayoutEffect(() => {
    if (!wasHidden.current && hidden) holdVoiceInputForSignIn();
    if (wasHidden.current && !hidden) releaseVoiceInputSignInHolds();
    wasHidden.current = hidden;
  }, [hidden]);
  // A recording on screen or under way keeps its own pill; copies wait behind it.
  if (
    !hidden &&
    session &&
    scientCopies.length > 0 &&
    (!target || state.phase === "idle" || presented)
  ) {
    return (
      <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex flex-col items-center gap-2 px-4">
        {scientCopies.map((copy) => (
          <div key={copy.id} className="pointer-events-auto [-webkit-app-region:no-drag]">
            <CopiedTranscriptPill session={session} copy={copy} />
          </div>
        ))}
      </div>
    );
  }
  // SCIENT-FORK:END
  if (hidden || !session || !target || state.phase === "idle" || presented) return null;
  const recording = state.phase === "recording";
  const threadLabel = target.label ?? gt`Untitled thread`;
  const status =
    target.attachRecording && state.phase === "transcribing"
      ? gt`Saving…`
      : (resolveSpeechPresentation(state, null, m).status ?? "");

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-100 flex justify-center px-4">
      <div
        className={cn(
          VOICE_LEVEL_PILL_SURFACE,
          "pointer-events-auto flex max-w-full items-center gap-1 rounded-full p-0.5 [-webkit-app-region:no-drag]",
          // Drops into place from the top of the window, as the composer's capsule rises.
          "origin-top transition-[opacity,translate,scale] duration-260 ease-out starting:-translate-y-[3px] starting:scale-94 starting:opacity-0 motion-reduce:transition-none",
        )}
      >
        {state.phase === "error" ? (
          <Button
            type="button"
            size="sm-pill"
            variant="ghost"
            disabled={!target.open}
            onClick={() => target.open?.()}
            className="min-w-0 shrink"
          >
            <span className="truncate" dir={textDirection(threadLabel)}>
              {threadLabel}
            </span>
          </Button>
        ) : (
          // The level is the whole face of the pill, drawn as the composer's but shorter, so it
          // clears the header; the thread it records into is its tooltip.
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="sm-pill"
                variant="ghost"
                disabled={!target.open}
                onClick={() => target.open?.()}
                className="shrink-0"
              />
            }
            label={threadLabel}
          >
            <span className="sr-only">{threadLabel}</span>
            <VoiceLevelLine
              subscribe={session.subscribeLevel}
              history={session.getLevelHistory()}
              fadeEdges="symmetric"
              className={cn(VOICE_LEVEL_PILL_METER, "w-28 text-foreground")}
            />
          </SharedTooltipTrigger>
        )}
        {heardNothing ? (
          <span role="status" className="px-3 text-sm text-muted-foreground">
            {gt`No speech heard`}
          </span>
        ) : state.phase === "error" ? (
          <VoiceInputErrorPill
            error={state.error}
            errorAction={
              target.attachRecording && state.errorAction === "retry" ? null : state.errorAction
            }
            errorCode={state.errorCode}
            onRetry={() => void session.start(target)}
            // SCIENT-FORK:START — the person's own ×, even while Sign in holds the recording.
            onDismiss={() => session.scientDismiss()}
            // SCIENT-FORK:END
          />
        ) : recording ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm-pill"
                variant="ghost"
                aria-label={gt`Stop voice input`}
                onClick={() => void session.stop()}
                className="shrink-0"
              />
            }
            label={gt`Stop voice input`}
          >
            <StopGlyph />
          </SharedTooltipTrigger>
        ) : (
          <span
            role="status"
            aria-label={status}
            className="flex size-8 shrink-0 items-center justify-center sm:size-7"
          >
            <Spinner aria-hidden size="sm" tone="muted" />
          </span>
        )}
        {state.phase === "post-processing" ? (
          <Button
            type="button"
            size="sm-pill"
            variant="ghost"
            onClick={() => session.skipPostProcessing()}
            className="shrink-0"
          >
            {gt({ context: "verb, skips cleaning up the transcript" })`Skip`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
