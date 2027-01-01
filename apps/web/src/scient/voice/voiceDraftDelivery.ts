// Fix the origin at stop; never choose a destination from the current route/composer. Deliver
// through the origin's registered endpoint or draft store, and recheck that endpoint in the frame
// that submits Send.

import type { Dictation } from "./dictationMeasure";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import {
  isQueuedRunEditDraftId,
  useComposerDraftStore,
  type ComposerThreadTarget,
} from "../../composerDraftStore.ts";
import { getMessages, msg } from "gt-react";

import { getClientSettings } from "../../hooks/useSettings";
import { composerAttachmentCancelGeneration } from "../../components/chat/preparingComposerImages";
import { stackedThreadToast, toastManager } from "../../components/ui/toast.tsx";
import type { MessageResolver } from "../../i18n/messages.ts";
import { buildVoiceDraftReplacement } from "./voiceComposerInsert.ts";

export interface VoiceDraftOrigin {
  /** `composerTargetKey` of the target: environment-scoped for server threads. */
  readonly key: string;
  readonly target: ComposerThreadTarget;
  /**
   * Environment at the stop click. A new-thread draft keeps its DraftId when
   * its machine changes, so the key alone does not pin the environment.
   */
  readonly environmentId: EnvironmentId;
  readonly title: string | null;
  readonly open: () => void;
}

/** What a mounted composer offers for its own ordinary draft. */
export interface VoiceDraftEndpoint {
  /** False while a question or approval occupies the composer. */
  readonly acceptsDraftText: () => boolean;
  /** The environment the composer would send to now. */
  readonly environmentId: () => EnvironmentId;
  /** Appends to the ordinary draft through the editor; false when it declined. */
  readonly insert: (text: string, measure?: Dictation) => boolean;
  /**
   * True only when `submit` would send now and read this composer before any
   * await: the send path reads the shared composer after its first await, so a
   * navigation during that wait could otherwise send another thread's input.
   */
  readonly canSubmit: () => boolean;
  readonly submit: () => void;
}

export type VoiceDraftNotice =
  | { readonly kind: "added" | "not-sent"; readonly origin: VoiceDraftOrigin }
  | { readonly kind: "unavailable"; readonly text: string }
  | { readonly kind: "failed"; readonly origin: VoiceDraftOrigin; readonly message: string };

const endpoints = new Map<string, VoiceDraftEndpoint>();

export function registerVoiceDraftEndpoint(key: string, endpoint: VoiceDraftEndpoint): () => void {
  endpoints.set(key, endpoint);
  return () => {
    if (endpoints.get(key) === endpoint) endpoints.delete(key);
  };
}

function hasVoiceDraftEndpoint(key: string): boolean {
  return endpoints.has(key);
}

/** Appends to the origin's stored draft; false when that draft no longer exists. */
export function appendVoiceTranscriptToStoredDraft(
  target: ComposerThreadTarget,
  text: string,
): boolean {
  const store = useComposerDraftStore.getState();
  // A closed new-thread draft has no session; writing would leave an orphan no
  // route can show. Server threads keep their own draft key. A queued-message edit
  // takes the transcript while its draft is still open.
  if (
    typeof target === "string" &&
    (isQueuedRunEditDraftId(target)
      ? store.getComposerDraft(target) === null
      : store.getDraftSession(target) === null)
  )
    return false;
  const current = store.getComposerDraft(target)?.prompt ?? "";
  store.setPrompt(
    target,
    buildVoiceDraftReplacement(current, text, getClientSettings().composerRichTextEnabled)
      .replacement,
  );
  return true;
}

export interface VoiceDraftDeliveryDependencies {
  readonly scheduleFrame: (callback: () => void) => void;
  readonly appendToStoredDraft: (target: ComposerThreadTarget, text: string) => boolean;
  readonly notify: (notice: VoiceDraftNotice) => void;
}

function showVoiceDraftNotice(notice: VoiceDraftNotice): void {
  void getMessages().then((m) => addVoiceDraftToast(notice, m));
}

function addVoiceDraftToast(notice: VoiceDraftNotice, m: MessageResolver): void {
  if (notice.kind === "unavailable") {
    toastManager.add(
      stackedThreadToast({
        type: "warning",
        title: m(msg("Transcript not saved")),
        description: m(msg("Its draft was closed.")),
        actionProps: {
          children: m(msg("Copy transcript")),
          onClick: () => void navigator.clipboard?.writeText(notice.text),
        },
      }),
    );
    return;
  }
  const open = {
    children: m(msg({ context: "verb, opens the draft" })`Open`),
    onClick: notice.origin.open,
  };
  const title = notice.origin.title;
  toastManager.add(
    stackedThreadToast(
      notice.kind === "failed"
        ? {
            type: "error",
            title: m(msg("Voice transcription failed")),
            description: notice.message,
            actionProps: open,
          }
        : notice.kind === "not-sent"
          ? {
              type: "info",
              title: title
                ? m(msg`Transcript saved to “${{ title }}”`)
                : m(msg("Transcript saved to its draft")),
              description: m(msg("Message not sent.")),
              actionProps: open,
            }
          : {
              type: "info",
              title: title
                ? m(msg`Transcript added to “${{ title }}”`)
                : m(msg("Transcript added to its draft")),
              actionProps: open,
            },
    ),
  );
}

const defaultDependencies: VoiceDraftDeliveryDependencies = {
  scheduleFrame: (callback) => {
    requestAnimationFrame(callback);
  },
  appendToStoredDraft: appendVoiceTranscriptToStoredDraft,
  notify: showVoiceDraftNotice,
};

// Capture at stop or when the user queues Send. An attachment can fail during transcription or after insertion,
// before the frame that submits the message.
export function captureVoiceDraftDelivery(origin: VoiceDraftOrigin, measure?: Dictation) {
  const generation = composerAttachmentCancelGeneration(origin.key);
  return (text: string, send: boolean) =>
    deliverVoiceTranscriptToDraft(origin, text, send, defaultDependencies, generation, measure);
}

/**
 * Appends once to the origin's ordinary draft. Send submits only through the
 * origin's own registered composer, and only if it still shows that draft in
 * the frame that submits; otherwise the text stays saved and a notice says so.
 */
export function deliverVoiceTranscriptToDraft(
  origin: VoiceDraftOrigin,
  text: string,
  send: boolean,
  dependencies: VoiceDraftDeliveryDependencies = defaultDependencies,
  attachmentGeneration = composerAttachmentCancelGeneration(origin.key),
  measure?: Dictation,
): void {
  const endpoint = endpoints.get(origin.key);
  if (
    endpoint?.acceptsDraftText() &&
    (measure && endpoint.environmentId() === origin.environmentId
      ? endpoint.insert(text, measure)
      : endpoint.insert(text))
  ) {
    measure?.observe("inserted", {
      ...measure.fields,
      elapsedMs: Math.round(performance.now() - measure.start),
    });
    if (!send) return;
    dependencies.scheduleFrame(() => {
      if (
        endpoints.get(origin.key) === endpoint &&
        endpoint.environmentId() === origin.environmentId &&
        endpoint.acceptsDraftText() &&
        composerAttachmentCancelGeneration(origin.key) === attachmentGeneration &&
        endpoint.canSubmit()
      ) {
        endpoint.submit();
      } else {
        measure?.observe("held", measure.fields);
        dependencies.notify({ kind: "not-sent", origin });
      }
    });
    return;
  }
  if (!dependencies.appendToStoredDraft(origin.target, text)) {
    measure?.observe("lost", measure.fields);
    dependencies.notify({ kind: "unavailable", text });
    return;
  }
  measure?.observe("saved", {
    ...measure.fields,
    elapsedMs: Math.round(performance.now() - measure.start),
  });
  dependencies.notify({ kind: send ? "not-sent" : "added", origin });
}

/** A failure the origin's composer cannot show becomes a notice. */
export function reportVoiceDraftFailure(
  origin: VoiceDraftOrigin,
  message: string,
  showInControl: (message: string) => void,
  notify: (notice: VoiceDraftNotice) => void = showVoiceDraftNotice,
): void {
  if (hasVoiceDraftEndpoint(origin.key)) showInControl(message);
  else notify({ kind: "failed", origin, message });
}
