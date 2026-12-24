import type { SheetCommand } from "@scientfactory/scient-sheets";
import { msg } from "gt-react";

import { createIndexedDbConnection } from "../storage/indexedDbConnection";

/** Which version of the file the edits go with, and how many of them it already has. */
export interface DraftState {
  /** Names the list of edits. It stays the same for as long as edits are only added to it. */
  readonly by: string;
  readonly revision: string;
  readonly saved: number;
  readonly locale: string;
  readonly year: number;
  /** A save that was sent. Until its answer is known, the file may be this version already. */
  readonly sent?: { readonly revision: string; readonly count: number } | undefined;
  /** The file was found changed. That holds until someone decides, even if it is back as it was. */
  readonly changed?: boolean | undefined;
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
  readonly commands: readonly SheetCommand[];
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
  /** The draft of the file, and the session that had it before. */
  claim: (
    key: string,
    owner: string,
  ): Promise<{ readonly draft: SheetDraft | undefined; readonly last: unknown }> =>
    transact(async (transaction) => {
      const last = answer<unknown>(transaction.objectStore("states").get(ownerOf(key)));
      transaction.objectStore("states").put(owner, ownerOf(key));
      const [base, state, commands] = await Promise.all([
        answer<ArrayBuffer | undefined>(transaction.objectStore("bases").get(key)),
        answer<DraftState | undefined>(transaction.objectStore("states").get(key)),
        answer<SheetCommand[]>(transaction.objectStore("commands").getAll(commandsOf(key))),
      ]);
      return { draft: base && state ? { base, state, commands } : undefined, last: await last };
    }),
  /** Claims it later on, unless there is a draft from any session but `last`. Tells whether it is claimed. */
  take: (key: string, owner: string, last: unknown): Promise<boolean> =>
    transact(async (transaction) => {
      const states = transaction.objectStore("states");
      const [now, draft] = await Promise.all([
        answer<unknown>(states.get(ownerOf(key))),
        answer<unknown>(states.get(key)),
      ]);
      if (now === owner) return true;
      if (draft && now !== last) return false;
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
  append: (key: string, owner: string, index: number, command: SheetCommand) =>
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
