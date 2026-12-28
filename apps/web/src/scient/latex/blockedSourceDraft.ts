import { projectFileOperationKey } from "@t3tools/client-runtime/state/projects";
import { randomUUID } from "~/lib/utils";
import type { MarkdownPersistenceTarget } from "../markdownEditor/persistence/markdownPersistenceTransport";
import { browserWindowLocks, holdLock } from "../multiWindow/windowLocks";
import { isLatexManuscript } from "./latexManuscript";

export function supportsBlockedDraft(path: string): boolean {
  return isLatexManuscript(path) || /\.bib$/iu.test(path);
}

function prefix(target: MarkdownPersistenceTarget) {
  return `scient:latex-blocked:v1:${projectFileOperationKey(target)}:`;
}

// Same-window remounts also occur in clients without Web Locks.
const active = new Set<string>();

/** A refused journal write must never take the other window's token. Save
 * only the text, with no authority to publish or replay either write. */
export function createBlockedDraft(target: MarkdownPersistenceTarget) {
  const key = prefix(target) + randomUUID();
  const locks = browserWindowLocks();
  const hold = locks && holdLock(locks, key, "exclusive");
  active.add(key);
  let stored: string | null = null;
  return {
    // Without a lock a second tab can discard the copy while this one is
    // still editing. Keep the warning even when the write succeeded.
    protects: (source: string) => hold !== null && stored === source,
    update(source: string) {
      if (stored === source) return;
      try {
        localStorage.setItem(key, source);
        stored = source;
      } catch {
        // Keep the last successful copy and the ordinary storage warning.
      }
    },
    retire() {
      try {
        if (stored !== null) localStorage.removeItem(key);
      } catch {
        // An extra comparison on reopen is safer than blocking the save.
      } finally {
        active.delete(key);
        void hold?.release();
      }
    },
  };
}

export interface BlockedSourceCopy {
  readonly key: string;
  readonly source: string;
}

/** With Web Locks, only offer abandoned copies. A window releases its lock even if
 * it never received pagehide. The UUID is never reused by a later writer. */
export async function readBlockedDrafts(
  target: MarkdownPersistenceTarget,
): Promise<BlockedSourceCopy[]> {
  const copies: BlockedSourceCopy[] = [];
  try {
    const start = prefix(target);
    const locks = browserWindowLocks();
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(start) || active.has(key)) continue;
      const read = () => {
        const source = localStorage.getItem(key);
        return source === null ? null : { key, source };
      };
      // Concurrent reopens (including StrictMode remounts) must only skip a live
      // writer. An exclusive reader would hide the copy from the next lookup.
      const found = locks
        ? await locks.request(key, { mode: "shared", ifAvailable: true }, (lock) =>
            lock ? read() : null,
          )
        : read();
      if (found) copies.push(found);
    }
  } catch {
    // Unavailable recovery storage must not prevent opening the file.
  }
  return copies;
}

export function discardBlockedDraft(copy: BlockedSourceCopy): boolean {
  try {
    if (localStorage.getItem(copy.key) === copy.source) localStorage.removeItem(copy.key);
    return true;
  } catch {
    return false;
  }
}
