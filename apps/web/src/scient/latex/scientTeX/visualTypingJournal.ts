import {
  indexedDbDocumentInputs,
  visualInputKey as keyFor,
} from "../../markdownEditor/persistence/documentInputCheckpoint";
import {
  parkUnconvertedInput,
  parkVisualTypingSnapshot,
  readableSnapshotText,
  type LatexVisualRecovery,
} from "./visualRecovery";
import { parseTypingDraft, storedTypingSnapshot, typingDraftIdentity } from "./visualTyping";

function installSnapshot(key: string, raw: string): boolean {
  const snapshot = storedTypingSnapshot(raw);
  const existing = typingDraftIdentity(key);
  if (existing !== null)
    return existing === snapshot || existing === raw || parkVisualTypingSnapshot(key, snapshot);
  localStorage.setItem(`scient:latex-visual-draft:typing:${key}`, snapshot);
  return typingDraftIdentity(key) === snapshot;
}

export interface JournalOffer {
  recovery: LatexVisualRecovery;
  discard: () => Promise<boolean>;
}

/** Import any legacy retained journal once at opening into the recovery review flow.
 * Retire the journal only after the snapshot is durably installed or parked, never before.
 */
export async function prepareVisualTypingRecovery(key: string): Promise<JournalOffer | undefined> {
  if (typeof indexedDB === "undefined") return;
  const retained = await indexedDbDocumentInputs.read(keyFor(key));
  if (!retained) return;
  const token = retained.checkpoint.token;
  const discard = () => indexedDbDocumentInputs.replace(keyFor(key), token);
  if (retained.checkpoint.pending) {
    const draft = parseTypingDraft(retained.snapshot);
    if (!draft) throw new Error("Retained writing could not be decoded.");
    let installed = false;
    try {
      installed = retained.checkpoint.copyOnly
        ? parkUnconvertedInput(
            key,
            readableSnapshotText(draft.content),
            storedTypingSnapshot(retained.snapshot, "parked"),
          ).parked
        : installSnapshot(key, retained.snapshot);
    } catch {
      // A quota or storage error has the same fallback as a failed readback.
    }
    if (!installed)
      return {
        recovery: {
          origin: "typing",
          source: null,
          text: readableSnapshotText(draft.content),
          baseRevision: null,
          parked: false,
          identity: "journal:" + token,
        },
        discard,
      };
  }
  await discard();
}
