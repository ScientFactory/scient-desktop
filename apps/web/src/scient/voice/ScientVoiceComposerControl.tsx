import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { useVoiceLanguageLabels } from "./useVoiceLanguageLabels";
// Thin composer presentation for Scient-owned local voice dictation.
import { T, useGT, Var } from "gt-react";
// Async lifecycle and stale-operation protection live in the controller hook;
// this component only renders the current state into one explicit footer slot.

import {
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
} from "react";
import {
  ArrowUpIcon,
  CircleAlertIcon,
  CopyIcon,
  CornerDownLeftIcon,
  DownloadIcon,
  Loader2Icon,
  MicIcon,
  SlidersHorizontalIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { Link } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";

import { ComposerControl, ComposerControlIcon } from "../../components/chat/ComposerControl.tsx";
import { Badge } from "../../components/ui/badge.tsx";
import { desktopPlatform, MicrophoneHelp } from "../permissions/PermissionHelp";
import { Button } from "../../components/ui/button.tsx";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover.tsx";
import {
  Tooltip,
  TooltipPopup,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { cn } from "../../lib/utils.ts";
import { buildVoiceWaveformLevels, VOICE_WAVEFORM_LEVEL_COUNT } from "./voiceWaveform.ts";
import { useDictationShortcut } from "../../speech/useDictationShortcut";
import { useScientAnalyticsView } from "../analytics/client";
import { dictationTakesEnter } from "./dictationEnter.ts";
import { useDictationSetup } from "./useDictationSetup.ts";
import type { VoiceSetupSnapshot } from "./voiceClient.ts";
import {
  useScientVoiceController,
  type ScientVoiceController,
} from "./useScientVoiceController.ts";
import { VoiceElapsed } from "./VoiceElapsed.tsx";
import { hasReadySelectedVoiceModel } from "./voiceModelReadiness.ts";
import { isDictating, NO_SPEECH_NOTE_MS } from "./dictationPhases.ts";
import { useVoiceRecordingLevels } from "./voiceRecording.ts";
import type { VoiceDraftOrigin } from "./voiceDraftDelivery.ts";

export interface ScientVoiceComposerControlProps {
  readonly disabled?: boolean;
  /** The chat's computer is not connected; dictation stays on while another one can transcribe. */
  readonly environmentUnavailable?: boolean;
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId | null;
  /** Composer draft that committed dictation lands in, even after leaving. */
  readonly draftOrigin?: VoiceDraftOrigin | null;
  /** Field that local (non-draft) dictation belongs to; see the controller. */
  readonly localFieldKey?: string | null;
  /** `ownerKey` names this dictation's provisional text; see `useVoiceLiveText`. */
  readonly onBusyChange?: (busy: boolean, ownerKey: string) => void;
  readonly onTranscript: (text: string) => void;
  readonly onRequestSubmit?: () => void;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly activeProviderInstanceId?: ProviderInstanceId;
  readonly shortcut?: {
    readonly keybindings: ResolvedKeybindingsConfig;
    readonly terminalOpen: boolean;
    readonly isModelPickerOpen: () => boolean;
    readonly menuOpen?: boolean;
    readonly targetRef?: React.RefObject<HTMLElement | null>;
  };
  readonly presentation?: "composer" | "compact";
  /** Citation fields require a ready model to start, but keep their recording on sign-out. */
  readonly modelReady?: boolean;
  /** The microphone belongs to another recording that dictation does not own. */
  readonly microphoneTaken?: boolean;
  /** False while this control's thread is mounted but off screen. */
  readonly presented?: boolean;
  /** False where the field being filled shows the microphone's levels itself. */
  readonly levels?: boolean;
  /** Ends the recording and inserts it. */
  readonly finishRef?: Ref<() => void>;
}

function formatModelSize(byteSize: number): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- a size with its unit symbol
  return `~${Math.round(byteSize / 1024 / 1024)} MiB`;
}

function barHeight(level: number): number {
  return Math.max(3, Math.min(26, Math.round(level * 110)));
}

const WAVEFORM_BAR_KEYS = Array.from(
  { length: VOICE_WAVEFORM_LEVEL_COUNT },
  (_, index) => `scient-voice-waveform-${index}`,
);

export function DictationWaveform({
  recordingId,
}: {
  readonly recordingId: string | null;
}): ReactNode {
  const levels = useVoiceRecordingLevels(recordingId);
  return (
    <div
      data-scient-voice-waveform="true"
      dir="ltr"
      className="flex h-7 min-w-0 flex-1 items-center justify-end overflow-hidden"
      aria-hidden="true"
    >
      <div className="flex min-w-full shrink-0 items-center gap-0.5">
        {buildVoiceWaveformLevels(levels).map((level, index) => (
          <span
            key={WAVEFORM_BAR_KEYS[index]}
            className="w-0.5 shrink-0 rounded-full bg-primary/60"
            style={{ height: barHeight(level) }}
          />
        ))}
      </div>
    </div>
  );
}

/** What went wrong and the one thing that fixes it, beside the microphone. */
function VoiceFailure({
  controller,
  disabled,
}: {
  readonly controller: ScientVoiceController;
  readonly disabled: boolean;
}): ReactNode {
  const gt = useGT();
  const { errorMessage, errorKind, heardText, retry } = controller;
  const heardNothing = errorKind === "no-speech";
  const clearError = useEffectEvent(controller.clearError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer clears the "no speech" note
  useEffect(() => {
    if (!heardNothing) return;
    const timer = window.setTimeout(clearError, NO_SPEECH_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [heardNothing]);
  const action =
    errorKind === "sign-in" ? (
      <Button render={<Link to="/settings/providers" />} size="xs" variant="ghost-muted">
        <T>Sign in</T>
      </Button>
    ) : errorKind === "settings" ? (
      <Button render={<Link to="/settings/transcription" />} size="xs" variant="ghost-muted">
        <T>Settings</T>
      </Button>
    ) : errorKind === "record-again" ? (
      <Button
        disabled={disabled}
        onClick={() => void controller.activate()}
        size="xs"
        variant="ghost-muted"
      >
        <T>Record again</T>
      </Button>
    ) : null;
  return (
    <>
      {errorMessage === null ? null : heardNothing ? (
        <span className="text-muted-foreground text-xs" role="status">
          {errorMessage}
        </span>
      ) : (
        <VoiceErrorText message={errorMessage} permissionDenied={errorKind === "microphone"} />
      )}
      {action}
      {retry ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                disabled={disabled}
                onClick={() => void retry()}
                size="xs"
                variant="ghost-muted"
              />
            }
          >
            <T>Retry</T>
          </TooltipTrigger>
          <TooltipPopup>
            <T>Transcribe your last recording again</T>
          </TooltipPopup>
        </Tooltip>
      ) : null}
      {heardText ? (
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button onClick={controller.insertHeardText} size="xs" variant="ghost-muted" />
              }
            >
              <T>Recover text</T>
            </TooltipTrigger>
            <TooltipPopup>
              <T>Insert the part that was transcribed</T>
            </TooltipPopup>
          </Tooltip>
          <VoiceTooltipButton
            label={gt`Copy the part that was transcribed`}
            tooltip={<T>Copy the part that was transcribed</T>}
            onClick={() => void navigator.clipboard?.writeText(heardText)}
          >
            <CopyIcon />
          </VoiceTooltipButton>
        </>
      ) : null}
      {(errorMessage !== null && !heardNothing) || heardText ? (
        <VoiceTooltipButton
          label={retry ? gt`Discard recording` : gt({ context: "verb, closes a notice" })`Dismiss`}
          tooltip={
            retry ? gt`Discard recording` : gt({ context: "verb, closes a notice" })`Dismiss`
          }
          onClick={controller.discardFailure}
        >
          <XIcon />
        </VoiceTooltipButton>
      ) : null}
    </>
  );
}

function VoiceErrorText({
  message,
  permissionDenied,
}: {
  readonly message: string;
  readonly permissionDenied: boolean;
}): ReactNode {
  if (permissionDenied && desktopPlatform())
    return (
      <span className="text-xs" role="alert">
        <MicrophoneHelp compact message={message} />
      </span>
    );
  return (
    <TooltipProvider delay={40} closeDelay={0} timeout={300}>
      <div
        className="flex min-w-0 max-w-36 items-center gap-1 text-destructive/80 text-xs sm:max-w-48"
        role="alert"
      >
        <CircleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <Tooltip>
          <TooltipTrigger render={<span className="min-w-0 truncate" />}>{message}</TooltipTrigger>
          <TooltipPopup>{message}</TooltipPopup>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}

interface VoiceModelSetupPickerProps {
  readonly disabled: boolean;
  readonly snapshot: VoiceSetupSnapshot | null;
  readonly onSelect: (modelId: string) => void;
  /** Offers ChatGPT first, through a provider's ChatGPT sign-in. */
  readonly onChooseChatGpt?: (() => void) | undefined;
}

const SETUP_OPTION_CLASS_NAME =
  "group flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-start outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const SETUP_OPTION_ICON_CLASS_NAME =
  "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground group-focus-visible:text-foreground";

function VoiceTooltipButton({
  label,
  tooltip,
  onClick,
  variant = "ghost",
  children,
}: {
  label: string;
  tooltip: ReactNode;
  onClick: () => void;
  variant?: "ghost" | "round-primary";
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button aria-label={label} onClick={onClick} size="icon-sm" variant={variant} />}
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

function VoiceModelSetupPicker({
  disabled,
  snapshot,
  onSelect,
  onChooseChatGpt,
}: VoiceModelSetupPickerProps): ReactNode {
  // Models this computer cannot run are not offered; ChatGPT may still be.
  const { recommendationFor } = useVoiceLanguageLabels();
  const recommendedLanguage = snapshot?.recommendation?.language;
  const recommendedModelId = snapshot?.recommendation?.modelId ?? null;
  const availableModels = snapshot?.runtimeAvailable ? snapshot.models : [];
  const recommended =
    availableModels.find((model) => model.id === recommendedModelId) ??
    availableModels.find((model) => model.id === snapshot?.selectedModelId) ??
    availableModels[0];
  const models = recommended ? [recommended] : [];

  return (
    // The microphone was just pressed: the choices open at once.
    <Popover defaultOpen>
      <PopoverTrigger
        render={
          <ComposerControl disabled={disabled || (models.length === 0 && !onChooseChatGpt)} />
        }
      >
        <ComposerControlIcon icon={MicIcon} />
        <T>Choose voice model</T>
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        className="w-[min(20rem,calc(100vw-1rem))]"
        padding="none"
        side="top"
        sideOffset={8}
      >
        <div className="space-y-1 p-2">
          {models.map((model) => {
            const recommended = model.id === recommendedModelId;
            const downloaded = model.state.state === "ready";
            return (
              <button
                key={model.id}
                className={SETUP_OPTION_CLASS_NAME}
                disabled={disabled}
                onClick={() => onSelect(model.id)}
                type="button"
              >
                <span className="min-w-0 flex-1 space-y-0.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-sm">{model.displayName}</span>
                    {model.grade ? (
                      <Badge size="sm" variant="outline">
                        {model.grade}
                      </Badge>
                    ) : null}
                    {recommended ? (
                      <Badge size="sm" variant="info">
                        {recommendedLanguage ? (
                          recommendationFor(recommendedLanguage)
                        ) : (
                          <T>Recommended</T>
                        )}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="block text-muted-foreground text-xs leading-4">
                    {model.description} ·{" "}
                    {downloaded ? <T>On this computer</T> : formatModelSize(model.byteSize)}
                  </span>
                </span>
                {downloaded ? (
                  <MicIcon className={SETUP_OPTION_ICON_CLASS_NAME} />
                ) : (
                  <DownloadIcon className={SETUP_OPTION_ICON_CLASS_NAME} />
                )}
              </button>
            );
          })}
          {onChooseChatGpt ? (
            <button
              className={SETUP_OPTION_CLASS_NAME}
              disabled={disabled}
              onClick={onChooseChatGpt}
              type="button"
            >
              <span className="min-w-0 flex-1 space-y-0.5">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-sm">ChatGPT</span>
                  <Badge size="sm" variant="info">
                    <T>Nothing to download</T>
                  </Badge>
                </span>
                <span className="block text-muted-foreground text-xs leading-4">
                  <T>Uses your ChatGPT sign-in.</T>
                </span>
              </span>
              <MicIcon className={SETUP_OPTION_ICON_CLASS_NAME} />
            </button>
          ) : null}
        </div>
        {/* Inset like the options above, so its hover never touches the popup's corner. */}
        <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
          <Button
            className="justify-start"
            render={<Link to="/settings/transcription" />}
            size="compact"
            variant="ghost-muted"
          >
            <SlidersHorizontalIcon className="text-current" />
            <T>More models…</T>
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** From the microphone request until the words arrive. */
export function ScientVoiceComposerControl({
  disabled: disabledByHost = false,
  environmentUnavailable = false,
  environmentId,
  projectId,
  draftOrigin = null,
  localFieldKey = null,
  onTranscript,
  onBusyChange,
  onRequestSubmit,
  className,
  ariaLabel,
  shortcut,
  activeProviderInstanceId,
  presentation = "composer",
  modelReady,
  microphoneTaken = false,
  presented = true,
  levels = true,
  finishRef,
}: ScientVoiceComposerControlProps): ReactNode {
  const rootRef = useRef<HTMLDivElement>(null);
  const setup = useDictationSetup({
    environmentId,
    projectId,
    activeProviderInstanceId,
    environmentUnavailable,
  });
  const { engine } = setup;
  const controller = useScientVoiceController({
    ...setup.controller,
    draftOrigin,
    escapeHandledByShortcut: shortcut !== undefined,
    takesEnter: (event) =>
      shortcut?.menuOpen !== true &&
      dictationTakesEnter(
        event.target,
        shortcut?.targetRef?.current ??
          rootRef.current?.closest('form, [data-citation-comment-editor="true"]') ??
          rootRef.current,
      ),
    liveText: presentation === "composer",
    presented,
    localFieldKey,
    onTranscript,
    ...(onRequestSubmit ? { onRequestSubmit } : {}),
  });
  useImperativeHandle(finishRef, () => () => void controller.stop(false));
  const busyElsewhere = controller.busyElsewhere || microphoneTaken;
  const disabled = disabledByHost || setup.disconnected;
  const { ownerKey } = controller;
  const busy = isDictating(controller.phase);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports recording busy state to the parent callback
  useEffect(() => {
    onBusyChange?.(busy, ownerKey);
  }, [busy, onBusyChange, ownerKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports busy=false to the parent callback on unmount
  useEffect(() => () => onBusyChange?.(false, ownerKey), [onBusyChange, ownerKey]);

  // A surface that offers dictation only when it is ready hides it while its engine is not.
  const readyModelBecameUnavailable =
    modelReady === false ||
    (modelReady === true &&
      (engine === "local" || engine === "auto") &&
      (controller.phase === "setup-prompt" ||
        (controller.modelSnapshot !== null &&
          !hasReadySelectedVoiceModel(controller.modelSnapshot)) ||
        (controller.modelSnapshot === null && controller.errorMessage !== null)));
  const shortcutLabel = useDictationShortcut({
    enabled: shortcut !== undefined,
    keybindings: shortcut?.keybindings ?? [],
    terminalOpen: shortcut?.terminalOpen ?? false,
    ...(shortcut ? { isModelPickerOpen: shortcut.isModelPickerOpen } : {}),
    // Escape elsewhere has other meanings; only a dictation in view is discarded by it.
    menuOpen: !presented || (shortcut?.menuOpen ?? false),
    ...(shortcut?.targetRef ? { targetRef: shortcut.targetRef } : {}),
    disabled: disabled || busyElsewhere || !shortcut || readyModelBecameUnavailable,
    speech: {
      available: shortcut !== undefined && setup.available,
      state: { phase: shortcut ? controller.phase : "idle" },
      start: controller.activate,
      stop: () => controller.stop(false),
      cancel: () => void controller.cancel(),
      // This control's own recording, even once the shortcut target is another editor or draft.
      bindRecording: () => controller.startedRecording,
    },
  });
  const unavailable = !setup.available || engine === "off" || readyModelBecameUnavailable;
  const hidden = !busy && !controller.retry && !controller.errorMessage && unavailable;
  useScientAnalyticsView(
    hidden
      ? null
      : {
          name: "work.observed",
          properties: {
            signal: "dictation",
            step: "exposed",
            destination: draftOrigin ? "composer" : "field",
          },
        },
    environmentId,
    "voice-control",
    true,
  );
  if (hidden) return null;
  return (
    <VoiceControlView
      rootRef={rootRef}
      controller={controller}
      disabled={disabled || (!busy && unavailable)}
      busyElsewhere={busyElsewhere}
      shortcutLabel={shortcutLabel}
      presentation={presentation}
      canSend={onRequestSubmit !== undefined}
      levels={levels}
      {...(className ? { className } : {})}
      {...(ariaLabel ? { ariaLabel } : {})}
    />
  );
}

/** One slot for a dictation's every state: the microphone, setup, recording, progress and failure. */
export function VoiceControlView({
  controller,
  rootRef,
  disabled,
  busyElsewhere,
  shortcutLabel,
  presentation,
  canSend = false,
  levels = true,
  className,
  ariaLabel,
}: {
  readonly controller: ScientVoiceController;
  readonly rootRef?: RefObject<HTMLDivElement | null>;
  readonly disabled: boolean;
  readonly busyElsewhere: boolean;
  readonly shortcutLabel: string | null;
  readonly presentation: "composer" | "compact";
  /** Offers to send the draft with what was said. */
  readonly canSend?: boolean;
  /** False where the field being filled shows the microphone's levels itself. */
  readonly levels?: boolean;
  readonly className?: string;
  readonly ariaLabel?: string;
}): ReactNode {
  const gt = useGT();
  const compact = presentation === "compact";
  const busy = isDictating(controller.phase);
  const actionsClassName = cn(
    "flex shrink-0 items-center justify-end gap-2",
    !compact && "w-28 sm:w-25",
  );
  const recordingSurface = busy ? (
    <div
      data-scient-voice-surface="true"
      className="flex min-h-8 w-full min-w-0 items-center gap-2"
    >
      <div data-scient-voice-center="true" className="flex min-w-0 flex-1 justify-center">
        <div
          data-scient-voice-content="true"
          className="flex w-full min-w-0 max-w-[calc(--spacing(0.5)*267)] items-center gap-2"
        >
          {controller.phase === "recording" ? (
            <>
              {levels ? null : <span className="flex-1" />}
              <span
                aria-hidden="true"
                className={cn("flex shrink-0 justify-end", compact ? "ps-1" : "w-9")}
              >
                <span className="size-2 rounded-full bg-destructive" />
              </span>
              {levels ? <DictationWaveform recordingId={controller.recordingId} /> : null}
              <VoiceElapsed startedAt={controller.startedAt} className="min-w-9" />
              <span className="sr-only" role="status">
                <T context="voice recording in progress">Recording</T>
              </span>
            </>
          ) : (
            <>
              <span
                aria-hidden="true"
                className={cn("flex shrink-0 justify-end", compact ? "ps-1" : "w-9")}
              >
                <Loader2Icon className="size-4 animate-spin" />
              </span>
              <span
                data-scient-voice-status="true"
                className="min-w-0 flex-1 text-start font-(family-name:--font-composer,var(--font-sans)) text-sm font-normal text-placeholder/75"
                role="status"
              >
                {controller.phase === "requesting-permission"
                  ? gt`Waiting for microphone access…`
                  : controller.phase === "transcribing"
                    ? controller.waitingForWorker
                      ? gt`Waiting for the recording transcription…`
                      : gt`Transcribing…`
                    : gt`Correcting transcript…`}
              </span>
              {compact ? null : <span aria-hidden="true" className="w-9 shrink-0" />}
            </>
          )}
        </div>
      </div>
      {controller.phase === "recording" ? (
        <TooltipProvider delay={40} closeDelay={0} timeout={300}>
          <div data-scient-voice-actions="true" className={actionsClassName}>
            <VoiceTooltipButton
              label={gt`Cancel recording (Esc)`}
              tooltip={<T>Cancel recording (Esc)</T>}
              onClick={() => void controller.cancel()}
            >
              <XIcon />
            </VoiceTooltipButton>
            <VoiceTooltipButton
              label={gt`Transcribe and insert (Enter)`}
              tooltip={<T>Transcribe and insert (Enter)</T>}
              onClick={() => void controller.stop(false)}
            >
              <CornerDownLeftIcon />
            </VoiceTooltipButton>
            {canSend ? (
              <VoiceTooltipButton
                label={gt`Transcribe and send`}
                tooltip={<T>Transcribe and send</T>}
                onClick={() => void controller.stop(true)}
                variant="round-primary"
              >
                <ArrowUpIcon />
              </VoiceTooltipButton>
            ) : null}
          </div>
        </TooltipProvider>
      ) : (
        <div
          data-scient-voice-actions="true"
          className={cn(
            actionsClassName,
            controller.phase === "correcting" && "w-auto sm:w-auto",
            // Keep Cancel clear of the Insert target while a second click may still arrive.
            canSend &&
              controller.sendWhenReady != null &&
              controller.phase === "transcribing" &&
              "justify-between",
          )}
        >
          {controller.phase === "correcting" ? (
            <Button onClick={controller.useOriginal} size="xs" variant="ghost-muted">
              <T>Use original</T>
            </Button>
          ) : (
            <Button
              aria-label={
                controller.phase === "requesting-permission"
                  ? gt`Cancel microphone request`
                  : gt`Cancel transcription`
              }
              onClick={() => void controller.cancel()}
              size="icon-sm"
              variant="ghost"
            >
              <XIcon />
            </Button>
          )}
          {canSend && controller.sendWhenReady != null ? (
            <Button
              aria-label={gt`Transcribe and send`}
              aria-pressed={controller.sendWhenReady}
              title={controller.sendWhenReady ? gt`Undo` : gt`Transcribe and send`}
              onClick={(event) => {
                // A second click on Send can land on the newly appeared Undo.
                if (event.detail <= 1) controller.setSendWhenReady(!controller.sendWhenReady);
              }}
              size="icon-sm"
              variant="round-primary"
            >
              {controller.sendWhenReady ? <Undo2Icon /> : <ArrowUpIcon />}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  ) : null;

  return (
    <div
      ref={rootRef}
      data-scient-voice-control="true"
      className={cn("flex min-w-0 items-center gap-2", className)}
    >
      {busy ? (
        recordingSurface
      ) : controller.phase === "setup-prompt" ? (
        <div className="flex min-w-0 items-center gap-1.5">
          <VoiceModelSetupPicker
            disabled={disabled}
            onSelect={(modelId) => void controller.setupModel(modelId)}
            snapshot={controller.modelSnapshot}
            onChooseChatGpt={
              controller.chatGptOffered ? () => void controller.chooseChatGpt() : undefined
            }
          />
          <Button
            aria-label={gt`Dismiss voice setup`}
            onClick={controller.dismissSetup}
            size="icon-sm"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </div>
      ) : controller.phase === "downloading" ? (
        <div className="flex items-center gap-2">
          <div aria-live="polite" className="flex items-center gap-2" role="status">
            <Loader2Icon aria-hidden="true" className="size-4 shrink-0 animate-spin" />
            <span className="text-muted-foreground text-xs">
              <T>
                Downloading voice model… <Var>{controller.downloadPercent}</Var>%
              </T>
            </span>
          </div>
          <TooltipProvider delay={40} closeDelay={0} timeout={300}>
            <VoiceTooltipButton
              label={gt`Cancel voice setup`}
              tooltip={<T>Cancel voice setup</T>}
              onClick={() => void controller.cancel()}
            >
              <XIcon />
            </VoiceTooltipButton>
          </TooltipProvider>
        </div>
      ) : (
        <>
          <ComposerControl
            aria-label={ariaLabel ?? gt`Dictate a voice message`}
            title={
              busyElsewhere
                ? gt`Another recording is using the microphone`
                : shortcutLabel
                  ? gt`Dictate (${{ shortcut: shortcutLabel }})`
                  : undefined
            }
            disabled={disabled || busyElsewhere || controller.phase !== "idle"}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => void controller.activate()}
          >
            <ComposerControlIcon icon={MicIcon} />
          </ComposerControl>
          <VoiceFailure controller={controller} disabled={disabled || busyElsewhere} />
        </>
      )}
    </div>
  );
}
