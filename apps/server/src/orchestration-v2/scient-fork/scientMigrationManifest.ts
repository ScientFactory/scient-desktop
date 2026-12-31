// SCIENT-OWNED: zero-dependency manifest of Scient's SQLite migration ledger.
// Kept separate from scientMigrator.ts so warm startups can verify ledger integrity
// and skip parsing/linking all 33 migration modules when the schema is already current.
export interface ScientMigrationDescriptor {
  readonly id: number;
  readonly name: string;
}

export const SCIENT_MIGRATION_MANIFEST: ReadonlyArray<ScientMigrationDescriptor> = [
  { id: 1, name: "durable-thread-forks" },
  { id: 2, name: "durable-provider-bootstrap" },
  { id: 3, name: "normalize-active-lineage" },
  { id: 4, name: "quarantine-invalid-lineage" },
  { id: 5, name: "analysis-run-index" },
  { id: 6, name: "analysis-run-projection-state" },
  { id: 7, name: "analysis-run-storage-status" },
  { id: 8, name: "fork-delivery-and-seed" },
  { id: 9, name: "copied-fork-boundary-manifest" },
  { id: 10, name: "retire-projectless-thread-lineage" },
  { id: 11, name: "thread-queue" },
  { id: 12, name: "workspace-bindings" },
  { id: 13, name: "workspace-binding-root-filesystem-identity" },
  { id: 14, name: "context-transfers" },
  { id: 15, name: "fork-evidence" },
  { id: 16, name: "preserve-legacy-fork-sessions" },
  { id: 17, name: "fork-accepted-turn" },
  { id: 18, name: "import-context-transfers" },
  { id: 19, name: "workspace-authority-cutover" },
  { id: 20, name: "legacy-history-repair-generation" },
  { id: 21, name: "fork-checkpoint-ownership" },
  { id: 22, name: "fork-history" },
  { id: 23, name: "fork-history-lookups" },
  { id: 24, name: "legacy-source-reconciliation" },
  { id: 25, name: "context-history-sources" },
  { id: 26, name: "compact-archived-projection-handoffs" },
  { id: 27, name: "browser-history" },
  { id: 28, name: "copy-legacy-handoff-sources" },
  { id: 29, name: "shared-history-bodies" },
  { id: 30, name: "conversation-fork-records" },
  { id: 31, name: "fork-handoff-history-ranges" },
  { id: 32, name: "compact-history" },
  { id: 33, name: "purge-lookups" },
] as const;

export const SCIENT_MIGRATION_HEAD =
  SCIENT_MIGRATION_MANIFEST[SCIENT_MIGRATION_MANIFEST.length - 1]!.id;
