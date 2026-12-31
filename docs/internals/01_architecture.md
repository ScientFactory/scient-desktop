# Architecture

Run work on the environment that owns it, even when desktop bundles a local server.
Never redirect a settings write to another host. **All environments** edits currently
connected hosts once. Client preferences stay local.

## Durable intent and side effects

- Acknowledgement means [intent committed](../../apps/server/src/orchestration-v2/EventSink.ts).
  Commit events, projections, receipts and outbox together. Notify after commit.
  Keep I/O outside decisions except short local checks needed to accept a command.
- [Workers](../../apps/server/src/orchestration-v2/EffectWorker.ts) preserve per-thread ordering
  across lanes. A hung provider must not block Stop or cleanup. Retire lost-process effects on restart.
- The bounded log cannot rebuild projections. Preserve them and keep old events decodable across upgrades.
  [Step retention](../../apps/server/src/orchestration-v2/StepRetention.ts) can remove steps and
  execution nodes silently. Persist lasting output in messages, attachments or `inline_work_output`.

## Turn completion and checkpoints

Provider duration and activity end with the provider turn. Until its checkpoint commits,
readers show capture pending and commands wait behind it. Keep checkpoints off the user's branch.
Reject unsupported conversation rollback before touching files. Only the server decides settlement.

## Desktop process isolation

Isolate potentially blocking native calls in workers or children with deadlines.
Load native modules dynamically in Electron main. Only launch-critical work belongs before the first window.

## Scient

- [`CommitPublication`](../../apps/server/src/orchestration-v2/scient-fork/CommitPublication.ts)
  serializes commit and publication across command, provider and project writes. Once a commit
  succeeds, publication finishes before cancellation releases the writer. Publishing writes own
  their SQL transaction, so never nest one inside another; import preparation and its ledger write
  run inside it, so a failed import cannot publish rolled-back events.
- Event pruning also keeps Scient's V1 import events (`migration:v1:*`), which V1 source
  reconciliation compares edits against
  ([EventPruneRetention](../../apps/server/src/orchestration-v2/scient-fork/EventPruneRetention.ts)).
- Native queued runs are the only live queue; Scient's queue parts mount in upstream's
  `QueuedRunsControl` ([queue contract](./scient-thread-queue.md)). Saved V1 data is imported, never
  executed ([legacy import](./scient-legacy-orchestration-migration.md)).

See the [glossary](./00_glossary.md) for shared terms and the
[development runbook](../operations/00_development.md) for setup and checks.
