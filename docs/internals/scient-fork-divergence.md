# Scient conversation fork: design, provenance, and T3 divergence

This document is the maintenance contract for Scient's conversation-fork
feature. It records what the feature promises, which parts Scient owns, and the
small set of T3-owned seams that an upstream merge may touch.

## Product behavior

One click on the Fork action beside either a sent user message or a completed assistant
response creates a new conversation at that exact point, in the current workspace. The menu
beside it offers **Fork into a new worktree**. The origin conversation continues independently.
`/fork` captures the running turn when one is active, otherwise it selects the latest completed
assistant response.

- Forking an assistant response retains the transcript through that response.
  The destination waits for the user's next message. A finished response inside a
  run that is still working (for example with a message queued after it) forks
  through that response; the run's later work stays out, its in-progress state is
  copied as history, and the fork marker sits after that message.
- Forking a user message retains only the completed transcript before that
  message. The selected text and images are restored as an unsent, persisted
  destination composer draft so the user can edit or send it deliberately.
  The server never sends the clicked message. The origin answer and all later
  history are excluded.

There is no confirmation form. The server names every fork with the next collision-safe
number among the origin project's siblings (`Title (2)`, `Title (3)`), using captured fork
lineage to recognize generated numbering; a caller-supplied title (MCP) is kept. **Fork into a
new worktree** creates a dedicated Git worktree at the selected historical checkpoint, or a
frozen current-file snapshot for a running-turn fork; the server refuses it when that baseline
cannot be captured safely. An ordinary fork keeps the conversation branch independent while
using the origin project's current workspace; it does not rewind local files. When it works in
the project folder because the original worktree was removed, a notice says so.

A fork in the current workspace never refuses for a workspace reason it can work around. When the
original worktree was removed, the fork works in the project folder and a notice says so in one
line. A fork whose own new-worktree setup is still pending or failed can itself be forked in the
folder it shows. When the fork's checkpoint cannot be saved, it continues without a restore point
(it cannot rewind files to its start). A new worktree still requires its checkpoint.

The new conversation shows the retained transcript prefix. Its first provider
turn uses a native fork only when the destination's frozen proof establishes complete
source ownership and an exact provider boundary. Codex and Claude have qualified
exact-boundary proof paths; weak or incomplete evidence selects portable delivery.
Otherwise, it starts a fresh provider session and receives bounded context from
the saved transcript. The provider session tip alone does not establish a safe
historical fork boundary.

The client navigates to the new conversation only after the fork is ready. A
same-workspace fork is ready when it is accepted; only a new worktree needs
provisioning first. A failed fork is returned as an error instead of exposing a
half-ready conversation as successful.

The destination also inherits safe, durable right-panel intent: files, diffs,
pull requests, Agents, Sources, source PDFs, and portable Scient artifacts.
Live terminal sessions are intentionally dropped. Live browser tab identities
are replaced by one fresh browser surface rather than reusing another thread's
session. Workspace-backed or attachment-backed transient artifact surfaces are
dropped. Open attachment previews stay open on the same file, which the fork
shares; the server's receipt lists the retained files. Attachments outside the
retained prefix, or without a mapping from an older server, are omitted. This
receipt survives client reloads with the pending fork attempt.

PDF reading state belongs to the thread as well as the document. The fork copies
the origin's current reading state once, then the two conversations navigate
independently even in a shared workspace. For a separate worktree, the client
freezes file-PDF viewports at handoff and seeds the destination paths before
mounting their viewers. Seeding happens when the fork is created, before the
client switches to it, because a PDF viewer records its own position as soon
as it opens. If the fork's folder is not yet known then (for example after a
reload), only that fork's right panel is held until its positions are applied,
once. Other threads and later folder changes never hide or remount the panel. Repeated restoration never overwrites a destination's
newer position. Continuity is best-effort and cannot make a provisioned fork fail.

The fork lifecycle has three separate readiness milestones:

1. **Server ready:** the destination thread and its frozen history list are
   committed and, for a new worktree, the worktree is created and verified.
2. **Route selected:** after the server receipt, the client opens the destination
   route. The route may still be loading its authoritative detail subscription.
3. **Thread visible:** the destination detail has reached the client store and
   the route renders the conversation.

These milestones must not be collapsed into a fixed delay or treated as
interchangeable. There is no five-second visibility deadline. An absent sidebar
entry is not evidence that a thread is missing: only an explicit deletion from
the detail subscription permits the missing-thread redirect. This also permits
opening archived originals through the lineage marker.

The clicked message ID is the public boundary. The server validates its role
and durable projection, then resolves the completed conversation boundary and
checkpoint authoritatively; the client never supplies those implementation
details. A first user message legitimately produces an empty retained prefix and becomes the
destination's unsent draft. Re-forking inherited history uses the destination's frozen history list;
its workspace baseline cannot substitute for an earlier historical checkpoint. A user can fork a sent
message or the latest completed response while a newer turn is active. Git
checkpoint availability only decides whether the independent-worktree choice
is eligible; same-workspace conversation forks also work in non-Git projects.
Explicitly addressed archived origins remain readable for this decision;
deleted origins do not.

## Owner decisions on upstream behavior

Alignments keep these as recorded. Changing one needs the owner's decision, not a
merge resolution.

- **`doctor` keeps the original database (decided 2026-10-19).** Upstream's repair
  that deletes `state.sqlite` stays in the code but is never offered:
  `scientOriginalDatabaseDeletable` in `apps/server/src/persistence/DatabaseMaintenance.ts`
  is `false`, and its test fails if the repair is offered. Enabling it needs a
  staleness check under the deletion lock and a Windows-safe removal.
- **Old V1 tables are kept (decided 2026-10-19).** Scient migration 067 drops only
  `projection_state` and `checkpoint_diff_blobs`. `projection_thread_activities`,
  `projection_pending_approvals`, `projection_thread_proposed_plans` and
  `projection_turns` stay: the legacy history import and its per-start refresh read
  them, and Scient migration 016 reads `projection_turns`. Open follow-up, a separate
  PR after measuring the space they take on a synthetic database: a cleanup step after
  the startup import that drops them only once every legacy import is complete at
  `LEGACY_HISTORY_REPAIR_VERSION`, plus an end to the refresh from `state.sqlite`.
  Never drop them unconditionally. v0.6.21 (2026-10-02) is the last release that
  stored conversations only in `state.sqlite`; the import shipped in v0.6.22
  (2026-10-10).
- **Workspace write authorization stays active (decided 2026-10-19).** Upstream's
  `KnownWorkspaces` check and the `.git` write denial cover Scient's saves, creates,
  renames, image uploads and plan saves. They do not affect agents, which write with
  their own tools. Known cases it refuses, to fix by registering the folder rather
  than by loosening the check: a scheduled task's "Use a specific checkout" path that
  is not one of the project's Git worktrees; a draft thread on a hand-made worktree
  outside the managed folders and the project, before its first message; and any
  thread worktree outside the managed folders when `git worktree list` fails. A
  refused Markdown image upload reports a generic internal error.
- **The tasks bar stays on the composer (decided 2026-11-01).** Upstream removed its
  bar in #25401 and kept quiet Tasks rows in the thread. Scient keeps those rows and
  adds its own bar in `apps/web/src/scient/threadTasks/`, mounted once in
  `ChatView.tsx`. If upstream reworks the composer or task items, that is a new
  decision for the owner.

- **Rooms replace T3's guest links (decided 2026-11-13).** Scient's thread rooms
  (several people, roles, people-only messages kept in place, sending a message to the
  agent later) are built beside T3's guest share, which stays unchanged and dormant:
  Scient's share commands open the room dialog, and T3's own routes and page still
  serve a share opened before the upgrade. Port T3 fixes to guest read routes
  (`apps/server/src/guest/GuestShareService.ts`) into `ThreadRoomService.ts` when they
  apply. See [Thread rooms](./thread-rooms.md).

## Native V2 reliability model

Every fork, from web, mobile and MCP, is T3's `thread.fork` through the Orchestrator. Scient's
choices ride on it as `scient: { boundary, workspaceMode }` (`scientConversationFork.ts`): the
boundary is an assistant response, a user message or a running turn. A command without them
(mobile, MCP) forks after the settled run its source point names. All forks share the Orchestrator's runtime check,
transfer allocation, group planning, `ThreadForkService` call and event sequence.
For a conversation fork, [admission](../../apps/server/src/orchestration-v2/scient-fork/ConversationForkService.ts)
hydrates legacy source facts and [plans the exact retained prefix](../../apps/server/src/orchestration-v2/scient-fork/ConversationForkPlan.ts).
[ConversationForkDispatch](../../apps/server/src/orchestration-v2/scient-fork/ConversationForkDispatch.ts)
replaces the live link with frozen facts and commits the history, draft and workspace setup
in the same transaction. An empty prefix has no transfer. Side chats keep T3's live view.
A mobile or MCP fork whose project or folder is unavailable works in T3's
folder without a restore point, as before; a web fork requires its project.

1. The service checks the owning project, source message/run, actual workspace, retained
   attachments, and checkpoint eligibility. Source and destination thread locks use a stable
   order. Automatic titles are allocated on the server; a preview is not permission to use
   stale dependencies.
2. The plan freezes the retained prefix as a history list: an ordered list of the source
   items the fork shows (`scient_fork_history`, see "History by reference" below). It copies
   only what the source may still change or what the fork can act on: items still in flight,
   every item of a run that has not settled, and proposed plans, todo lists and handoffs.
   Shown and copied items have causal lineage but no executable source run, live callback, or
   provider-native item authority. System messages and submitted question answers remain inert
   historical facts. Retained files are shared, not copied.
3. `EventSink` commits the destination, its history list, the copies, lineage/context-transfer
   facts and the command receipt together, plus a `scient-fork.provision` outbox effect for a new
   worktree, through the Orchestrator's ordinary commit. A Scient fence around that commit
   allocates the title under the global title lock, rechecks the folder, and holds any running
   capture. The fork's setup state (workspace mode, folder, checkpoint, retained files, provisioning
   status) is Scient's own record in `scient_conversation_forks`
   (`scient-fork/ConversationForkRecords.ts`), written in the same transaction as the fork's thread
   events and read through `ProjectionStore.getConversationFork`; T3's thread record does not carry
   it, so threads built from a fork (side chats, delegated tasks) cannot copy it. Scient migration 30
   moved existing forks' state there. `forkLineage` (origin, baseline answer, import provenance)
   stays on the thread for now: shells, exports and V1 imports read it. A refused conversation fork
   leaves no receipt, so its identity stays retryable after its cause is repaired; side chats keep
   T3's rejection receipts.
4. For a new worktree, the V2 effect worker calls `ConversationForkService.provision` to create
   and verify the worktree from the frozen checkpoint. Deterministic identities allow recovery and
   retry. A changed existing worktree is not adopted or erased. Setup errors reach clients as plain
   messages; Git output and workspace paths stay in the server log.
5. Only a verified worktree produces `ready`. `orchestration.awaitFork` waits on persisted
   metadata/events before returning the attachment-ID map; the dispatch receipt alone is not
   readiness. A transient failure remains retryable with the same command: repeating an accepted
   fork schedules its failed provisioning again. Terminal failure records abandonment/deletion and releases
   what deleting the fork would. Process-loss recovery requeues safe provisioning effects; live
   events are wakeups, not authority.
6. Turn admission rejects an unready destination. First provider delivery lazily resolves the
   context transfer to exact native continuity or a bounded portable handoff. The frozen
   destination history remains usable if the source is later edited or deleted.

Conversation-only forks share current files without rewinding them. A new worktree requires a
verified historical checkpoint, or a frozen current-file capture for a running cut. Capturing files
and copying the transcript are separate operations while the source keeps running; neither claims
an atomic snapshot of an external provider and the filesystem. Re-forking shown history uses the
fork's frozen history list rather than the ancestor's current projection. Rollback preserves that
inherited prefix.

A running local fork has no fork-time file ref or OID. Its first provider turn captures the
destination's own execution baseline after any intervening file edits. File rewind requires that
exact baseline; a missing ref never substitutes `HEAD`, and shared-workspace restore remains
subject to the V2 ownership guard. Completed forks still retain the selected historical snapshot.

Pre-admission file publication uses `scient_fork_checkpoint_ownership`, a separate internal
resource journal in the V2 database. Each attempt reserves a unique ref and persists its expected
OID before Git can publish it. Scope release and background recovery at startup consult the accepted V2 receipt and
destination metadata. An attempt that was never accepted, or whose command was accepted with
another attempt's snapshot, compare-deletes only its own unchanged ref. A changed ref, or an
accepted destination whose metadata no longer matches, keeps its Git ref while its journal row
is closed. A row stays for a later start only when its workspace is unavailable or its release
fails or times out (for example a locked ref); a live attempt is never reconciled. Journal recovery does not delete branches or worktrees. Accepted retries continue using their frozen ref and OID.
Source/destination command locks retain their stable order. Global title serialization covers
authoritative sibling reads and atomic admission, so another source's local fork can proceed
during a slow file capture.

Running native-text capture has a 12-second pre-admission deadline. Expiration releases the fork
token without retiring the original run. SQL facts already committed by its consumer remain valid.
Accepted provisioning continues under durable receipts; this deadline does not reject or cancel an
accepted destination.

Ordinary execution baselines, completed-turn checkpoints, and running-worktree forks share the
same bounded capture substrate. Changed paths are consumed incrementally with backpressure:
128 MiB of listing bytes, 250,000 records (including rename sources), and 1 MiB per record.
The 512 MiB per-file, 1 GiB changed-byte, and 90-second whole-capture limits remain. Diagnostic
buffer truncation is independent of enumeration completeness. Capture follows T3: objects are
written to a private object directory and linked into the repository before the ref is written,
so an interrupted capture leaves no ref; objects it already linked are unreachable until Git's
maintenance prunes them. Private indexes and object
directories are scoped resources. These limits do not make a workspace containing tens of gigabytes eligible;
workspace ignore rules and maintenance remain separate user decisions.

### Client operation identity and eligibility

User-message forks prepare images before creating the command or destination draft. Unsupported
non-image attachments fail. Unreadable images may be omitted only with explicit user consent;
without a confirmation callback the fork refuses to proceed. The client stages the destination's
text and prepared images in the composer store and flushes draft persistence before saving and
dispatching the attempt. An uncertain outcome retains the draft; a dispatched attempt discards
it only on confirmed rejection or abandonment.

`orchestration.getForkOptions` and `orchestration.awaitFork` are read-authorized queries; a server
that takes Scient's options on `thread.fork` advertises `threadForkOptions`, and a client refuses
to fork on one that does not. It resolves either a specified user/assistant message
or, when neither is supplied, the latest completed assistant boundary. It
checks retained attachment availability and distinguishes an existing local
workspace from a resolvable Git checkpoint. Both the preview and submission
use this query; V2 admission and the provisioning service remain the final authority
because dependencies can change after a preview.

`forkAttempt.ts` journals the exact command, environment, destination and handoff milestones
under `scient:fork-attempt:v2:` in client storage (v1 entries held the former command).
The key includes environment, original thread, and fork entry point. A retry
uses the saved command even if a caller supplies different options. No prompts,
file bytes, or authorized asset URLs are duplicated into this journal; drafts
remain in the existing composer store. Journal writes must succeed before
dispatch. Origin-scoped in-memory ownership survives hook remounts, with Web
Locks preventing concurrent operations in other tabs of the same profile.

Readiness errors carry an optional `forkDisposition`, and T3's dispatch marks a refused command
with `commandDisposition: "rejected"`. `rejected` means a known command rejection; `abandoned` means terminal compensation; `failed`
means provisioning is retryable; `pending`/`provisioning` mean work exists;
`ready` proves completion. Missing evidence is `unknown`, never rejection.
Transport errors without this field preserve both the command and draft.
Once ready, retry only performs the client handoff and navigation. Optional
panel continuity cannot turn a ready fork into a failed creation.

Errors show as a toast. Forking from the same point again resumes an unresolved operation with
its saved command, whatever workspace was chosen the second time. Navigating elsewhere or
unmounting the hook does not cancel accepted server work and does not allow its completion to
steal navigation. Unreadable images in a user-message fork are omitted only after the shared
confirmation dialog; deliberate new forks are possible after the previous handoff has completed.

Automatic names remain server-allocated and custom titles remain authored
command data. Renaming either thread never changes lineage identity. The
marker links by environment and original thread ID, not by title. Provider
selection remains the ordinary model-picker operation on a destination with
no provider session. The provider-switch handoff moves the ordinary draft only
when its prompt and attachment identity still match the captured SHA-256 fingerprint;
changed drafts, queued messages, queue-edit drafts, and queue order remain in
their original conversation. Forking emits no turn-start request.

### History and workspace fidelity

Retained messages and items are bounded by the selected source's durable position, including
system messages: later system facts cannot leak into an earlier fork. Shown items keep their
source identities, presented without live native execution references; copies get destination
identities. The fork's frozen history list, rather than an ancestor lookup, owns re-fork and
rollback history.

Retained files are shared by identity. A file stays on disk while any conversation that shows it
remains: deleting the source leaves files a live fork still shows, and deleting the last such fork
releases them. A file missing from disk does not block a fork; the fork shows what the source
shows.

A local fork uses the original's workspace directory while it exists. When the original worktree
was removed, before or during the fork, a local fork works in the project folder instead: the new
conversation has no worktree path or branch, and the form says so. It never records the missing
folder. A new-worktree fork may still restore the historical checkpoint from the owning project
repository. Only a missing project folder refuses. Provider initialization remains independent of
Git availability for valid non-Git local workspaces.

## Implementation and protected seams

| Owner                                                                                                  | Current role                                                          |
| ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `orchestration-v2/scient-fork/ConversationForkDispatch.ts`, `ConversationForkService.ts`               | Admission on T3's fork, commit fence, provisioning, retry, readiness  |
| `orchestration-v2/scient-fork/ConversationForkPlan.ts`                                                 | Exact retained prefix: history list, copies and shared files          |
| `orchestration-v2/scient-fork/ConversationForkNativeSource.ts`                                         | Frozen native ownership and boundary proof                            |
| `orchestration-v2/scient-fork/ForkHistory.ts`, `ForkCheckpointBaseline.ts`                             | History list reads and writes; checkpoint/worktree substrate          |
| `orchestration-v2/ThreadForkService.ts`, `Orchestrator.ts`                                             | Native run-fork, lineage/context transfer, admission, merge-back      |
| `orchestration-v2/EventSink.ts`, `ProjectionStore.ts`, `EffectWorker.ts`                               | Atomic persistence, read models, provisioning execution               |
| `orchestration-v2/ProviderTurnStartService.ts`, `ProviderSessionManager.ts`                            | Native clone or portable context, exact-session delivery and recovery |
| `orchestration-v2/ContextHandoffBudget.ts`, `ContextHandoffDelivery.ts`                                | Whole-item selection, target allowance, delivery evidence             |
| `orchestration-v2/legacy/`, `persistence/Sqlite.ts`                                                    | Legacy hydration and immutable migration compatibility                |
| `ConversationForkRpcHandlers.ts`, `packages/client-runtime/src/operations/commands.ts`                 | Fork options and readiness queries; the client's fork command         |
| `apps/web/src/components/scient-fork/forkAttempt.ts`, fork hooks, timeline and right-panel integration | One-click fork, draft journal, navigation, and safe continuity        |

Server paths above are relative to `apps/server/src/`. Extend these live services, not V1
`forkDecider`, `OrchestrationEngine`, `ProjectionPipeline`, `ScientForkReactor`, or
`ProviderService`. Files with V2-looking names are not sufficient evidence of production reachability;
check `runtimeLayer.ts` and callers. Legacy SQL tables and Scient migration IDs remain compatibility
boundaries; their historical execution machinery is superseded.

Receipt-aware Stop preserves a running start until its native ownership is known: an
absent provider-turn row does not prove the message was never offered. Ordinary
message startup can cancel its local checkpoint preparation when a committed Stop
reaches the captured run and root. The preparation scope observes the existing
EventSink stream with replay and rechecks the active attempt; cancellation releases
its Git/process scope and workspace lock before the owned declined-start write.
The scope ends before native offering. Adopted provider work already runs and retains
native control. Upstream's effect ordering and transactional cancellation remain the
shared machinery; do not add an interrupt lane or cancel native receipt ingestion.

When Stop arrives before the first provider receipt, `PendingStartInterrupt.ts`
plans the interrupt for the exact attempt. `RunExecutionService.ts` registers
the immediate response under the command lock before publishing the receipt.
The durable worker owns retries for that Stop. A late turn whose run already
settled still uses T3's local retry. A confirmed interruption can resolve a
failed ownership read, but cannot replace a native terminal result.

`TerminalQueueHold.ts` decides which unattended messages a user Stop still
holds. When a queued retry reuses a run ID, it supplies the event that retires
the old Stop. The orchestrator commits that event with the new attempt.

The web acknowledgement is owned by `scient/chat/useStopGeneration.ts` and
`StopGenerationAcknowledgement.tsx`. It follows
the captured environment/thread/run/attempt and the durable interrupt request,
clears when that target settles or changes, and keeps Stop available for retry.

`RunStartDecisions.ts` owns the shared current-execution Stop predicate for native
steering and continuation decisions. Match the active attempt's root and native
thread/turn; an old interrupt for the same run is not a Stop on its new execution.
`QueuedRunSend.ts` remains the direct-user-Send queue-release policy, separate from
`scient/orchestration/TerminalQueueHold.ts` and its attempt/release-receipt fences.
`DelegatedChildSettlements.ts` only triggers the existing parent-locked app-owned
task finalizer after native children settle. Keep the result-readiness guard for
older untagged runs too; neither that subscription nor a failed root owns a second
task result or queue release.

### Extracted owners and host mounts

The separation map below describes the adopted source, not a proposed move or a qualification
receipt. Keep generic host orchestration/rendering in place and compose the named Scient policies
at narrow mounts. An owner name alone does not prove that its branch is live; follow its callers
and the deciding ownership conditions. Apply the
[extraction continuation rules](./upstream-alignment-protocol.md#keep-scient-implementation-outside-upstream-hosts)
when changing these boundaries.

#### Orchestration policies

These hosts are under `apps/server/src/orchestration-v2/`. The extracted policy owners are in
[`scient-fork/`](../../apps/server/src/orchestration-v2/scient-fork/), alongside the fork service,
repositories, independent schema/migrator and context-history helpers.

| Host mount                                                            | Extracted owners                                                                                                                                                      | Boundary to preserve                                                                                                  |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `EventSink.ts`                                                        | `CommitPublication.ts`, `NativeModelContextWindow.ts`, `PendingStartOwner.ts`, `sourcePlanConsumption.ts`, `committedQuestionAnswers.ts`, `runningForkSource.ts`      | Transactional current-owner checks, canonical append/projection/outbox, masked commit and both publication buses      |
| `Orchestrator.ts`                                                     | `RunStartDecisions.ts`, `SettingExecutionOwner.ts`, `ProviderWorkAdmission.ts`, `DroidHeldSteer.ts`, `CheckpointRollbackCompletion.ts`, `ConversationForkDispatch.ts` | Thread-lock admission, captured queued modes, busy-owner preservation, held-steer and rollback ordering               |
| `Orchestrator.ts`, `EffectWorker.ts`                                  | `SteerInputRefusal.ts`                                                                                                                                                | A user's steer over the input limit settles once, with one error child of the steer; its run keeps going              |
| `ProviderTurnStartService.ts`                                         | `PortableTurnStart.ts`, `PendingStartOwner.ts`, `NativeModelContextWindow.ts`                                                                                         | Stop-before-offer checks and frozen native-or-portable history delivery                                               |
| `Orchestrator.ts`, `EffectOutbox.ts`, `ProviderTurnControlService.ts` | `PendingStartInterrupt.ts`                                                                                                                                            | Receipt-aware Stop planning and its private request; native identity comes only from observed receipts                |
| `RunExecutionService.ts`                                              | `RunExecutionFinalization.ts`, `NativeWorkflowOwnership.ts`, `PendingStartOwner.ts`, `RefusedChildThreads.ts`, `runningForkSource.ts`                                 | Cancellable local preparation, exact finalization, subscriptions, refused children and transferred workflow ownership |
| `ThreadForkService.ts`                                                | resets only (rooms, source work, Scient fork facts on side chats); `ConversationForkDispatch.ts` overlays the frozen facts                                            | T3 builds every fork; Scient owns the prefix and exact native boundary proof                                          |
| `ThreadManagementService.ts`                                          | `ThreadDispatchCloneGuard.ts`                                                                                                                                         | Reject unavailable clone state before hydration/native dispatch                                                       |
| `ProjectionStore.ts`, `EffectWorker.ts`                               | `RollbackAttachmentRetention.ts`, `ConversationForkService.ts`                                                                                                        | Retained attachment references and durable provisioning, not a second execution authority                             |
| `ContextHandoffBudget.ts`, `ScientContextHandoffPolicy.ts`            | `context/historicalItems.ts`, `context/handoffBudget.ts`                                                                                                              | Whole-item history selection and Scient preset allowance                                                              |

`scient/orchestration/TerminalQueueHold.ts` remains the server terminal hold policy mounted by the
orchestrator. `scient/skills/ScientV2SkillTurn.ts` and `ScientSkillSession.ts` own trusted skill
preparation/session behavior at turn-start and control mounts. The retained `legacy/` readers
are import/recovery boundaries, not replacements for these execution services.

#### Provider session and adapter policies

Session and adapter policies live in
[`orchestration-v2/scient-provider/`](../../apps/server/src/orchestration-v2/scient-provider/).
The adapter still owns its native provider protocol.

| Host mount                                                   | Extracted owners                                                                                                             | Boundary to preserve                                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `ProviderSessionManager.ts`                                  | `StartupSessionHold.ts`, `SessionRetirement.ts`, `SessionAuthority.ts`, `ProviderTextSnapshots.ts`, `PiSessionFileLeases.ts` | Exact runtime/generation admission, physical release/join, text-snapshot consumers and Pi file leases |
| `Adapters/CodexAdapter.ts`                                   | `CodexNativeSession.ts`, `CodexPresentation.ts`, `ProviderTextSnapshots.ts`, `NativeTurnReceipts.ts`                         | Launch-scoped capacity/selection, offered-versus-accepted receipt and native presentation             |
| `Adapters/ClaudeAdapter.ts`, package-owned OpenCode adapters | `ClaudeWorkflowMemberPresentation.ts`, `provider/OpenCodeDriverComposition.ts`, package-owned `turnAcceptance.ts`            | Coordinator-owned workflow observations and provider-confirmed prompt boundaries                      |
| Package-owned Pi adapter                                     | `provider/PiDriverComposition.ts`, package-owned `inputCapabilities.ts` and `nativeSelection.ts`, `NativeTurnReceipts.ts`    | Native input eligibility and confirmed selection without moving Pi protocol/FS reads                  |
| `Adapters/NativeSessionAdapterV2.ts`, `OmpAdapterV2.ts`      | `NativeProducerLifecycle.ts`, `NativeTurnReceipts.ts`, `OmpProcessOwnership.ts`                                              | Retained native producers and OMP process ownership; Pi remains a separate protocol                   |

[`AntigravityTurnOutcome.ts`](../../apps/server/src/provider/acp/AntigravityTurnOutcome.ts) keeps
its trajectory reads and Google API error mapping, with marked `httpStatus` fields. One marked
mount hands any other error step to
[`AntigravityHarnessFailure.ts`](../../apps/server/src/scient/providerLifecycle/AntigravityHarnessFailure.ts),
which names a tool server that failed to start and passes the harness text through
[`providerFailureText.ts`](../../apps/server/src/scient/providerLifecycle/providerFailureText.ts)
before bounding it. The shared ACP adapter's inactivity watchdog adds its `prompt_inactivity` code
inside its existing marked Scient message region.

Provider packages own native protocol, selection, and executable probing. Scient composes its
policy in [`AppProviderDriverComposition.ts`](../../apps/server/src/provider/AppProviderDriverComposition.ts),
[`PiDriverComposition.ts`](../../apps/server/src/provider/PiDriverComposition.ts),
[`OpenCodeDriverComposition.ts`](../../apps/server/src/provider/OpenCodeDriverComposition.ts), and
[`CursorDriverComposition.ts`](../../apps/server/src/provider/Drivers/CursorDriverComposition.ts).
Scient-owned prompt and runtime wording lives in
[`ScientProviderInstructions.ts`](../../apps/server/src/provider/ScientProviderInstructions.ts) and
[`ScientRuntimeInstructions.ts`](../../apps/server/src/provider/ScientRuntimeInstructions.ts).
The shared provider packages retain their generic defaults and first-run, slash-command, MCP and
mode-change gates. The app compositions inject Scient copy through optional hooks; Pi's generated
extension receives the same app-owned wording without changing its canonical tool projection.
[`MuseDriverComposition.ts`](../../apps/server/src/provider/MuseDriverComposition.ts) supplies
Muse's runtime copy, managed executable, native account controller and lifecycle presentation
through the package's optional `resolveRuntime` hook, while retaining its single native driver.
The shared auth flow's one marked seam, `accountVerified: false`, settles a native credential
write to idle instead of a verified sign-in; shared Settings, onboarding and mobile read it through
[`providerAuthPresentation.ts`](../../packages/client-runtime/src/providerAuthPresentation.ts).
Muse's account lease, native session close and background-generation admission stay in
[`MuseAuth.ts`](../../apps/server/src/scient/providerLifecycle/MuseAuth.ts).

[`ProviderHostLive.ts`](../../apps/server/src/provider/ProviderHostLive.ts) supplies server paths,
settings, background demand, attachments, and credentials; the provider packages do not read the
application profile directly. Complete current-input validation stays in
[`ScientCurrentInput.ts`](../../apps/server/src/orchestration-v2/ScientCurrentInput.ts) and delegates
formatting to the shared provider package. Native shutdown and OMP remain the physical resource
owners described in [provider lifecycle](./provider-lifecycle.md) and [providers](./scient-providers.md);
relocating a helper does not certify cleanup.

Accounting credentials compose through `usage/usageAccountingSettingsSecrets.ts` in the shared
`settingsSecrets.ts` visitor. Preserve the shipped `usage-accounting-source-<base64url-id>` key,
redaction, and atomic settings/secret rollback. `ScientProviderCredentialAvailability.ts` checks
only schema-declared secrets after config decoding and before provider factory scope creation;
failed materialization still reconciles the authoritative stored snapshot and removes revoked
instances. These owners do not replace native session lifetime or caller authority checks.

Unlike upstream, a native session also belongs to its provider instance, so replacing an instance
closes its running sessions. `ScientNativeSessionLifetimes.ts` then closes the session's open items
and reports it stopped, because a closed session cannot end its own event streams. That lets the
manager release it and fail any run still open.

#### Contracts, transport and composition

| Host mount                                                           | Current Scient-owned modules                                                                                                                                                                                                       |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts/src/orchestrationV2.ts`, `rpc.ts`, `settings.ts` | [`contracts/src/scient/`](../../packages/contracts/src/scient/): V2 fork/schema additions; scientific, skill, provider-connection, custom-model, file-opening and document-PDF RPCs; provider/compute settings and thread sections |
| `packages/contracts/src/environmentHttp.ts`, `ipc.ts`                | `scient/environmentHttpGroups.ts`, `desktopBridge.ts`, `desktopPreview.ts`, `desktopVoiceBridge.ts`; generic HTTP/IPC schemas stay in their hosts                                                                                  |
| `apps/server/src/ws.ts`                                              | `orchestration-v2/scient-fork/ConversationForkRpcHandlers.ts`; `scient/` provider-lifecycle, file-opening, document-export, scientific and compute RPC handlers; workspace entry/error and project-folder policies                 |
| Server layer/WS service composition                                  | [`ScientServerLayers.ts`](../../apps/server/src/scient/ScientServerLayers.ts), `ScientWsServices.ts`, `ScientRpcObservers.ts`, `ScientAssetUrls.ts`; individual capability HTTP modules remain under `scient/`                     |

These are mounts into the existing public contracts and composition graph, not parallel private
transport schemas. Preserve public encoding, endpoint registration and current error semantics.

#### Keep-awake

The app-wide hold is T3's `apps/server/src/background/KeepAwake.ts` and its server setting
`keepAwakeWhileAgentsWork`. One marked seam there swaps T3's run-status query for Scient's work
(`apps/server/src/scient/keepAwake/`: executing threads with a live provider session or inside the
start grace, not monitors, PR watches or threads waiting on a person or another thread), re-read on
any thread event (batched) and each minute. The hold asks only `anyWorking`, which stops at the first
owned thread (start grace needs no read), while the desktop endpoint reads the full `work`; another names the inhibitor "Scient". `server.ts` wires
the service in. The per-thread "Keep computer awake until done" stays on the desktop
(`apps/desktop/src/scient/keepAwake/`): it polls the same work endpoint and holds Electron's
`powerSaveBlocker` for chosen threads only; choices stay in memory, because quitting ends the work
they cover, and the menu item hides while the app-wide setting is on. Upstream files only carry
marked mounts: `KeepAwake.ts`, `server.ts`, the HTTP group, `main.ts`, `DesktopIpcHandlers.ts`,
`DesktopLocalEnvironmentAuth.ts`, `preload.ts`, `channels.ts`, `Sidebar.tsx` and
`threadActionMenu.logic.ts`.

#### Web and desktop surfaces

Web capability owners are under [`apps/web/src/scient/`](../../apps/web/src/scient/). Their hooks
and components compose into the existing host surface; the directories below group related owners,
not a requirement to relocate the whole host.

| Host surface                                                    | Current extracted owners                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ChatView.tsx`                                                  | `fork/chatViewFork.tsx`, `chat/` request-error/agent-panel/token-limit/revert diagnostics, `chat/editFromHereRewind.ts` (Edit from here skips the dialog in a project-folder thread that reaches no tracked folders or repositories when the server recorded that no later turn changed files; mounted in `components/chat/useTimelineRewind.ts`; the evidence is `changesKnown`, set by `orchestration-v2/scient-fork/CheckpointChangeEvidence.ts`), `rightPanel/`, `skills/useEffectiveActiveProviderSkills.ts`, `compute/useComputeOwnedSurfaces.ts` and `chatComputeFigureFollower.tsx`, `fileSurfaces/useChatSurfaceSaveGuards.ts`, `threadTasks/ThreadTasksBar.tsx` |
| Composer/session queue mounts                                   | `threadQueue/` submission identity, optimistic presentation, the queue control's Scient parts (`useScientQueueParts.tsx`) and the pre-native recovery notice; `sessionLogic/providerOptions.ts` and `skills/` policies                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ChatView.tsx` / `chat/MessagesTimeline.tsx` reading and follow | Scient-only files inside upstream's `components/chat/`, not under `scient/`: `readerScrollPolicy.ts`, `readerScrolling.ts`, `readingPositionStore.ts`, `responseFollow.ts`, `useBoundedAnswerFollow.ts`, `liveFollowOffset.ts`, `useTimelineEndControl.ts`, `unreadTimelineMessages.ts`; `timelineScrollAnchoring.ts` keeps upstream's in-memory map with marked storage calls; ChatView's reader navigation stays in marked regions (shared refs with upstream's anchor callbacks)                                                                                                                                                                                       |
| Chat streaming and motion                                       | `components/chat/useStreamingBlockEntrance.ts`, `liveActivity.tsx`, `workingRowExit.ts`, `ThinkingRowFade.tsx`, `timelineWorkingState.ts`, `timelineEntranceMotion.ts`; `presentation/scient-live-activity.css` and `scient-streamed-reveal.css` (one marked import in `index.css`); mounted in `ChatMarkdown.tsx`, `MessagesTimeline.tsx` and `ChatView.tsx`; Stop through `chat/useStopGeneration.ts`                                                                                                                                                                                                                                                                   |
| `chat/MessagesTimeline.tsx` / `.logic.ts` timeline rows         | `threadTimeline/keptAnswers.ts` (rule in `@scientfactory/conversation/answer-visibility`; earlier real answers of a settled turn stay visible, the terminal-message rule is unchanged) and `postHandoffSetup.ts`; `fork/forkTimelineMarkers.ts`, `ForkMarkerSeparator.tsx`, `historicalTimelineTurns.ts`, `forkCheckpointMessages.ts`; `presentation/traceIconSet.tsx` and `traceIcons.ts` (consulted before upstream's `WorkEntryIcon` switch), `compactPathLabel.ts`, `TracePathLabel.tsx`, `ScientTraceSymbol.tsx`, `subagentRowGroups.ts`, `AgentSpawnRow.tsx`; `components/chat/liveActivity.tsx`, `unreadTimelineMessages.ts`                                       |
| Markdown/message rendering                                      | `markdown/` (`scientWordsHast.ts`), `math/`, `bidi/`, `images/`, `presentation/` (`ScientRichFence.tsx`; chat code blocks are T3's `chat/MarkdownCodeBlock.tsx` with a `dir` prop), `clipboard/` (`chatMarkdownPipeline.ts`, `mathClipboard.ts`), `fileOpening/` and `markdownEditor/FileCitationHoverCard.tsx`; `ChatMarkdown.tsx` keeps upstream's layout and renderer names, and generic Markdown image classification/context/direct-media/workspace fallback remains there, with every Scient edit in a marked region                                                                                                                                                |
| File/editor/viewer mounts                                       | `fileSurfaces/` editor bindings, lazy surfaces, read recovery and viewer refresh; `fileOpening/`, `files/`, `markdownEditor/`, `pdf/` and `latex/`; upstream file/runtime helpers remain with their hosts                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Command palette/sidebar mounts                                  | `commandPalette/scientCommandPalette.tsx`, `sidebar/` and `sections/`; retain the complete await → currentness check → side-effect continuation in the owning callback                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Settings mounts                                                 | `settings/` navigation/visibility and feature-owned settings rows under `skills/`, `providerConnection/`, `analytics/`, `bidi/`, `keyboard/`, `typography/`, `wordExport/` and `onboarding/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Desktop settings/backend/window mounts                          | [`settings/scientDesktopSettings.ts`](../../apps/desktop/src/settings/scientDesktopSettings.ts), `backend/scientAnalyticsMetadata.ts`, `backend/scientBackendLaunch.ts`, `window/scientMainWindowSizing.ts`; native launch and window lifecycle stay in their desktop hosts                                                                                                                                                                                                                                                                                                                                                                                               |

`threadTimeline/messageRefusals.ts` places an error whose parent is a user message, such as a
steer the provider-input limit refused, right after that message and outside folded work.

`images/useWorkspaceImageRefresh.ts` is the shared pending-edit invalidation policy
for upstream inline assets and Scient standalone image cards. Keep ordinary chat
cached and file-preview retained pixels stable across mere capability refreshes.
Explicit workspace revisions invalidate that retained identity; a still-waiting
asset must not become the retained pixels of the new revision.

Prompt-link identity and copy policy live in `packages/shared/src/scientPromptLinks.ts`; the
upstream parser retains generic mechanics. Desktop/web producers use registered Scient links
without a hosted prompt authority. Mobile producers retain the actual binary's Expo scheme.
Default-browser, cloud, and mobile publication holds remain independent. Sidebar bulk updates
compose through the existing `scient/desktopUpdate/updateReadyNotice.tsx` singleton; exact service
versions require current owned GitHub artifact availability from `serverReleaseAvailability.ts`,
while the backend retains update permission, preflight, and installation authority.

The map is source ownership evidence only. It does not replace public-codec, SQL/rollback, provider
lifetime, packaging or manual UI acceptance evidence, and it does not turn source-text seam guards
into behavior tests.

### Live Scient migration preflight

The upstream migration host [`Migrations.ts`](../../apps/server/src/persistence/Migrations.ts)
mounts [`scientMigrationLedger.ts`](../../apps/server/src/persistence/scientMigrationLedger.ts)
after preview reconciliation and before any migration runs. This Scient owner validates the
entire recorded ledger even for a partial migration request: shipped names and defined steps
are immutable; intentionally retired IDs remain accepted. Keep the validation at this exact
host boundary so an incompatible ledger cannot silently skip a shipped migration.

[`Sqlite.ts`](../../apps/server/src/persistence/Sqlite.ts) still invokes the independent
[`scientMigrator.ts`](../../apps/server/src/orchestration-v2/scient-fork/scientMigrator.ts) runner.
Keep `scient_schema_migrations` separate from upstream's ledger and preserve its immutable ID/name
manifest. Before applying migrations, the runner transactionally reconciles legacy `applied_at`
ledgers into the canonical shape without losing their timestamps, applies the explicitly coded
former-import-17 compatibility repair, and validates the recorded ledger. Gaps, changed names,
and future IDs fail before migration: accepted rows must be a contiguous prefix of the manifest.
These bounded compatibility repairs do not authorize general renumbering or ledger rewriting.

## Provider context delivery

A fork keeps the full visible transcript. Automatic context starts at the last started
`/clear` in the selected prefix, following T3's scheduled-session and cancellation rules.
The fork stores that position and any interleaved exclusions with its provisioning record.
A reset prompt opened as a draft starts with empty context and creates no transfer.
When an earlier reply lands after a later prompt, forking the reply drops the later turn
and keeps the original positions for looking up frozen versions. Live T3 forks and older
copied transcripts contribute reset markers from their inherited prompts. Older frozen
forks use saved prompts and skip runs known to have been queued or cancelled before
starting at the time of the fork. The server caches those results by database, thread and
fork command. Older handoffs without positions use item IDs to exclude cleared messages.
A summary that cannot be split across a reset stays available by explicit read. A later parent reset cannot
change an earlier selection.
For a truncated context, use portable delivery because a native end point alone cannot
prove which earlier turns the provider would include.

`ConversationForkNativeSource` freezes ownership proof into destination metadata. Admission and
`ProviderTurnStartService` recheck the selected instance, driver, capabilities, source root run,
accepted attempt, provider thread, and inclusive boundary. Codex requires a strong native turn.
Claude can use a canonical non-synthetic root assistant UUID only with matching recorded boundary
and retained ownership evidence. Incomplete prefixes, imported history, running cuts, provider
changes, and unsupported exact boundaries use portable context. An unavailable native clone
falls back to the destination-owned prefix rather than pretending a session tip is equivalent.

V2 persists `ContextTransfer` and `ContextHandoff` facts through `EventSink`. Transfers record
native or portable resolution; handoffs record delivery to a particular native thread. The session
manager owns live scopes and credentials. Context delivery persists `pending` before injection or
inline send and `injected`/`inline` after acceptance. Ambiguous pending delivery requires a fresh
native thread before retry. A command receipt alone is not proof of native history acceptance.

Portable delivery keeps eligible history items whole. Selection prioritizes the latest user item,
latest assistant item, and original user item, then fills from newest to oldest; selected items
are rendered in chronological order. Oversized items are omitted, never truncated into anchors.
Generic provider switches retain T3's byte allowance. Scient fork, import and recovery history
keeps the user's context preset and a three-byte token estimate, with the receiving model,
occupancy, current input, attachments and headroom deciding the final allowance. Larger presets
are not clamped to T3's 64 KB ceiling. Cost includes encoded wrappers and attribution.

Keep this policy divergence while replacing transcript staging: handoffs retain immutable source
membership, delivery/status records retain the source ID, and source edits preserve one shared
old body before rewriting it. Frozen fork versions remain authoritative. Normal SQL reads remove
legacy handoff bodies before hydration; bounded source readers preserve old embedded histories
and summary-only text. The existing V2 event transaction, delivery receipts and pending-delivery
uncertainty own execution. See [context handoffs](./scient-context-handoffs.md).

Archived bodies are stored once. Before the 2026-10-13 reference change, handoffs copied whole
conversations into the archive, once per status event; on one real database 1.6M archived
messages were copies of 279k distinct bodies. A background pass at 10% duty
(`shareLegacyContextHistories`, started by `DatabaseStorage`) moves each verified source to the
content-addressed `scient_history_bodies` table, recording it in `scient_handoff_shared_sources`
and `scient_handoff_shared_messages`. Hashes cover the stored bytes and bodies are copied inside
SQLite, so readers return byte-identical text; a source that does not verify stays inline. A
large `summary` on a handoff timeline item that equals its own source's summary keeps a 960-char
inline prefix (all the delta summarizer reads) and a private `scientSummaryBody` reference that
wire and detail reads never return. Freed pages return to disk only through the offline repair
in Settings > Storage; databases copied from V1 keep `auto_vacuum = NONE` until then.

Cleanup acceptance must cover the actual default Scient composition and resource use, alongside
native/portable continuity and frozen visibility. Testing an unused budget formula or forcing the
generic fixture policy does not establish Scient's behavior. Check serialized bytes fetched,
selected and persisted, peak allocation and disposal, plus restart/rebuild and old-source recovery.
Generic accounting and selection import provider-core directly; only presets, provenance and
inert historical-item eligibility belong in the Scient policy boundary.

| Cleanup decision             | Retained guarantee                                                                     | Owner and deciding proof                                                                                               |
| ---------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Keep policy, replace staging | Receiving-model presets and whole-item selection share one allowance                   | `ContextHistorySource`, `ScientContextHandoffPolicy`; default SQL budget and selector-parity tests                     |
| Keep frozen references       | Ancestor changes and repeated forks cannot move a captured source                      | `ContextHistoryCandidates`, `ContextHistorySource`; exact-position and shared-body tests, native fork continuity       |
| Compatibility reader         | Old embedded and summary-only history remains available without routine full hydration | `ContextHistorySql`, `JsonStringFieldPage`; large SQLite row, corrupt metadata, escape/offset and frozen-summary tests |
| Adopt shared mechanics       | Generic priority, attribution and cost remain upstream-shaped                          | provider-core `handoffBudget`; production budget and provider-switch tests                                             |
| Replace broad event reads    | Attachment publication proof retains receipt/currentness and locked recheck            | `AttachmentPublicationProof`; publication, receipt and rollback reconciliation tests                                   |

The source resolver is required in the live projection-store composition. Native occupancy reads
measure scalar bytes before hydration; export traverses retained summaries once in chunks and
refuses beyond its declared in-memory capture allowance. Resource witnesses use large rows
constructed in SQLite, measure JavaScript heap separately, and check single-source, shared-source,
legacy startup and disposal-sensitive delivery behavior. These automated witnesses do not establish
installed-build, hosted CI or real-provider acceptance.

The retained app prefix can include reasoning and tool facts even when portable provider delivery
cannot replay them. Historical callbacks and approvals never become active execution. The recovery
pointer names `scient_thread_inspect` and omitted item identities. Native session parity is an optional
proved strategy, not a promise made by a textual handoff.

### Running-turn forks

Scient's message-boundary service can capture a running cut in addition to completed boundaries.
The planner freezes the retained durable items as partial history and excludes later output.
Already-persisted image attachments are remapped and copied with the retained prefix.
The superseded V1 live-image/flush helpers are not a native execution dependency.
A new-worktree request captures
current files into a frozen ref before provisioning; retries use that captured ref. Pending tool,
approval, or question state is copied only as history. A native clone needs a completed exact root
boundary, so a running cut takes the portable path. Source execution continues independently.

A running fork never refuses for a reason inside the source run. Live text capture (Codex only)
adds the reply text not yet saved. `scient-fork/RunningTurnFork.ts` owns it on the fork side: it
chooses the live owner (`runningTurnCaptureTarget`), captures before the Orchestrator takes the
fork's thread locks, and fences the commit; `scient-provider/ProviderTextSnapshots.ts` owns the
session-manager registry of live owners, run consumers and waiters. When the capture is unavailable, fails, times out, or the run
moves on before the fork is saved (it finishes, stops, or its session is replaced), the fork keeps
the history saved at that moment, logged as `Running fork forks saved history without live text`.
A run that settled before planning forks through its saved end; a run that saved nothing yet forks
the history before it. Only a fork with nothing to show, or a real workspace loss, still refuses.

## History by reference and request recovery

`scient_read_fork_history` lists the items a fork shows in order. Full 32-item blocks can
be shared across forks. The tail and older rows live in `scient_fork_history`. Each member
points straight at its owner. When a nested fork matches its parent's block at the same
position, the writer can add a reference directly. It compares every member and the count
with the retained plan before committing. The child keeps its own frozen versions, so
changing the parent or releasing its block reference cannot change the child's history.

The fork never changes afterwards. Before any event rewrites an item or message a fork shows,
`EventSink` keeps the stored version for that fork in `scient_fork_frozen_items` (same
transaction; the first rewrite wins), and every reader prefers it. Identities never change, so open
clients and the fork's baseline stay valid; a fork of a fork inherits its parent's kept versions.
Rollback and deletion of the source are soft and leave the listed items in place.

`ProjectionStore` reads the list wherever it reads a fork: full projections, windows (one window
rule across shared and own turns, chosen from the list's turn starts in SQL), timeline pages,
bounded snapshots, message and shell counts, item detail and inline images, turn-start history and
handoff items. Shown items look the way copies always looked: no run, node or provider references,
in-flight work interrupted, `inheritedFrom` naming the owner, the fork's thread id, and their
position as ordinal. A projection rebuild replays events and keeps both tables.

Files are shared: a fork shows its history's files, and a message can reuse a file another
conversation owns. So deletion plans no immediate file cleanup. A `scient.release-thread-files`
effect runs after the deletion commits and releases the files the lineage's deleted members name
when no live conversation names them: no live member of the lineage (messages, question answers,
tool pages, historical system messages, a fork's shared-file list), and no message or fork's
shared-file list anywhere else. Names compare without case. Like rollback pruning, it decides and
unlinks under attachment arbitration and waits, past the usual attempt limit, while an admission
holds a file. A file kept for another conversation is released by that conversation's deletion.

Forking time no longer grows with history size beyond reading the source once to plan: a
37,000-item conversation forks in about 0.4 s (was 5.6 s). Provider delivery may omit whole items
for context capacity without deleting app history.

The client journals the command/destination identity before dispatch. An uncertain transport
outcome retains that identity and the unsent draft; retry reads the durable command receipt and
provisioning status. Once the server is ready, retry resumes only client handoff/navigation.
Leaving the conversation cannot cancel committed server work or let its completion steal navigation.

### Deleting a fork

Discovery walks from live threads, pending merge-backs and saved handoffs to their sources
on a reader. Before each Scient delete batch the writer checks the same graph in reverse,
starting at the single deleted thread. Scient migration 33 indexes the run fork, shared block
and legacy handoff lookups. Keep the two traversals in sync when adding an ownership edge.
Both paths check deletion, pending work and active delegation. A deleted intermediate fork
can still connect a live thread to its source.

## Omitted-history recovery

Migration 155 replaces the handoff reader and resets the handoff scan cursor. It leaves
existing payloads in place. Background maintenance can pack accepted delivery records over
4 MiB and up to 8 MiB as ordered 64 KiB frames. Each frame carries a checksum. The envelope
checks the entire sequence, and the writer compares the decoded bytes with the current row
before swapping. Pending deliveries and larger records stay intact. The original 4 MiB
single-frame limit still applies to tools. For future schema rebuilds use the view helpers
in `156_PackedHistoryGuards.ts`. Migration 156 rejects direct JSON rewrites that leave a
packed copy unchanged. Read the full payload through the view and clear `scient_packed`
in the same update when replacing it. Doctor restores the original JSON one receipt at a time and keeps
the migration ledger, so older servers still refuse the upgraded profile.

A fork's first provider turn receives a bounded transcript, so older items can be omitted. Recovery
pointers name `scient_thread_inspect`, upstream's `t3_thread_read` under Scient's tool prefix; it
pages the timeline (`view:"activity"`, `afterPosition`, `itemId`, `textOffset`). Every MCP-injected
provider session receives the `orchestration` grant it requires. It acknowledges a direct child's
terminal result when the complete result is read, so it is not pre-approved in Claude's read-only
sandbox.

Upstream's reader shows a handoff item's short label, not its saved summary. Scient keeps one
narrow tool for that gap: `scient_handoff_summary_read({threadId, contextHandoffId, textOffset})`
returns 20,000-character pages of a retained summary with `nextTextOffset` (null at the end).
History delivery names it, with both IDs, when a summary is too large to include. It needs only the
`threads:read` grant, reads the caller or any non-deleted thread, withholds webhook tokens, never
acknowledges or starts work, and is annotated read-only. The former general `scient_thread_read`
history reader is retired; its name is not a callable alias.

## Safety and bounded compromises

- Message-boundary forks require a durable sent user message or completed assistant response;
  the separate running-cut path captures partial history. Native run-fork also accepts
  provider-finished waiting/failed/interrupted/cancelled runs, with portable fallback. Invalid, stale, unknown, or streaming message IDs fail closed.
  A newer streaming turn is excluded from the retained prefix rather than
  blocking an older fork point.
- A new worktree fails closed if the historical Git checkpoint is unavailable
  (a running-turn fork snapshots the current files instead).
- Rollback never removes a fork's inherited prefix, in the fork or in its source; shown and
  copied facts are history, not executable source runs.
- An untouched proposed title is recomputed by the server at commit time. Only
  an explicit non-empty user edit bypasses automatic numbering.
- Same-workspace mode is honest about sharing current files; only its
  conversation and checkpoint lineage are independent.
- A fork requires a real owning project. Legacy projectless records fail
  closed rather than inventing a workspace or project during replay.
- Retained files are shared, and kept while any conversation that shows them remains, so
  deletion or cleanup of the origin cannot invalidate the fork.
- Portable handoffs keep whole items within a model-window-derived budget and
  account for encoded delivery wrappers; omitted items stay readable through `scient_thread_inspect`.
- Provider acceptance cannot be made globally exactly-once without provider
  idempotency. Scient therefore re-delivers uncertain context on a fresh
  native thread. The prior runtime may have accepted work before the connection failed;
  the durable delivery record cannot manufacture a globally exactly-once guarantee.
- Right-panel continuity copies only safe descriptors. It never reuses a live
  terminal or browser session, never persists authorized URLs, and expires
  pending PDF remaps after seven days.
- A transiently failed durable fork remains recoverable and can be retried in
  place or after restart. A terminally impossible fork is compensated and never shown as a
  usable thread.
- Shared contracts, client runtime, and server behavior are mobile-ready. This
  change intentionally adds no mobile fork UI.

## Upstream update procedure

Before each T3 merge:

1. Fetch the current official T3 head and merge its real history normally.
2. Search the marked T3-owned seams and compare them with this manifest.
3. Resolve conflicts in favor of T3's improved generic behavior, then restore
   only the smallest still-required Scient hook.
4. Check whether T3 added native fork behavior or a generic extension point. If
   so, migrate and delete the corresponding divergence instead of duplicating it.
5. Run fork-focused contract, server, client-runtime, and web tests plus the
   affected package typechecks and a clean merge rehearsal.

The target is not zero changes to T3-owned files at any cost. The target is the
smallest explicit, well-tested change that preserves product quality without
building a parallel generic platform.

## Verification checklist

Qualify through live V2 owners, not tests of the removed V1 engine or provider service:

- `ConversationForkPlan.test.ts`, `ConversationForkService.test.ts`, and `ThreadForkService.test.ts`:
  exact first/latest/user/running boundaries, frozen prefix, identity, non-Git and workspace choices.
- `ConversationForkHistoricalTurn.integration.test.ts`, `ConversationRunForkPrefix.integration.test.ts`,
  `ConversationForkSystemAttachments.integration.test.ts`, and native answer/boundary suites:
  imported/re-forked prefixes, inert callback answers, system facts, and owned attachment bytes.
- `ConversationForkNativeSource.test.ts`, `ConversationForkNativeContinuity.integration.test.ts`,
  `ConversationForkClaudeBoundary.integration.test.ts`, and provider replay gates:
  exact native proof, target changes, unavailable cloning, portable fallback, and source deletion.
- `ContextHandoffBudget.test.ts`, `ContextHandoffService.test.ts`, `EffectWorker.test.ts`, and
  `ProviderTurnStartService.scient.test.ts`: whole-item budgeting, uncertain delivery, provisioning recovery,
  durable receipts, and first-turn readiness.
- `ConversationForkDispatch.test.ts`: mobile/MCP forks on the frozen path, numbered titles, side
  chats without fork state, rooms left behind, refusals without a receipt.
- Client-runtime and web fork tests: toast errors and resumed attempts, readiness before navigation,
  staged unsent draft, ownership through remount/reload, route visibility, safe panels, and
  independent PDF reading state.

Preserve immutable migration/import tests separately. Synthetic/replay coverage does not establish
real-provider compatibility, packaged-platform support, or the user's visual acceptance.
The prototype and hardening history remain in Git; [historical PR descriptions](./scient-fork-pr-descriptions.md)
retain the former V1 implementation narrative.
