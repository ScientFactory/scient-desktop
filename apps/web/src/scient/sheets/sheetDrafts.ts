import type { KeptCommand } from "@scientfactory/scient-sheets";
import { msg } from "gt-react";

import { createIndexedDbConnection } from "../storage/indexedDbConnection";

export interface SentSave {
  readonly revision: string;
  /** How many of the edits it has. */
  readonly count: number;
  /** Whether it has edits besides that are not in the list. */
  readonly more?: boolean | undefined;
  /** Someone chose Keep without knowing whether it arrived. It is not asked about again. */
  readonly decided?: boolean | undefined;
}

/** Which version of the file the edits go with, and how many of them it already has. */
export interface DraftState {
  /** Names the list of edits. Only one session adds to it, so that a number of its edits always means the same ones. */
  readonly by: string;
  /** The lists it goes on from, and how many edits it has from each. */
  readonly was?: readonly { readonly by: string; readonly count: number }[] | undefined;
  readonly revision: string;
  readonly saved: number;
  /** The file has edits of an earlier session that are not in this list. */
  readonly behind?: boolean | undefined;
  readonly locale: string;
  readonly year: number;
  /** Saves that were sent. Until their answer is known, the file may be one of these versions already. */
  readonly sends?: readonly SentSave[] | undefined;
  /** The session that was closed with this stored, so that it sent no save besides these. Not true of a later one. */
  readonly rests?: string | undefined;
  /**
   * The file was found changed. That holds until someone decides, even if it is back as it was. `unsure`: it is the
   * version these go with, but nothing tells whether they were saved after it.
   */
  readonly changed?: true | "unsure" | undefined;
  /** What else had changed in the file these edits were brought to. Told until they are saved, or it is dismissed. */
  readonly outside?:
    | (OutsideChanges & {
        /** How many of the commands brought them there. */
        readonly edits: number;
      })
    | undefined;
}

export interface OutsideChanges {
  /** Cells the edits replaced. */
  readonly cells: readonly string[];
  /** Titles near the edits, which stay as they are in the file. */
  readonly titles: readonly string[];
}

/** Edits not yet in the file: the bytes first opened, and everything done to them since. */
export interface SheetDraft {
  readonly base: ArrayBuffer;
  readonly state: DraftState;
  readonly commands: readonly KeptCommand[];
}

export interface ClaimedDraft {
  readonly draft: SheetDraft | undefined;
  /** The session that had it until now. */
  readonly from?: string | undefined;
}

/** Earlier builds kept only the last save that was sent, as `sent`. */
export function withSends<T extends { readonly sends?: readonly SentSave[] | undefined }>(
  kept: T & { readonly sent?: SentSave | undefined },
): T {
  const { sent, ...rest } = kept;
  return sent ? { ...(rest as unknown as T), sends: [sent] } : kept;
}

const stores = ["bases", "states", "commands"];
const database = createIndexedDbConnection({
  name: "scient-sheet-drafts",
  version: 1,
  upgrade: (opened) => {
    for (const name of stores) opened.createObjectStore(name);
  },
  blockedMessage: msg("Close older Scient windows and reload to edit this workbook."),
});

const commandsOf = (key: string) => IDBKeyRange.bound([key, 0], [key, Infinity]);

function answer<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });
}

/** The session a draft belongs to. It outlives the draft, so that nothing from before it is ever written again. */
const ownerOf = (key: string) => [key, "owner"];

/** How long the store may take. Once it did not answer in time, the next call does not wait as long again. */
const patience = { usual: 5_000, stuck: 1_000 };
let stuck = false;

async function transact<T>(use: (transaction: IDBTransaction) => Promise<T>): Promise<T> {
  const late = new AbortController();
  const timer = setTimeout(
    () => {
      stuck = true;
      late.abort(new DOMException("The draft store does not answer.", "TimeoutError"));
    },
    stuck ? patience.stuck : patience.usual,
  );
  const work = database.transaction(stores, "readwrite", async (transaction) => {
    // Given up on, it must not change the store after all.
    const giveUp = () => {
      try {
        transaction.abort();
      } catch {
        // It is over already.
      }
    };
    if (late.signal.aborted) giveUp();
    late.signal.throwIfAborted();
    late.signal.addEventListener("abort", giveUp);
    const done = new Promise<void>((resolve, reject) => {
      transaction.addEventListener("complete", () => resolve());
      transaction.addEventListener("abort", () => reject(transaction.error));
    });
    const [value] = await Promise.all([use(transaction), done]);
    return value;
  });
  const tooLate = new Promise<never>((_, reject) => {
    late.signal.addEventListener("abort", () => reject(late.signal.reason));
  });
  try {
    const value = await Promise.race([work, tooLate]);
    stuck = false;
    return value;
  } finally {
    clearTimeout(timer);
  }
}

/** Writes only while the draft still belongs to this session, and tells whether it does. */
function write(
  key: string,
  owner: string,
  use: (transaction: IDBTransaction) => void,
): Promise<boolean> {
  return transact(async (transaction) => {
    const now = await answer<unknown>(transaction.objectStore("states").get(ownerOf(key)));
    if (now !== owner) return false;
    use(transaction);
    return true;
  });
}

/**
 * Each edit is written by itself, so a long session costs no more per edit than a short one. A session claims the
 * draft of its file first. From then on, an earlier one can still get answers but no longer changes what is kept.
 */
export const sheetDrafts = {
  claim: (key: string, owner: string): Promise<ClaimedDraft> =>
    transact(async (transaction) => {
      const states = transaction.objectStore("states");
      const last = answer<string | undefined>(states.get(ownerOf(key)));
      states.put(owner, ownerOf(key));
      const [from, base, state, commands] = await Promise.all([
        last,
        answer<ArrayBuffer | undefined>(transaction.objectStore("bases").get(key)),
        answer<DraftState | undefined>(states.get(key)),
        answer<KeptCommand[]>(transaction.objectStore("commands").getAll(commandsOf(key))),
      ]);
      return { from, draft: base && state && { base, state: withSends(state), commands } };
    }),
  /** Only looks, so whoever has the draft keeps it. */
  peek: (key: string): Promise<SheetDraft | undefined> =>
    transact(async (transaction) => {
      const [base, state, commands] = await Promise.all([
        answer<ArrayBuffer | undefined>(transaction.objectStore("bases").get(key)),
        answer<DraftState | undefined>(transaction.objectStore("states").get(key)),
        answer<KeptCommand[]>(transaction.objectStore("commands").getAll(commandsOf(key))),
      ]);
      return base && state && { base, state: withSends(state), commands };
    }),
  /** Claims it later on, unless it is a list of edits other than these. Tells whether it is claimed. */
  take: (key: string, owner: string, names: readonly string[]): Promise<boolean> =>
    transact(async (transaction) => {
      const states = transaction.objectStore("states");
      const draft = await answer<DraftState | undefined>(states.get(key));
      if (draft && !names.includes(draft.by)) return false;
      states.put(owner, ownerOf(key));
      return true;
    }),
  owned: (key: string, owner: string) => write(key, owner, () => undefined),
  begin: (key: string, owner: string, { base, state, commands }: SheetDraft) =>
    write(key, owner, (transaction) => {
      transaction.objectStore("bases").put(base, key);
      transaction.objectStore("states").put(state, key);
      const list = transaction.objectStore("commands");
      list.delete(commandsOf(key));
      for (const [index, command] of commands.entries()) list.put(command, [key, index]);
    }),
  append: (key: string, owner: string, index: number, command: KeptCommand) =>
    write(key, owner, (transaction) => {
      transaction.objectStore("commands").put(command, [key, index]);
    }),
  update: (key: string, owner: string, state: DraftState) =>
    write(key, owner, (transaction) => {
      transaction.objectStore("states").put(state, key);
    }),
  remove: (key: string, owner: string) =>
    write(key, owner, (transaction) => {
      transaction.objectStore("bases").delete(key);
      transaction.objectStore("states").delete(key);
      transaction.objectStore("commands").delete(commandsOf(key));
    }),
};
