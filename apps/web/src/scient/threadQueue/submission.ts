import { translatableError } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";
import { sha256 } from "@noble/hashes/sha2";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { randomUUID } from "../../lib/utils";
import * as Schema from "effect/Schema";
import type { ComposerThreadDraftState } from "../../composerDraftStore";

export function composerSubmissionMatchesDraft(
  submitted: ComposerThreadDraftState | null | undefined,
  current: ComposerThreadDraftState | null | undefined,
) {
  if (submitted === current) return true;
  if (!submitted || !current || submitted.prompt !== current.prompt) return false;
  const attachmentsMatch = (
    before: ComposerThreadDraftState["files"] | ComposerThreadDraftState["images"],
    after: ComposerThreadDraftState["files"] | ComposerThreadDraftState["images"],
  ) =>
    before.length === after.length &&
    before.every(
      (attachment, index) =>
        attachment.id === after[index]?.id && attachment.file === after[index]?.file,
    );
  return (
    attachmentsMatch(submitted.images, current.images) &&
    attachmentsMatch(submitted.files, current.files) &&
    (submitted.terminalContexts === current.terminalContexts ||
      JSON.stringify(submitted.terminalContexts) === JSON.stringify(current.terminalContexts)) &&
    (submitted.previewAnnotations === current.previewAnnotations ||
      JSON.stringify(submitted.previewAnnotations) ===
        JSON.stringify(current.previewAnnotations)) &&
    (submitted.reviewComments === current.reviewComments ||
      JSON.stringify(submitted.reviewComments) === JSON.stringify(current.reviewComments)) &&
    JSON.stringify(submitted.threadContexts) === JSON.stringify(current.threadContexts) &&
    JSON.stringify(submitted.modelSelectionByProvider) ===
      JSON.stringify(current.modelSelectionByProvider) &&
    submitted.activeProvider === current.activeProvider &&
    submitted.runtimeMode === current.runtimeMode &&
    submitted.interactionMode === current.interactionMode
  );
}

const SubmissionJournal = Schema.Union([
  Schema.Struct({ fingerprint: Schema.String, id: Schema.String }),
  Schema.Record(Schema.String, Schema.String),
]);
const decodeSubmissionJournal = Schema.decodeUnknownSync(SubmissionJournal);
function readSubmissionJournal(key: string): Record<string, string> {
  const stored = localStorage.getItem(key);
  if (!stored) return {};
  const saved = decodeSubmissionJournal(JSON.parse(stored));
  return "fingerprint" in saved && "id" in saved ? { [saved.fingerprint]: saved.id } : { ...saved };
}

/** Keep the same SHA-256 identity on HTTPS, localhost, and plain HTTP. */
export async function payloadFingerprint(payload: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    : sha256(bytes);
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function requirePendingSubmission(saved: string | undefined, expected: string) {
  if (saved !== expected) {
    throw translatableError(
      msg(
        "The restored message changed or was already confirmed. Check the conversation before sending again.",
      ),
    );
  }
  return expected;
}

/** Persisted uploads have no local bytes. Require both the unchanged draft fingerprint
 * and its exact outstanding ID in this thread, without writing a second journal entry. */
export function restoredUploadSubmissionId(
  targetKey: string,
  original: { messageId: string; uploadedFileFingerprint?: string },
  fingerprint: string,
) {
  const journal = readSubmissionJournal(`scient-queue-submission:${targetKey}`);
  return requirePendingSubmission(
    original.uploadedFileFingerprint === fingerprint
      ? Object.values(journal).find((id) => id === original.messageId)
      : undefined,
    original.messageId,
  );
}

/** Lost responses retain every outstanding intent, even while newer drafts are sent. */
export async function queueSubmissionId(
  targetKey: string,
  payload: unknown,
  expectedId?: string,
  alreadyAdmitted?: (id: string) => boolean,
): Promise<string> {
  const fingerprint = await payloadFingerprint(payload);
  const key = `scient-queue-submission:${targetKey}`;
  const journal = readSubmissionJournal(key);
  // Another window or a late projection can retire this draft while Send is preparing it.
  if (expectedId !== undefined) return requirePendingSubmission(journal[fingerprint], expectedId);
  const saved = journal[fingerprint];
  // An earlier window may have closed before its acknowledgement arrived. A newly
  // composed message is distinct once we can prove admission of the previous one.
  if (saved && !alreadyAdmitted?.(saved)) return saved;
  const id = `qitem_${randomUUID()}`;
  localStorage.setItem(key, JSON.stringify({ ...journal, [fingerprint]: id }));
  return id;
}

export const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);

/**
 * A durable rejected receipt proves the server committed nothing under this command, and it
 * replays that rejection for every later send of it. Retire the identity so the next Send of the
 * same draft takes a new one. Any other failure may follow a commit, so its identity stays.
 */
export function retireRejectedQueueSubmission(
  targetKey: string,
  id: string,
  commandId: string,
  error: unknown,
) {
  if (isRejectedSubmission(commandId, error)) acknowledgeQueueSubmission(targetKey, id);
}

export function isRejectedSubmission(commandId: string, error: unknown) {
  return (
    isDispatchCommandError(error) &&
    error.commandDisposition === "rejected" &&
    error.commandId === commandId
  );
}

export function acknowledgeQueueSubmission(targetKey: string, id: string) {
  const key = `scient-queue-submission:${targetKey}`;
  const remaining = Object.fromEntries(
    Object.entries(readSubmissionJournal(key)).filter(([, savedId]) => savedId !== id),
  );
  if (Object.keys(remaining).length === 0) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(remaining));
}
