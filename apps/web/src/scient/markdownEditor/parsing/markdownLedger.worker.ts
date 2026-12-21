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
 * Parses whole Markdown documents off the main thread. The reply carries each block’s text and
 * parse information. The caller already has the full document, so we omit that copy.
 * Text the parser refuses gets a normal reply.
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
