import type { MarkdownSourceLedgerSnapshot } from "@scientfactory/scient-markdown/ledger";

export interface MarkdownLedgerWorkerRequest {
  readonly id: number;
  readonly source: string;
}

export type MarkdownLedgerWorkerReply =
  | { readonly id: number; readonly raw: MarkdownSourceLedgerSnapshot["raw"] }
  | { readonly id: number; readonly refused: string };
