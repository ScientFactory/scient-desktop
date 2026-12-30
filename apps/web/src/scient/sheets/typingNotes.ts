import type { SheetCommand } from "@scientfactory/scient-sheets";

export type Entry = SheetCommand & { readonly kind: "enter" };

/** What was typed in a cell and is not among the stored edits yet. */
export interface TypingNote {
  /** The list of edits it goes on from. */
  readonly by: string;
  /** The version of the file it was typed in. */
  readonly revision: string;
  /** Each with its name, if it was given one. If there is a stored edit of that name, it was stored. */
  readonly entries: readonly (Entry & { readonly id?: string })[];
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
  write(key: string, note: TypingNote | undefined) {
    try {
      if (note) return localStorage.setItem(itemOf(key), JSON.stringify(note));
    } catch {
      // Then it is only in its cell until it is entered. The note before it goes, or 4 would be taken for 42.
    }
    try {
      localStorage.removeItem(itemOf(key));
    } catch {
      // Nothing can be written here at all.
    }
  },
};
