import type { SheetCommand } from "@scientfactory/scient-sheets";

export type Entry = SheetCommand & { readonly kind: "enter" };

/** What was typed in a cell and is not among the stored edits yet. */
export interface TypingNote {
  /** The list of edits it goes on from. */
  readonly by: string;
  /** The version of the file it was typed in. */
  readonly revision: string;
  /** Each with its name. If there is a stored edit of that name, it was stored. */
  readonly entries: readonly (Entry & { readonly id: string })[];
}

const itemOf = (key: string) => `scient:sheet-typing:${key}`;

/** Written at once with every key, for Scient can close in the middle of a word. */
export const typingNotes = {
  read(key: string): TypingNote | undefined {
    try {
      return (JSON.parse(localStorage.getItem(itemOf(key)) ?? "null") as TypingNote) ?? undefined;
    } catch {
      return undefined;
    }
  },
  /**
   * Without room for all of it, the last goes first: that is only in its cell until it is entered. The note before this
   * one never stays, or 4 would be taken for 42.
   */
  write(key: string, note: TypingNote | undefined) {
    for (let count = note?.entries.length ?? 0; note && count > 0; count--) {
      try {
        const entries = note.entries.slice(0, count);
        return localStorage.setItem(itemOf(key), JSON.stringify({ ...note, entries }));
      } catch {
        // Tried again with less.
      }
    }
    try {
      localStorage.removeItem(itemOf(key));
    } catch {
      // Nothing can be written here at all.
    }
  },
};
