import type { DraftState, SheetDraft } from "./sheetDrafts";

/** What the file has of a draft. */
export type SavedNote = Pick<DraftState, "revision" | "saved" | "sent">;
/** By what `DraftState.by` says of the draft. */
type Notes = Readonly<Record<string, SavedNote>>;

const itemOf = (key: string) => `scient:sheet-saved:${key}`;

function read(key: string): Notes {
  try {
    return (JSON.parse(localStorage.getItem(itemOf(key)) ?? "{}") as Notes | null) ?? {};
  } catch {
    return {};
  }
}

/**
 * Tells that the file already has a draft which the draft store would not change or let go of. They are kept apart
 * from the drafts, and written at once, so that a saved edit is not offered again after Scient was closed.
 */
export const savedNotes = {
  /** False when it could not be written down. What was saved once stays saved. */
  add(key: string, notes: Notes): boolean {
    const all: Record<string, SavedNote> = { ...read(key) };
    for (const [by, note] of Object.entries(notes)) {
      const known = all[by];
      all[by] = known && known.saved > note.saved ? { ...known, sent: note.sent } : note;
    }
    try {
      localStorage.setItem(itemOf(key), JSON.stringify(all));
      return true;
    } catch {
      return false;
    }
  },
  /** Only for once the draft store is right again. */
  clear(key: string) {
    try {
      localStorage.removeItem(itemOf(key));
    } catch {
      // A note is about one draft only. Left behind, it says nothing of any other.
    }
  },
  /** The draft with what is known of it by now. */
  applied(key: string, draft: SheetDraft): SheetDraft {
    const note = read(key)[draft.state.by];
    if (!note) return draft;
    const { revision, saved, sent } = note;
    const { state } = draft;
    if (saved <= state.saved) return { ...draft, state: { ...state, sent: sent ?? state.sent } };
    // A save the draft still waits for is older than this. The file may only be back at it.
    const now = { ...state, revision, saved, sent, changed: undefined, outside: undefined };
    return { ...draft, state: now };
  },
};
