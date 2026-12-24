import { type SentSave, type SheetDraft, withSends } from "./sheetDrafts";

/** What the file has of a list of edits. */
export interface SavedNote {
  readonly revision: string;
  readonly saved: number;
  readonly sends?: readonly SentSave[] | undefined;
  /** As in `DraftState`: the session that ended with this noted. */
  readonly rests?: string | undefined;
}
/** By the name of the list, `DraftState.by`. */
type Notes = Readonly<Record<string, SavedNote>>;

/** All of a list, whatever is left of it. */
export const allOfIt = Number.MAX_SAFE_INTEGER;

const itemOf = (key: string) => `scient:sheet-saved:${key}`;
/** The same for this window, for when it cannot be written down. */
const known = new Map<string, Notes>();

/** What was saved once stays saved. */
function joined(before: Notes, notes: Notes): Notes {
  const all: Record<string, SavedNote> = { ...before };
  for (const [by, note] of Object.entries(notes)) {
    const one = all[by];
    all[by] =
      one && one.saved > note.saved ? { ...note, revision: one.revision, saved: one.saved } : note;
  }
  return all;
}

function read(key: string): Notes {
  let written: Notes = {};
  try {
    const notes = (JSON.parse(localStorage.getItem(itemOf(key)) ?? "{}") as Notes | null) ?? {};
    written = Object.fromEntries(Object.entries(notes).map(([by, one]) => [by, withSends(one)]));
  } catch {
    // Then this window only knows its own.
  }
  return joined(written, known.get(key) ?? {});
}

function write(key: string, notes: Notes): boolean {
  const some = Object.keys(notes).length > 0;
  if (some) known.set(key, notes);
  else known.delete(key);
  try {
    if (some) localStorage.setItem(itemOf(key), JSON.stringify(notes));
    else localStorage.removeItem(itemOf(key));
    return true;
  } catch {
    return false;
  }
}

/**
 * Tells that the file already has a draft which the draft store would not change or let go of. They are kept apart
 * from the drafts, and written at once, so that a saved edit is not offered again after Scient was closed.
 */
export const savedNotes = {
  /** False when it could not be written down. */
  add: (key: string, notes: Notes): boolean => write(key, joined(read(key), notes)),
  some: (key: string): boolean => Object.keys(read(key)).length > 0,
  /** Only for lists that the draft store is right about, or that are gone from it. */
  clear(key: string, names?: readonly string[]) {
    const left = Object.entries(read(key)).filter(([by]) => names && !names.includes(by));
    write(key, Object.fromEntries(left));
  },
  /**
   * The draft with what is known of it by now, also under the names it had before. A save can hold edits that did not
   * make it into this list, for being typed after the last that could be stored.
   */
  applied(key: string, draft: SheetDraft): SheetDraft {
    const { commands } = draft;
    const notes = read(key);
    const state = { ...draft.state, rests: notes[draft.state.by]?.rests ?? draft.state.rests };
    const known = [{ by: state.by, count: commands.length }, ...(state.was ?? [])].flatMap(
      ({ by, count }) => {
        const note = notes[by];
        if (!note) return [];
        const { revision } = note;
        const more = note.saved > count;
        // Undone or let go of in that session, with nothing sent. It says nothing of one that went on with them.
        const theirs = by !== state.by && more && revision === state.revision;
        const saved = theirs ? 0 : Math.min(note.saved, count);
        const sends = (note.sends ?? []).map((one) => ({
          revision: one.revision,
          count: Math.min(one.count, count),
          more: one.more || one.count > count || undefined,
        }));
        return [{ revision, saved, behind: more || undefined, sends }];
      },
    );
    const last = known.toSorted((one, other) => other.saved - one.saved)[0];
    if (last && last.saved > state.saved) {
      // A save the draft still waits for is older than this. The file may only be back at it.
      const { revision, saved, behind, sends } = last;
      const rest = { changed: undefined, outside: undefined };
      return { ...draft, state: { ...state, ...rest, revision, saved, behind, sends } };
    }
    const waiting = known.flatMap(({ sends }) => sends.filter((one) => one.count > state.saved));
    // Only this very list tells what was decided: one before it does not know, and a note of its own can be newer.
    const mine = [state.sends, notes[state.by]?.sends].filter((list) => list !== undefined);
    const decided = (revision: string) => {
      const same = mine.flatMap((list) => list.filter((one) => one.revision === revision));
      return (same.length > 0 && same.every((one) => one.decided)) || undefined;
    };
    // Of the same save, what is known of this very list tells more than what is known of one before it.
    const sends = [...(state.sends ?? []), ...waiting]
      .toSorted((one, other) => other.count - one.count)
      .filter((one, at, all) => all.findIndex((same) => same.revision === one.revision) === at)
      .map((one) => ({ ...one, decided: decided(one.revision) }));
    return { ...draft, state: { ...state, sends } };
  },
};
