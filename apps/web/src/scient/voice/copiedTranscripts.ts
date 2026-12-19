import { useSyncExternalStore } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";

/** One Retry's text on its way to the clipboard; text the clipboard refused waits for Copy or ×. */
export type CopiedTranscript = {
  readonly id: number;
  readonly text: string;
  readonly copied: boolean;
};

/**
 * Text that went to the clipboard because its draft could not take it. It belongs to no recording
 * or destination, so switching the engine or ending a session never drops it.
 */
let transcripts: readonly CopiedTranscript[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

function update(next: readonly CopiedTranscript[]): void {
  if (next.length === transcripts.length && next.every((copy, i) => copy === transcripts[i]))
    return;
  transcripts = next;
  for (const listener of listeners) listener();
}

/** Puts `text` alone on the clipboard; text the clipboard refused waits on its own pill. */
export function copyTranscript(text: string): void {
  const copy = { id: nextId++, text, copied: false };
  update([...transcripts, copy]);
  copyTranscriptAgain(copy);
}

/** Copies a transcript again, from a click, after the clipboard refused it. */
export function copyTranscriptAgain(copy: CopiedTranscript): void {
  void writeTextToClipboard(copy.text).then(
    (copied) => {
      if (copied)
        update(
          transcripts.map((waiting) => (waiting.id === copy.id ? { ...copy, copied } : waiting)),
        );
    },
    () => undefined,
  );
}

export function dismissCopiedTranscript(copy: CopiedTranscript): void {
  update(transcripts.filter((waiting) => waiting.id !== copy.id));
}

/** A new recording clears the notes of text already copied; text still waiting for Copy stays. */
export function dropCopiedTranscripts(): void {
  update(transcripts.filter((copy) => !copy.copied));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useCopiedTranscripts(): readonly CopiedTranscript[] {
  return useSyncExternalStore(subscribe, () => transcripts);
}
