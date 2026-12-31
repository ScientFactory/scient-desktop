import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useThreadShell } from "~/state/entities";
import {
  ASSISTANT_CITATION_MAX_COMMENT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { T, useGT, Var } from "gt-react";
import { useImperativeHandle, useRef, useState, type Ref } from "react";
import { flushSync } from "react-dom";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { isMacPlatform } from "~/lib/utils";
import { textDirection } from "~/textDirection";

// SCIENT-FORK:START
import { ScientVoiceCommentControl } from "~/scient/voice/ScientVoiceCommentControl";
import { FieldDictationMeter } from "~/scient/voice/useFieldDictation";
import { buildVoiceDraftReplacement } from "~/scient/voice/voiceComposerInsert";
import { useVoiceRecording, isRecordingFor } from "~/scient/voice/voiceRecording";
// SCIENT-FORK:END

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { assistantCitationCommentChanged } from "./assistantCitationCommentDismissal";

/** Lets the popover settle the editor's draft when the popover itself is dismissed. */
export type AssistantCitationCommentEditorHandle = {
  // SCIENT-FORK: no `finish`; Scient's voice comment control owns dictation (scient/voice).
  /** True when the comment has unsaved changes, after asking whether to discard them. */
  confirmDiscard: () => boolean;
};

export function AssistantCitationCommentEditor({
  citation,
  mode = "edit",
  inputRef,
  onSubmit,
  onSubmitAndSend,
  onCancel,
  onDraftChange,
  editorRef,
}: {
  citation: Pick<AssistantCitation, "comment" | "environmentId"> &
    Partial<Pick<AssistantCitation, "threadId">>;
  mode?: "create" | "edit";
  inputRef?: Ref<HTMLTextAreaElement>;
  onSubmit: (comment: string) => boolean;
  onSubmitAndSend?: (comment: string) => boolean;
  onCancel: () => void;
  onDraftChange?: (comment: string) => void;
  editorRef?: Ref<AssistantCitationCommentEditorHandle>;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const sourceThread = useThreadShell(
    citation.threadId ? scopeThreadRef(citation.environmentId, citation.threadId) : null,
  );
  const [comment, setComment] = useState(citation.comment ?? "");
  // SCIENT-FORK:START
  const [voiceOwnerKey, setVoiceOwnerKey] = useState<string | null>(null);
  const voiceBusy = voiceOwnerKey !== null;
  const recording = useVoiceRecording();
  const recordingId =
    recording?.phase === "recording" && recording.ownerKey === voiceOwnerKey ? recording.id : null;
  const finishDictationRef = useRef<() => void>(null);
  // Save or Send pressed before the words arrived; it goes on once they do.
  const submitDictatedRef = useRef<((comment: string) => void) | null>(null);
  const onVoiceBusyChange = (busy: boolean, ownerKey: string) => {
    if (!busy) submitDictatedRef.current = null;
    setVoiceOwnerKey(busy ? ownerKey : null);
  };
  // SCIENT-FORK:END
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(inputRef, () => textareaRef.current!, []);
  const confirmDiscard = () => {
    if (!assistantCitationCommentChanged(comment, citation.comment)) return false;
    flushSync(() => setConfirmingDiscard(true));
    keepEditingRef.current?.focus();
    return true;
  };
  const cancel = () => {
    if (!confirmDiscard()) onCancel();
  };
  // The textarea keeps its caret and selection while blurred, so focusing it resumes exactly there.
  const keepEditing = () => {
    flushSync(() => setConfirmingDiscard(false));
    textareaRef.current?.focus();
  };
  useImperativeHandle(editorRef, () => ({ confirmDiscard }));
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const submissionBlocked = voiceBusy || commentTooLong;
  const saveShortcut = "↵";
  const sendShortcut = isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";
  const canSend = onSubmitAndSend !== undefined && !commentTooLong;
  const submit = () => {
    if (!submissionBlocked) onSubmit(comment);
  };
  const submitAndSend = () => {
    if (submissionBlocked) return;
    if (onSubmitAndSend) {
      onSubmitAndSend(comment);
    } else {
      onSubmit(comment);
    }
  };
  // SCIENT-FORK:START
  const press = (submitComment: (comment: string) => void) => {
    if (!voiceBusy) {
      if (!commentTooLong) submitComment(comment);
      return;
    }
    submitDictatedRef.current = submitComment;
    finishDictationRef.current?.();
    // Pressed as the microphone opened, which ends nothing: a later stop must not submit.
    if (isRecordingFor(voiceOwnerKey)) submitDictatedRef.current = null;
  };
  // SCIENT-FORK:END
  const submitLabel =
    mode === "create" ? gt`Add to chat` : gt({ context: "verb, saves the comment" })`Save`;
  const keyboardDescription =
    mode === "create"
      ? gt`Enter to add the citation to chat; Command/Ctrl+Enter to add and send; Shift+Enter for a new line.`
      : gt`Enter to save the citation comment; Command/Ctrl+Enter to save and send; Shift+Enter for a new line.`;

  const activeProviderInstanceId =
    sourceThread?.modelSelection?.instanceId ?? sourceThread?.providerInstanceId;
  return (
    <div
      data-citation-comment-editor="true"
      // SCIENT-FORK: the levels take the place of the ghost text.
      className={recordingId ? "relative [&_textarea]:placeholder:text-transparent" : undefined}
      aria-busy={voiceBusy || undefined}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
            return;
          }
          if (confirmingDiscard) keepEditing();
          else cancel();
        }
      }}
    >
      <textarea
        ref={textareaRef}
        aria-label={gt`Comment on selected text`}
        aria-description={keyboardDescription}
        aria-invalid={commentTooLong || undefined}
        placeholder={gt`Add an optional comment...`}
        rows={2}
        dir={textDirection(comment)}
        className="field-sizing-content block max-h-40 min-h-16 w-full resize-none bg-transparent px-1 py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
        value={comment}
        // Only user input ends the question; dictation focuses the field programmatically when it lands.
        onChange={(event) => {
          setConfirmingDiscard(false);
          setComment(event.currentTarget.value);
          onDraftChange?.(event.currentTarget.value);
        }}
        onPointerDown={() => flushSync(() => setConfirmingDiscard(false))}
        // Late dictation refocuses the field; keep the question in control so Enter cannot save it.
        onFocus={() => {
          if (confirmingDiscard) keepEditingRef.current?.focus();
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.altKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            if (event.repeat) return;
            if (event.metaKey || event.ctrlKey) {
              submitAndSend();
            } else {
              submit();
            }
          }
        }}
      />
      {/* SCIENT-FORK: the microphone's levels show in the empty comment. */}
      {comment === "" ? <FieldDictationMeter recordingId={recordingId} inset="flush" /> : null}
      {commentTooLong ? (
        <p role="status" className="pt-1 text-xs text-destructive">
          <T>
            Comments can contain up to{" "}
            <Var>{ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString(locale)}</Var> characters.
          </T>
        </p>
      ) : null}
      {/* SCIENT-FORK: the question gets its own line; the footer row is too narrow beside the voice control. */}
      {confirmingDiscard ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          <T>Discard your comment?</T>
        </p>
      ) : null}
      <div
        data-citation-comment-footer="true"
        className="mt-2 flex min-w-0 flex-wrap items-center justify-end gap-2"
      >
        <ScientVoiceCommentControl
          // While it records, on its own line above Cancel and Save.
          className={voiceBusy ? "min-w-0 basis-full" : ""}
          levels={comment.length > 0}
          finishRef={finishDictationRef}
          disabled={commentTooLong}
          environmentId={citation.environmentId}
          {...(activeProviderInstanceId ? { activeProviderInstanceId } : {})}
          projectId={sourceThread?.projectId ?? null}
          onBusyChange={onVoiceBusyChange}
          onTranscript={(transcript) => {
            const replacement = buildVoiceDraftReplacement(comment, transcript).replacement;
            setComment(replacement);
            onDraftChange?.(replacement);
            const submitDictated = submitDictatedRef.current;
            submitDictatedRef.current = null;
            if (submitDictated && replacement.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) {
              submitDictated(replacement);
              return;
            }
            queueMicrotask(() => textareaRef.current?.focus({ preventScroll: true }));
          }}
        />
        {confirmingDiscard ? (
          <div className="flex gap-2">
            <Button variant="destructive-outline" size="xs" onClick={onCancel}>
              <T>Discard</T>
            </Button>
            <Button ref={keepEditingRef} size="xs" onClick={keepEditing}>
              <T>Keep editing</T>
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Button
              variant="ghost-muted"
              size="xs"
              // Escape cancels; keep Tab from the comment on Save so Enter cannot discard a new citation.
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onClick={cancel}
            >
              <T>Cancel</T>
            </Button>
            <SharedTooltipTrigger
              disabled={commentTooLong}
              label={gt`Save to composer (${{ shortcut: saveShortcut }})`}
              // Above, it would cover the comment: Save can open under the pointer that clicked Cite.
              side="bottom"
              render={
                <Button
                  size="xs"
                  disabled={commentTooLong}
                  onPointerDown={(event) => event.preventDefault()}
                  data-citation-save=""
                  onClick={() => press(onSubmit)}
                />
              }
            >
              {commentTooLong ? (
                gt`Shorten comment`
              ) : (
                <>
                  {submitLabel}
                  {canSend ? (
                    <span aria-hidden="true" className="text-primary-foreground/70">
                      {saveShortcut}
                    </span>
                  ) : null}
                </>
              )}
            </SharedTooltipTrigger>
            {canSend ? (
              <SharedTooltipTrigger
                label={gt`Save and send (${{ shortcut: sendShortcut }})`}
                side="bottom"
                render={
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={commentTooLong}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => press(onSubmitAndSend)}
                  />
                }
              >
                {gt({ context: "verb, saves the citation comment and sends the message" })`Send`}
                <span aria-hidden="true" className="text-muted-foreground">
                  {sendShortcut}
                </span>
              </SharedTooltipTrigger>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
