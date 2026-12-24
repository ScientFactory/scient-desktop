import type { SheetCommand } from "@scientfactory/scient-sheets";
import { msg } from "gt-react";

import { createIndexedDbConnection } from "../storage/indexedDbConnection";

/** Which version of the file the edits go with, and how many of them it already has. */
export interface DraftState {
  readonly revision: string;
  readonly saved: number;
  readonly locale: string;
  readonly year: number;
  /** A save that was sent. Until its answer is known, the file may be this version already. */
  readonly sent?: { readonly revision: string; readonly count: number } | undefined;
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

function write(use: (transaction: IDBTransaction) => void): Promise<void> {
  return database.transaction(
    stores,
    "readwrite",
    (transaction) =>
      new Promise<void>((resolve, reject) => {
        transaction.addEventListener("complete", () => resolve());
        transaction.addEventListener("abort", () => reject(transaction.error));
        use(transaction);
      }),
  );
}

/** Each edit is written by itself, so a long session costs no more per edit than a short one. */
export const sheetDrafts = {
  read: (key: string): Promise<SheetDraft | undefined> =>
    database.transaction(stores, "readonly", async (transaction) => {
      const [base, state, commands] = await Promise.all([
        answer<ArrayBuffer | undefined>(transaction.objectStore("bases").get(key)),
        answer<DraftState | undefined>(transaction.objectStore("states").get(key)),
        answer<SheetCommand[]>(transaction.objectStore("commands").getAll(commandsOf(key))),
      ]);
      return base && state ? { base, state, commands } : undefined;
    }),
  begin: (key: string, { base, state, commands }: SheetDraft) =>
    write((transaction) => {
      transaction.objectStore("bases").put(base, key);
      transaction.objectStore("states").put(state, key);
      const list = transaction.objectStore("commands");
      list.delete(commandsOf(key));
      for (const [index, command] of commands.entries()) list.put(command, [key, index]);
    }),
  append: (key: string, index: number, command: SheetCommand) =>
    write((transaction) => {
      transaction.objectStore("commands").put(command, [key, index]);
    }),
  update: (key: string, state: DraftState) =>
    write((transaction) => {
      transaction.objectStore("states").put(state, key);
    }),
  remove: (key: string) =>
    write((transaction) => {
      transaction.objectStore("bases").delete(key);
      transaction.objectStore("states").delete(key);
      transaction.objectStore("commands").delete(commandsOf(key));
    }),
};
