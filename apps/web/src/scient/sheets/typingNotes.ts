import type { SheetCommand } from "@scientfactory/scient-sheets";

export type Entry = SheetCommand & { readonly kind: "enter" };

/** What was typed in a cell and is not among the stored edits yet. */
export interface TypingNote {
  /** The list of edits it goes on from. */
  readonly by: string;
  /** The version of the file it was typed in. */
  readonly revision: string;
  /** Each with how many edits there were before it. If one of those after that is the same, it was stored. */
  readonly entries: readonly (Entry & { readonly after: number })[];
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
      if (note) localStorage.setItem(itemOf(key), JSON.stringify(note));
      else localStorage.removeItem(itemOf(key));
    } catch {
      // Then it is only in its cell until it is entered.
    }
  },
};
