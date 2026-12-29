import { vi } from "vite-plus/test";

import {
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  sharedMarkdownLedgerParser,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";
import type { ScientProseMirrorSession } from "../prosemirror/session";

/**
 * The worker's whole parses, held until the test lets them finish; each still runs in the real
 * shared worker once let go.
 */
export function heldParses() {
  const state = { held: false, refuse: false, waiting: [] as Array<() => void> };
  let started = 0;
  const parser: MarkdownLedgerParser = {
    usesWorker: true,
    // The shared parser it hands parses to outlives the test.
    dispose: () => {},
    parse: (source, signal) =>
      new Promise((resolve, reject) => {
        started += 1;
        const cancelled = () => reject(new MarkdownLedgerCancelledError());
        if (signal?.aborted) return cancelled();
        signal?.addEventListener("abort", cancelled, { once: true });
        const finish = () => {
          if (signal?.aborted) return;
          if (state.refuse) reject(new MarkdownLedgerRefusedError("refused"));
          else resolve(sharedMarkdownLedgerParser().parse(source, signal));
        };
        if (state.held) state.waiting.push(finish);
        else finish();
      }),
  };
  /** Lets the parses held so far finish; later ones are still held. */
  const finishHeld = () => {
    for (const finish of state.waiting.splice(0)) finish();
  };
  return {
    parser,
    state,
    /** Whole parses asked for so far, finished or not. */
    started: () => started,
    hold: () => {
      state.held = true;
    },
    finishHeld,
    /** Lets every held parse finish, and later ones run at once. */
    release: () => {
      state.held = false;
      finishHeld();
    },
  };
}

export type HeldParses = ReturnType<typeof heldParses>;

/** Long enough that Rendered parses it in the worker: a heading and 300 paragraphs. */
export function longDocument(title: string, word = "Paragraph"): string {
  const paragraphs = Array.from(
    { length: 300 },
    (_, i) => `${word} ${i} carries enough words to make the document long quickly.`,
  );
  return `# ${title}\n\n${paragraphs.join("\n\n")}\n`;
}

/**
 * Follows the updates `session` prepares in the worker. The returned wait ends once all of them
 * are done and the document had time to ask for them again.
 */
export function followPreparedUpdates(session: ScientProseMirrorSession) {
  const prepare = vi.spyOn(session, "prepareSourceUpdate");
  return async () => {
    for (const { value } of prepare.mock.results) if (value?.kind === "pending") await value.ready;
    // The document's read of the file and what it asks its editors run in promise callbacks.
    for (let turn = 0; turn < 500; turn += 1) await Promise.resolve();
  };
}
