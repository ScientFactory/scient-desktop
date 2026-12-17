import type { Node as DocumentNode } from "@tiptap/pm/model";
import { randomUUID } from "~/lib/utils";
import {
  indexedDbDocumentInputs,
  visualInputKey as keyFor,
  type DocumentInputCheckpoint,
} from "../markdownEditor/persistence/documentInputCheckpoint";
import { serializedVisualDocumentParts } from "./visualDocumentJson";
import {
  parkUnconvertedInput,
  parkVisualTypingSnapshot,
  readableSnapshotText,
  type LatexVisualRecovery,
} from "./visualRecovery";
import { parseTypingDraft, storedTypingSnapshot, typingDraftIdentity } from "./visualTyping";

const notify = (key: string) =>
  window.dispatchEvent(new CustomEvent("scient-latex-recovery-error", { detail: key }));

/**
 * This window's writes for a document, in order, and the next opening's read after them. A closing
 * editor's last write says its typing was accepted: a read before it finds saved work unsaved.
 */
const queues = new Map<string, Promise<unknown>>();
function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const result = (queues.get(key) ?? Promise.resolve()).then(work);
  const settled = result
    .catch(() => undefined)
    .then(() => {
      if (queues.get(key) === settled) queues.delete(key);
    });
  queues.set(key, settled);
  return result;
}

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

/** Import once at opening into the existing recovery review flow. Retire the
 * journal only after the snapshot is durably installed or parked, never before.
 */
export async function prepareVisualTypingRecovery(key: string): Promise<JournalOffer | undefined> {
  if (typeof indexedDB === "undefined") return;
  return inOrder(key, () => importJournal(key));
}

async function importJournal(key: string): Promise<JournalOffer | undefined> {
  const retained = await indexedDbDocumentInputs.read(keyFor(key));
  if (!retained) return;
  const token = retained.checkpoint.token;
  const discard = () => indexedDbDocumentInputs.replace(keyFor(key), token);
  if (retained.checkpoint.pending) {
    const draft = parseTypingDraft(retained.snapshot);
    if (!draft) throw new Error("Retained writing could not be decoded.");
    // The smaller synchronous store can be full even with a healthy journal.
    // Leave that exact token in place and let the user read and copy the text.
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
  // A competing writer can replace the token while the snapshot is imported.
  await discard();
}

/** A single writer, serialized ownership transactions, immutable block identities.
 * Accepted source marks input clean while keeping its blocks warm for the next
 * edit. Explicit exit still retains the existing synchronous fallback snapshot.
 */
export function createVisualTypingJournal(key: string) {
  let owned: DocumentInputCheckpoint | undefined;
  let baseline: string | undefined;
  let document: DocumentNode | undefined;
  let sequence = 0;
  const identity = randomUUID();
  const ids = new WeakMap<DocumentNode, string>();
  const enqueue = (work: () => Promise<boolean>) =>
    inOrder(key, work).catch(() => {
      notify(key);
      return false;
    });
  // Remove this writer's record; onlyClean leaves pending input in place.
  const retire = (onlyClean: boolean) =>
    enqueue(async () => {
      if (!owned || (onlyClean && owned.pending)) return true;
      const accepted = await indexedDbDocumentInputs.replace(keyFor(key), owned.token);
      if (accepted) {
        owned = undefined;
        baseline = undefined;
        document = undefined;
      } else notify(key);
      return accepted;
    });
  return {
    checkpoint(
      baseSource: string,
      doc: DocumentNode,
      purpose: "live" | "copy" = "live",
    ): Promise<boolean> {
      return enqueue(async () => {
        const copyOnly = purpose === "copy" ? true : undefined;
        if (
          document === doc &&
          baseline === baseSource &&
          owned?.pending &&
          owned.copyOnly === copyOnly
        )
          return true;
        const { envelope, content } = serializedVisualDocumentParts(doc);
        const blocks: string[] = [],
          changed = new Map<string, string>();
        const retained = new Set(owned?.blocks ?? []);
        doc.forEach((node, _offset, index) => {
          let id = ids.get(node);
          if (!id) {
            id = `${identity}:${++sequence}`;
            ids.set(node, id);
          }
          blocks.push(id);
          if (!retained.has(id)) changed.set(id, content[index]!);
        });
        const checkpoint: DocumentInputCheckpoint = {
          token: randomUUID(),
          envelope,
          blocks,
          pending: true,
          ...(copyOnly ? { copyOnly } : {}),
          bytes:
            2 *
            (baseSource.length +
              envelope.length +
              content.reduce((sum, block) => sum + block.length, 0)),
        };
        const accepted = await indexedDbDocumentInputs.replace(keyFor(key), owned?.token, {
          checkpoint,
          changed,
          ...(baseline !== baseSource ? { baseSource } : {}),
        });
        if (!accepted) {
          notify(key);
          return false;
        }
        owned = checkpoint;
        baseline = baseSource;
        document = doc;
        return true;
      });
    },
    confirm(): Promise<boolean> {
      return enqueue(async () => {
        // The durable accepted source also supersedes older checkpoints from
        // this writer (for example, Enter flushes typing before its quiet timer).
        // Queue order keeps checkpoints authored after this confirmation pending.
        if (!owned) return true;
        const checkpoint = { ...owned, token: randomUUID(), pending: false };
        const accepted = await indexedDbDocumentInputs.replace(keyFor(key), owned.token, {
          checkpoint,
          changed: new Map(),
        });
        if (accepted) owned = checkpoint;
        else notify(key);
        return accepted;
      });
    },
    discard(): Promise<boolean> {
      return retire(false);
    },
    release(): Promise<boolean> {
      // Closing/renaming releases warm clean data. Unconverted input remains
      // recoverable even when the editor can no longer finish its conversion.
      return retire(true);
    },
  };
}
