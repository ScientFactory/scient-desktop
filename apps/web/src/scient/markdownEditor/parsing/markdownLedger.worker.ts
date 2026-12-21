/// <reference lib="webworker" />
import {
  createMarkdownSourceLedger,
  markdownSourceLedgerSnapshot,
} from "@scientfactory/scient-markdown/ledger";

import type {
  MarkdownLedgerWorkerReply,
  MarkdownLedgerWorkerRequest,
} from "./markdownLedgerProtocol";

/**
 * Parses whole Markdown documents off the main thread. The reply carries the blocks without the
 * source, which the page already holds. A text the parser refuses is a normal reply, never a
 * worker error.
 */
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.addEventListener("message", (event: MessageEvent<MarkdownLedgerWorkerRequest>) => {
  const { id, source } = event.data;
  let reply: MarkdownLedgerWorkerReply;
  try {
    const snapshot = markdownSourceLedgerSnapshot(createMarkdownSourceLedger(source));
    reply = { id, raw: snapshot.raw };
  } catch (error) {
    reply = { id, refused: error instanceof Error ? error.message : String(error) };
  }
  scope.postMessage(reply, []);
});
