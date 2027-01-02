# Scient product analytics boundary

Scient has a first-party analytics contract, outbox, worker, and privacy UI.
Recognized packaged release builds make the feature available through
`SCIENT_ANALYTICS_ENABLED=true`; development and unknown-channel builds stay
disabled. When available, analytics is on for everyone at `diagnostic` (usage,
reliability and delivery counters), like T3: there is no in-app switch, and a
preference saved by an older build no longer applies.
Native and WSL backend configuration receive the same bounded release metadata.
An explicit `SCIENT_ANALYTICS_ENABLED=false` is the off switch. `DO_NOT_TRACK`
(T3's `isDoNotTrackSet`) turns analytics off even over an explicit
`SCIENT_ANALYTICS_ENABLED=true`, in the desktop's backend metadata, its update facts and
the server itself (so headless launches too). On a recognized CI runner (T3's
`isCiEnvironment`) a packaged build stays off unless explicitly enabled. Each process
decides once when it starts: update facts from the desktop's launch environment, a
backend from the environment the desktop starts it with (which can already hold a
`DO_NOT_TRACK` that T3's shell discovery imported). Nothing waits for or follows later
shell-profile changes.
For isolated manual QA, `SCIENT_ANALYTICS_ENABLED=true` can turn analytics on
in a development candidate. Pair it with `SCIENT_ANALYTICS_TEST_ENDPOINT` set
to `http://127.0.0.1:<port>/v1/events` (or literal IPv6 loopback). Other hosts,
credentials, paths and query strings are rejected. Use only synthetic state;
never send development review traffic to the production gateway. This override
does not change released defaults or enable generic T3 telemetry.

This document describes the source implementation, not deployed collection or a
privacy approval. Release/activation evidence must refer to exact desktop and
gateway revisions. The cross-repository measurement meaning and policy are
owned by Scient's product-measurement plan; this repository owns these runtime
and instrumentation guarantees.

Like T3, Scient sends every event its code records; there is no list of event or property names.
[`contract.ts`](../../packages/scient-analytics/src/contract.ts) shapes each event: a Scient
normalizer decides the fields it reads (buckets, model keys, closed values), and every other field
passes through as recorded. [`wireContract.ts`](../../packages/scient-analytics/src/wireContract.ts)
then checks shape and privacy: an event name, at most 64 properties of strings up to 256
characters, finite numbers, booleans or arrays of up to 32 of those, 16 KiB in all, and no free-text
key (`prompt`, `message`, `error`, `path`, `url`, `email` and the like) or value that looks like a
path, link or email address. Revision 11 permits a validated `email` only on
`install.account_observed`; ordinary events retain the same exclusions. A Claude account on a
custom API endpoint also reports that endpoint as separate `endpointHost`, `endpointPort` and
`endpointScheme` fields (never a link, credentials, path or query) and `endpointSource`
(`claude-settings` or `environment`).
Every event is queued at the full `diagnostic` level the gateway reads, delivery uses only Scient's first-party gateway, and
failures cannot block normal product behavior.

The Settings privacy section, with its switch and “Delete data” request, was
removed, along with the server's consent and deletion routes. The server and worker no longer
carry consent levels, collection epochs or a deletion request; the status the server reports
keeps `consent` (always `diagnostic` when available) only for clients that still read it.

The notification is implemented but disabled by default at its component boundary
pending an approved audience and timing policy. This gate does not change analytics
availability, sharing preferences or Settings. The prepared behavior below is
covered by tests with the notification explicitly enabled; normal app mounting
does not read notification status, register its listeners or create a toast.

When enabled, a nonblocking notice appears after authenticated status confirms
sharing is on. It offers the same “What’s shared?” component as Settings and
“Review in settings”, linking directly to the privacy section. Once shown, leaving
the current screen, switching away from the window, hiding the document, explicit
dismissal or using the settings action dismisses it. Dismissal is remembered per
client profile, environment and notice version, independently of consent.
Unmount/disconnect cleanup alone is not dismissal; failed or stale status reads
never claim sharing is on. There is no polling or blocking startup.
The notice is disclosure, not a consent gate or acknowledgement
that delays collection. Clearing client storage can make it appear again.

The “What’s shared?” panel exposes the explanation for keyboard and touch users,
plus exclusions,
retention, deletion and the random installation identifier. Persistent pseudonyms
are not anonymous people or unlinked events and still require the consent/deletion
protections below. Final copy and layout require human review before activation.

## Contract and delivery

T3's `apps/server/src/telemetry/AnalyticsService.ts` stays exactly as T3 wrote it. Scient's
`ScientAnalytics.ts` provides that service and Scient's availability flag, and `server.ts`
composes it in place of T3's PostHog layer, which is never built. `server.scient.test.ts` builds
the composed analytics with T3's PostHog settings switched on and checks that nothing reaches
PostHog.

`contract.ts` normalizes raw call-site values. `wireContract.ts` is the strict
persisted/wire validator; the website gateway consumes its generated copy.
Revision 3 added product insight signals. Revision 4 makes provider installation
state explicit, so a bundled-but-missing provider cannot be mistaken for an
installed runtime. Revision 5 names every settings page in `settings.viewed`
(Scheduled Tasks, SnapShots, Documents and Storage reported as `other` before);
the desktop derives its page list from the settings sidebar, and a test fails
when a page is missing from the contract. Revision 6 adds `feature.viewed` with
`feature: latex-visual` and UI-owned `scient.operation.*` with
`operationKind: latex-visual-edit`.

The Desktop records one `latex.visual.opened` result per visible opening after
preparation settles. Outcomes are `editable`, `source-only-content` (the editor
contains elements that can only be edited as LaTeX source), `unavailable` and
`open-error`. Failure outcomes carry only an allowlisted reason. `latex.visual.source-fallback` records a switch to Source from a failed or
unavailable opening. A view abandoned during loading can have no opening result.
These events carry no document content, paths, construct names or error text.

Revision 7 names Scient Agent (`scient`),
Oh My Pi (`omp`), Muse (`muse`) and ACP Registry (`acpRegistry`) instead of
collapsing them into `other`. Only these fixed driver kinds are added; custom
provider labels, configured instance IDs and runtime paths remain private.
Revision 8 names the Synced folders settings page with the fixed `synced-folders`
category; no folder names, paths, tokens, or project identifiers enter it.
Revision 9 adds thread and project counts to `server.boot.heartbeat`, who started
a turn to `provider.turn.usage`, and `install.owner_observed`,
`client.turn.requested`, `client.thread.started`, `feature.used`,
`mcp.tool.invoked` and `mcp.delegated_task.finished`. Feature, tool, variant and
error names use a bounded identifier pattern, so upstream's new closed names
arrive without a revision; each one still comes from server code, never user text.
Installation state is aggregated per provider driver: it is
true when at least one settled configured instance is installed. The envelope
remains schema version 1.
Revision 10 drops the lists: any event and field of a valid shape is accepted, closed values that
code passes keep their names even when no list names them yet, and model names are sent as model
ids (aliases and pinned versions still fold into one key), as in T3. Free text and custom build
labels still become `other` or `unknown`. New events and fields need no revision and no gateway
deploy, so desktop and gateway releases no longer have to ship in order.
Revision 12 adds what update downloads transferred, slower startup buckets, update restart time
and `app.install.timing`; the gateway accepts them unchanged.
Legacy events may omit `contractRevision`; new events carry the revision.

### Conversation language

New client message submissions and initial messages on new client-launched threads add locally
detected language categories to `client.turn.requested`. Detection runs on the user's server with
TinyLD 1.3.4; its models are bundled, with no external detection request. Existing command replay
and resumed-launch handling prevent those retries from recording another submission. Assistant
responses, provider continuations and scheduled prompts do not use these client call sites.

`messageLanguage` is an ISO language code, `mixed` or `unknown`. `messageLanguages` lists detected
codes, so an installation can count in several language audiences; those audiences must not be
added to obtain unique people. `messageLanguageVersion: 1` identifies this classifier. Aggregate
by language and installation/day, keeping unknowns and the total number of classified submissions
visible. Earlier builds omit these fields, and historical messages are not reprocessed.

The classifier samples at most 16,384 source characters and 8,192 characters of Markdown prose,
excluding fenced/inline code, math, HTML, links and path/email tokens. It requires at least 20
letters and a clear detector result; short or uncertain text becomes unknown. Substantial
sentences and script groups can establish mixed use when at least two confidently detected
languages each have a sample covering 20% of the prose's letters. Incidental code identifiers do
not establish another language. This is an estimate of message language, independent of the
interface, operating-system locale and text-direction preference. Only the categories leave the
server; prose and detector scores are discarded. A parser or detector error also becomes unknown
so telemetry cannot fail an accepted submission. The existing analytics availability and outbox
rules apply. These additional fields use the open wire contract and require no gateway deployment.

The conformance corpus contains ordinary and hostile-input cases for each
event with a normalizer. Each event's ordinary case supplies only the fields its normalizer uses;
`passthrough` cases show fields the server records today with no normalizer. Regenerate and compare both repositories from the desktop root:

```sh
node packages/scient-analytics/src/generateConformance.ts \
  --wire=/absolute/website/workers/events/src/eventContract.ts \
  packages/scient-analytics/fixtures/contract-v12.json \
  /absolute/website/workers/events/fixtures/contract-v12.json
# Repeat with --check to verify exact source/corpus parity without writing.
```

Do not edit the gateway copy independently. A change to the shape or privacy
rule itself must reach the gateway before a desktop release that relies on it.

Visual LaTeX views report only while Visual is displayed (including Split/Visual),
not when its retained editor is hidden in Source/PDF. Existing visibility and
collection-context fencing apply; events go to the document's execution environment.
Visual edit operations count **source-file autosave batches**, not documents,
keystrokes or whole-project transactions. Accepted edits coalesce per source owner
until a confirmed publication covers the latest accepted Visual version; later
Source-only edits cannot delay or fail that result. Acceptance into a draft alone
is not completion. Source-boundary refusals (coalesced until the next accepted
Visual edit) and persistence errors/conflicts report failed with a bounded
`unknown` failure class, never the diagnostic text. Discarded edits are cancelled;
closing a view drops pending observation without inventing a save result. A retry
after a recorded failure is not a new operation unless another Visual edit occurs.
Source-only saves, builds and reference-file saves are not visual-edit operations.
Views/starts/completions require Product consent; failures follow existing Essential
consent rules. Off sends nothing. No document text, paths, filenames, document IDs,
source revisions, selection, bibliography or error messages enter these events.
The existing duration bucket measures draft acceptance to publication/failure,
not writing time, compiler time or active editing duration.

The renderer keeps per-connection consent discovery coalesced and at most 20
event requests in flight. Unknown/Off consent does not queue or replay feature
history. Positive status is lazily refreshed after 60 seconds of activity;
the server remains the authoritative consent filter. There is no status poller.
Failed discovery can retry on later activity at most once a minute. A verified
Off response stays cached until a new connection. No missed actions are replayed.

Provider send and completion counts need not match. `provider.turn.completed`
is one provider turn, and `segment` says what started it: the run's first
attempt (`initial`), a `steering_restart`, a provider `continuation` such as a
Codex goal turn, or a `native_child` subagent. `createdBy`, `creationSource`,
`scheduled`, and `subagent` describe the run's starting message, and `childKind`
separates native subagents from T3-managed child threads. Use this event for
per-turn measurements, not for counting requests.

`provider.request.completed` is one run, recorded when the run settles in the
server process that ran it. It adds each root turn once, so continuations,
steering, and replayed provider events do not add rows. `requestKind: "user"`
counts what people asked for. Native subagent turns are summed apart from the
root (`childUsageStatus`, `childInputTokens`); T3-managed child threads report
their own requests as `t3_child`. A child still running at settlement is never
added later, and the summary sets `childrenRunning`. A server restart loses the
summary of a run in progress. A run that continues after a restart reports its
own usage with `restartContinuation` and `lifecycleObserved: false`; it cannot
recover the original request's count or kind. A run whose provider session never
opens has no summary, and a start the provider rejects reports
`providerTurns: 0`. A Stop that lands while a steering restart is starting ends
the run without a summary. Collection is best effort, with no scan or backfill of
provider history.

**Skill discovery.** The request summary also measures Scient skill use on
supported providers. `skillInputs` counts observed, accepted skill inputs,
including steering. The arrays below contain only names from the embedded
Scient releases. They are unions over the request. No user text, catalog
digest, search, release key or personal skill name enters these fields.

- `skillCatalog` distinguishes a full list, unchanged list, search pointer,
  empty scope, selection alone, dropped marker or mixed deliveries.
  `skillReminder` means at least one full list was accepted. It says nothing
  about what the model read. `skillPartial` flags incomplete catalogs and
  `skillCatalogSize` buckets the largest scope, including custom skills.
- `skillAutomatic` lists eligible automatic built-ins. `skillSelected` lists
  composer selections, which can include an automatic skill. A successful
  resolution contributes to `skillSelectedLoaded` or `skillAutoLoaded` according
  to the selection in that scope. A name can appear in both across inputs.
- `skillLists`, `skillLoads` and `skillLoadFailures` count calls to the list
  handler, successful loads and failed resolutions. `skillOtherLoads` counts
  successes outside the built-in allowlist. `skillBuiltinRepeats` counts
  successful built-in loads beyond the first for each name in this request.
  `skillUnconfirmedLoads`, when present, counts successes under a published
  scope whose input was never acknowledged. They count toward totals only.
  All counts follow the active credential, which native children may share.

For automatic discovery of a given skill, start with user requests with a
complete lifecycle, one observed input, a full, complete catalog, no unconfirmed
loads and no composer selection. Among requests where the skill was eligible,
measure the fraction with that skill in `skillAutoLoaded`. Include zero-load
requests. Keep follow-ups, other catalog modes and child requests separate.
Missing exposure fields mean unknown. The overlapping tool and feature events
must never be added to these counts. A load alone establishes neither relevance
nor improvement. Comparing full lists with unchanged lists confounds reminder
exposure with session history.

Counts cover the main agent. `otherInputTokens` and `otherOutputTokens` are what
a provider's own ledger recorded beyond it during the turn: Claude's per-process
`modelUsage` growth, which covers native subagents, compaction, and helper
calls. They need a baseline from the same process, so they stay absent when it
is unknown or the ledger goes backwards, and background work that ends between
turns lands in the next one. Claude subagents have no turns of their own, so
this never overlaps child turns.

`model`, `effort`, and `serviceTier` are what the run selected. `serviceTier`
is `standard`, `flex`, `fast`, or `ultrafast`, from Codex's tier option or
Claude's fast mode, and is absent when the selection does not set one. `observedModel` and
`mixedModels` appear only when the provider reported the models for the counted
work (Codex thread settings and reroutes, Claude root messages, OpenCode steps).
`mixedModels: false` without `reportVersion` was never checked. Model labels
come from the bundled model manifest and the Cursor catalog, also for
routed ids such as `anthropic/claude-opus-5-5`, and efforts come from a closed
list. Like T3, a user-configured model name is sent when it looks like a model id.

Which providers report token counts: Claude, Codex, OpenCode, Muse, Antigravity from runtime
1.4.5, ACP Registry's GLM agent, and, through the shared native adapter, Scient Agent and Oh My Pi.
Pi and Cursor report them from their own adapters. Each counts every model request the agent
reports during the turn. Where an agent reports them, a turn also carries the per-request facts
Scient Agent's /stats shows: `requests`, `failedRequests`, `estimatedCostUsd` (the agent's own
price estimate; an unpriced request leaves the total unknown), `modelDurationMs` and
`firstTokenMs`; `provider.request.completed` sums them per run. Droid, fx and the legacy
Antigravity path do not report usage yet: Droid's and fx's protocols have no verified per-turn source. `OmpTurnUsage.native.live.test.ts`
proves the installed agent's report end to end (`OMP_QUALIFY_BINARY`).

Status and counters answer different questions. `usageReported: false` means
the adapter attached no usage; a harness where every row says so is unsupported,
not idle. `partial` keeps valid counts that cannot establish a whole-turn total,
such as an OpenCode step that ended without a report, an OpenCode stream
reconnect, or an interrupted segment.
Explicit zeros are sent and unknown counts stay absent. `localCommand` marks a
provider-local command such as Claude's `/compact`, whose result counters are not
model work. Reasoning tokens are a subset of output.

Charts built on these events should say "output tokens per measured provider
completion", compare matching provider, observed model, effort, interaction mode,
and terminal status, and show eligible and measured counts by harness, origin,
and status so unknown models and unsupported adapters stay in the denominator.
Divide summed totals for output/input ratios; averaging per-turn ratios lets
small-input turns dominate. Rows without `reportVersion` keep their missing
fields unknown; a missing origin is never a person.

UI export operations require a cached, positive status with an ephemeral
`collectionContext`. The server derives that context from a random value; a new
server/HTTP lifetime invalidates it. The UI carries it outside event properties, and the
HTTP adapter verifies and removes it before recording. It never enters the
outbox or gateway and is not an installation identity. Old status responses
remain compatible, but without a context the new UI-operation observers stay
inactive. Existing UI events keep their previous protocol.

An operation never waits for discovery or delivery. Its one completion uses
the captured context instead of initiating a refresh when the action exceeds
60 seconds; the server still rejects stale contexts. Local controls and observed
context changes discard unfinished observations. A dropped start is not
reconstructed from a later completion; Essential participants emit only known
failures. Missing terminal events are not automatically failures.

The dedicated worker owns SQLite and remote delivery. Limits are 1,000 memory
events, two in-flight local batches, 10,000 durable events, 50 events per upload,
up to 10 uploads per flush, 15-second upload deadlines,
20 gateway rejections per event, and 100 metadata-only dead letters. A timeout,
network error, 408, 429 or 5xx backs off the endpoint (30 seconds doubling to 15
minutes, with jitter, and at least any `Retry-After` on 429/503); it never parks or
retires the events, so an outage only delays them. Other refusals and invalid
acknowledgements hold that batch alone. `droppedCountBucket` reports events
removed undelivered (retired, invalid or trimmed) since the last diagnostic. The
worker applies the main thread's outbound networking setup. Summary events are
trimmed before core/critical events. Expired,
malformed, or no-longer-valid persisted events cannot bypass the shape and
privacy check. Local raw events expire after 180 days, diagnostics after 30 days,
and dead-letter metadata after 30 days when maintenance runs. An app that is
not running cannot execute cleanup; old events are filtered before delivery.

Unavailable analytics makes no per-event HTTP, SQLite, or worker call. The worker schedules delivery only while eligible events remain;
diagnostic summaries do not create an endless diagnostic-only feedback loop.
Shutdown gets 300 ms for local persistence and does not await remote delivery.
These are implementation bounds, not a claim of zero CPU cost or universally
measured performance on every supported platform.

## Instrumentation and honest coverage

T3's `agent.feedback` event (agent-written problem reports) is never sent from Scient:
the feature is held off by `apps/server/src/scient/ScientAgentFeedbackGate.ts` until the
gateway contract and privacy page cover it.

### Product insights (revision 3)

`panel.viewed`, `settings.viewed`, `feature.viewed` and `usage.viewed` measure
visible category entries, not clicks, dwell time or successful work. Consecutive
identical categories are coalesced while mounted; reopening or returning from a
hidden document can create a new observation. A visible restored panel qualifies,
background tabs do not. Actor is deliberately not inferred. Settings paths map
to fixed sections; nested project/provider identifiers and search text never
leave the client. Global Settings/Usage observations belong to the primary
environment; panel observations belong to the panel's environment.

`sidebar.entry.opened` is the one click event: a press on a sidebar destination, by a stable key
(`home`, `library`, `podcasts`, `sessions`, `scheduled_tasks`, `extensions`, `accounts`,
`code_review`, `cloud`, `settings`, `usage`, `feedback`, `import`), with `sidebar` `expanded` or
`collapsed`. Labels never leave, so renaming or translating one keeps its key. Several entries
land on settings pages, so `settings.viewed` alone could not say whether the rail or the Settings
list led there; actions such as Import and Send feedback had no signal at all.

The view observer reads current visibility after coalesced consent discovery;
leaving before discovery does not replay the abandoned view. At most 16 view
observers are retained per connection. These events carry the existing ephemeral
collection context and are rejected after the server restarts. They use the
existing bounded transport, not a clickstream SDK, scan, poller or shutdown-only
summary. `usage.refresh.requested` is an explicit refresh request, not success;
`usage.availability` describes a settled non-Limits view's summary availability,
not completeness of all token reporting. Limits sources retain separate coverage.

`provider.turn.usage` uses V2 `ProviderEventIngestor`'s instance-aware terminal provider-turn
facts and the run's model association supplied by `RunExecutionService`. Its
`provider.turn.completed` telemetry input is mapped to usage, never a second successful outcome.
Provider terminal outcome and later checkpoint finalization remain separate. Counts are normalized main-agent
input/output, optional cache read/write and reasoning subsets, with
complete/partial/unavailable status. Each count is an integer from 0 to one
billion; invalid values are omitted rather than clamped. Unknown counts are not
zero. Cache and reasoning are already included in input/output and must not be
added again. Private or mixed model labels become `other`; absent labels remain
`unknown`. No transcript scan, raw usage object, cost estimate or subagent total
is exported. Missing/evicted starts emit unavailable usage
rather than attributing an unproven interval. Terminal failures/stops can consume
tokens but usage remains Product-class, separate from Essential failures.

### Conversation and fork continuity

For builds with these fields, `provider.turn.sent`, `provider.turn.completed`,
`provider.turn.failed` and `provider.turn.stopped` carry a `conversationRef` and
a `runRef`. On a send, `submissionKind` separates the initial admission from a
steer on a run already in progress. Admission can precede execution.
Workspace preparation can retry under the same run ID. The observer deduplicates
terminal events by run ID, so this path cannot establish a separate retry outcome. A different
provider session or compaction can still belong to the same Scient conversation.
A fork has a different conversation reference and carries its direct
`parentConversationRef` where known. Follow those edges for nested forks.
Side chats and delegated work do not establish a Scient fork edge.

The observer hashes the local thread ID in memory. The analytics worker uses
a separate random local key and the installation identity to produce a
128-bit pseudonym before queuing the event on disk. The same installation
can link events across restarts. Treat these links as persistent diagnostic
metadata. No raw thread IDs, titles, messages or fork contents are added.
Apply the existing availability, delivery and retention rules. Review this
expanded event linkage and the feedback disclosure before rollout.

`thread.created` counts listed, original threads and imports separately. Exclude
delegation, moves and side chats. A new thread need never receive a turn.
`thread.fork.failed` records an observed provisioning failure once per target
during observation. The same worktree can later become ready. The observer
only sees committed events, so it cannot count a rejected fork command.
`thread.fork.completed` includes both references once setup is observed ready.
Local forks can be ready at creation. Pending worktrees wait for readiness.
A later turn can establish parentage even if the observer missed creation.
Missing events, earlier versions, delivery loss and retention can leave gaps.
A successful run alone does not establish that the person continued the same
task or that their context was preserved. Evaluate an attached error only
against the exact installation and failed run reference described in the
[feedback contract](../../infra/scient-feedback/README.md).

#### Turn, step and context evidence

A terminal run records the last executing provider and selected model. A steer
can restart the run on another provider. `provider.turn.usage` carries the same
`runRef` when available so a private lookup can show the individual steps,
including retries and child work. Sum tokens from one grain only. The provider
step model key can fall back to the selection. `selectedEffort` comes from
known model option values. Only an explicit root observation sets
`observedEffort`. Both are closed categories. Missing means unknown.

`contextBefore` and `contextLast` are ranges of reported used tokens divided
by a positive context window at start and the last root measurement. They can
be absent or stale. A context limit can come from a known failure code or
a weaker local match on the terminal provider error. Only the category
`code` or `message` leaves the computer. No error text is added.

A standalone compaction command is manual, idle or automated. A compaction
item on a normal prompt is provider-managed. Track its last status once
per item, including provider items whose own node belongs to the root.
A command without a matching item has unobserved compaction status even
when the enclosing turn succeeds. No item does not rule out hidden compaction.

The handoff strategy describes the plan. Only a consumed native fork or a
matching delivery receipt on the current run establishes native, inline or
injected delivery. A prepared or pending handoff alone cannot show delivery.
Reported fork position is the source run ordinal in ranges when available.
A merge-back alone does not establish a provider switch. Counts and elapsed
times cover only the observed window, excluding missed history and other
installations. A subsequent completed user turn is evidence of continued
activity. It cannot establish that the reply preserved the right context.

### Provider activity

Existing provider discovery/readiness events mean observed ready, not a current
signed-in account inventory. V2 `provider.turn.sent` measures a live,
committed run admission (including queued work) or a new accepted steering
message on an existing run, deduplicated by the local message identity. It is an accepted prompt
submission, not proof of provider delivery, an answer, or a human action.
Progress updates, queued-to-steer promotions, retries, restart continuations,
restored terminal history and legacy queue hydration do not produce new submissions. Driver attribution
uses the canonical run event or configured instance's driver, never the instance
name. Only events committed after the observers start are observed.
Steering items carry optional canonical `inputAlreadyAdmitted` provenance:
held Droid re-delivery and queue promotion are not first admissions, even after
local correlation state resets. Unknown legacy provenance is not counted.
An unavailable watermark fails closed.
The event subscription waits for the first valid watermark and can initialize
after a later successful boundary; the fail-closed sentinel never becomes a
permanent upstream stream cursor.
Submission tracking does not read message bodies. The context observer checks
the local command predicate on user messages (exact `/compact` and no attachments).
It retains only the trigger category and initiator. Submission input presence
is omitted when unknown and the attachment count stays `unknown`. Existing explicit input
booleans and attachment buckets from older producers remain accepted.

`provider.turn.usage` also carries who started the turn: `createdBy`,
`creationSource`, `scheduled` and `subagent`. Most turns start without a person
(provider continuations, agent sends, delegated subagents), so filter on these to
count user turns.

`provider.readiness.observed` records the first settled live status for an enabled
provider instance as seen by the server. Cached status, pending probes and instances
the registry could not start are excluded. A new enabled lifetime can produce another
observation. Use the coarse driver, state and runtime source to group observations.
When a warning or error has a typed check failure, the producer includes its category.
A missing cause is unclassified. Events carry no provider instance identifier, so
counts are observations, and several can come from one installation.

Scient Agent uses the existing installation observations, installed-state
changes, lifecycle operations, submissions, terminal outcomes and token usage.
`provider.lifecycle.*` says who started a runtime change (`trigger`: `user` or
`background`) and the background `attempt`: Scient Agent's own provisioning, or Scient trying again a
change the user asked for (from 1). For a finished download, or as far as a failed one got, it adds
`resumedBucket`, `downloadSource` (`primary` is Scient's copy where one exists), `sourceKind`
(`scient_mirror`, `github` or `vendor`), `downloadVariant` (`compressed` or `raw`),
`downloadAttempts` (the downloader's own tries, not `attempt`), `progressBucket` (how much of the
file the last try had), `throughputBucket` (bytes received per second of request time in Mbit/s
buckets, kept bytes and waits between tries excluded), `networkKind` (how the last try's connection
failed: `dns`, `refused`, `reset`, `unreachable`, `connect_timeout`, `stalled`, `cut_off` or
`other`) and `compressedFailure` (why the compressed copy was given up for the raw one). Only
`provider.lifecycle.failed` carries `failureClass`; it reports `stalled` (30 seconds without data)
apart from `timeout`, while the operation itself still says `timeout` so older clients decode it.
When the step is known, it also carries `failedCheck`: `smoke` (the new runtime's version check),
`reserve`, `stop_sessions`, `rpc_start`, `protocol`, `version` and `get_state` (Scient Agent's RPC
check, `qualification` when the step inside it is unknown), `activation` (moving or recording
files), `rollback` (the previous runtime could not be restored) or `refresh` (the new runtime was
already active and only restarting its sessions failed).
A failed sign-in (`action: sign-in`) carries `failureReason`, set where the failure is known:
`start_failed`, `no_signin_page`, `invalid_response`, `timeout` (a deadline Scient set),
`provider_failed` (the provider reported failure), `provider_exited` (its process ended first),
`verification` (an account the provider accepted that Scient could not confirm),
`post_signin_setup` (a failure after the provider accepted the sign-in), `flow_stopped` or
`unknown`. Every sign-in end also carries `signInPage`: `primary` (Scient opened the page),
`manual_fallback` (the provider opened its own page; Scient kept a link) or `none`. A sign-in whose
provider's own account check is authoritative (Claude) finishes as soon as a fresh check, every
15 seconds while it waits, finds the account connected, even when the provider's process has not
ended; builds up to 0.6.30 reported such a sign-in as failed after 10 minutes.
Antigravity's `provider.sign_in.progress` uses the sign-in's hashed `attemptRef`.
It records the stage, outcome, duration buckets and, when available, a numeric
three-part runtime version and source. `rejectedResponses` counts responses the
server rejected before forwarding. It excludes invalid pastes caught locally. Browser opening
measures the request to open a page. Google approval is a separate step.
A failed attempt also carries the reference, stage and any recognized problem
category. No response, URL, browser profile, raw CLI text or local path is sent.

A failed Antigravity sign-in also sends `provider.sign_in.diagnostic`: `failedStep`
(`stop_sessions`, `code_login`, `runtime_start`, `initialize`, `start`, `verify`), the same
`failureReason`, `failureType` (`setup_error`, `spawn`, `process_exited`, `input_stream_ended`,
`protocol_parse`, `transport`, `request`), `beforeSignInPage`, and when known the process
`exitCode`, an allowlisted `systemErrorCode` (`ENOENT`, `EACCES` …), `setupOperation`, the ACP
`acpMethod` and JSON-RPC `acpCode`, and `runtimeSource` (`path`, `managed`, `override`) with
`runtimeVersionKnown`. The fixed problem category `unsupported` means the CLI
rejected the code sign-in flag. Before this, every Antigravity failure before its sign-in page was
`provider_failed`; one that exited or never started is now `provider_exited` or `start_failed`.
No URL, host, path or error text is sent. Builds up to 0.6.29 sent `compressed` instead of
`downloadVariant`, and `failureClass: unknown` on the other lifecycle events.
`provider.runtime.first_pick` is sent once per installation when the user first
picks Scient Agent in the composer: `state` is `ready`, `in_progress` (with
`percentBucket`), `failed` or `not_started`. Its `ready` share is the headline
for background installs.
Latest observed installed profiles, successful install operations, and profiles
that submitted prompts are separate measures, not unique people or all-time
installation totals. The gateway's `analytics:insights` report exposes these
per-provider measures and daily submission counts for non-development builds.
Old `other` labels and missing submission events cannot be recovered from
collected data. Deploy the revision-8 gateway before releasing this producer;
accurate coverage requires updating clients with sharing enabled.
Existing voice/import/compute/export outcomes
remain their authoritative measurements. This pass does not add generic error
capture, arbitrary preference values, precise attention tracking, or reconstruct
unreported history. Offline/retry durability starts at local outbox acceptance;
renderer disconnects, queue caps, expiry and abrupt termination can still lose
observations. Never promise lossless telemetry at the expense of product work.

The gateway report `analytics:insights` and Scient Insights use
revision-3 Product participants, complete reporting days, distinct installation
profiles and event-ID deduplication. Repeated use means at least two distinct
days, not runtime sessions. The observed population is not feature eligibility
or all users. D1 is UTC.
Deploy the generated validator before releasing these producers. No deployment,
activation, dashboard installation or platform-wide performance proof follows
from the source implementation alone.

| Source owner                           | Observed meaning                                                                                                       | Important limit                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `AnalyticsService` and startup         | Server session, startup outcome, heartbeat                                                                             | A missing graceful shutdown does not prove a crash                                                         |
| `ws.ts` and `FeatureUsage`             | Client turn requests, thread starts and feature use, by connecting surface                                             | A retried command records nothing again; guests have no surface                                            |
| `McpHttpServer`                        | Agent tool calls: tool, caller, targets, outcome and duration                                                          | A handoff to several threads records one event per target, so events are not calls                         |
| `DelegatedTaskAnalytics`               | Delegated tasks reaching a final status                                                                                | Counted once per process                                                                                   |
| `DesktopWindow` through host telemetry | Renderer termination reported by Electron                                                                              | Best-effort live signal only; no replay, raw crash details, or detection of a crashed desktop main process |
| `AnalyticsEventObservers`              | Canonical provider turns, fork completions, revert completions and reported failures                                   | Stop request and terminal stop are distinct; fork-failure names remain reserved                            |
| `ProviderLifecycleAnalytics`           | Observed provider discovery, readiness/source changes, runtime install/update/repair/remove, sign-in, inherited update | Initial historical terminal states are not replayed; no raw provider error parsing                         |
| `ProviderConnectionManager`            | Assisted sign-out completed/failed                                                                                     | Result includes account-state reconciliation; no account detail is collected                               |
| `ComputeSessionService`                | Durable execution outcomes and a separate retained-rich-output summary                                                 | RPC acceptance is not success; empty output is skipped; no code, outputs or local keys leave the process   |
| `AnalysisService`                      | Durable Run File admission, execution results, and separately requested artifact capture                               | Empty capture is skipped; partial capture is failed; pre-admission rejections remain outside coverage      |
| `LatexBuildService`                    | Actual build attempts and terminal results                                                                             | No paths, document text, compiler logs, or continuous progress events                                      |
| Documents MCP handler                  | Agent PDF build outcome                                                                                                | Technical publication is not scientific acceptance; partial publication remains a failure outcome          |
| Browser PDF export hook                | Coalesced render, publication and presentation/association completion                                                  | Not proof of visual fidelity; source races and errors preserve the existing failure behavior               |
| PDF Save Copy actions                  | Host save receipt through the reader and export menu                                                                   | Browser download start is unconfirmed, not a completed durable save                                        |
| Sources coordinator and MCP            | Actual per-item local PDF/Zotero and agent import attempts; saved, skipped or failed                                   | Counts source-store results, not whole batches, preflight, later bookkeeping/cleanup or human approval     |
| Scient UI adapter                      | Existing project, voice, selected surface and setting events                                                           | No arbitrary clicks or replay before consent                                                               |

`OperationAnalytics` observes these owners; it does not own work, add retries,
change failures, or write scientific state. Optional-service hosts still work
without analytics. Correlation maps are bounded and cleared while analytics is unavailable.
Compute correlation includes current project/session/execution identity and
session generation only in memory. When workspace-binding authority lands,
include that binding in this local key; caller-chosen execution IDs are not globally
unique. None of these local keys may become event properties.

Run File and interactive compute emit `compute-run` through the same observer
but keep their existing, separate execution owners. Starts represent newly
persisted submissions; durations include queue time. Queue-position, launching,
running and other progress updates do not create starts, including after a
consent change. Terminal history/recovery without an observed start is ignored.
Run File outcomes read only receipt status/timestamps and local project/run
correlation, never source paths, code, output, runtime diagnostics or errors.
The run may succeed while artifact capture fails; neither outcome substitutes
for the other.

Run File also emits `compute-artifact` at **one requested capture workflow per
admitted run**, only when its adapter supports collection. Its start is the
persisted admission, so duration includes queueing and execution rather than
just copying figures. The saved artifact receipt determines the outcome:
successful capture with at least one artifact completes; successful empty
capture is skipped; failed or partial capture remains failed even if some
artifacts were saved. This is technical capture, not scientific acceptance or
a count of individual figures. Keep execution and capture grouped by operation
kind; summing them does not count independent user jobs. WMAI deduplicates the
participating installation, not these two events. No artifact labels, paths, hashes, contents or
failure messages enter events.

A cancellation closes unresolved capture as cancelled; a saved capture failure
remains failed even if cancellation was also requested. Failure before capture
closes it as failed. A capture that already completed is not
undone when the process fails or later run bookkeeping fails. Receipt updates
and history reads cannot double-count it, and a consent reset cannot start
tracking an old run's capture. Interactive-compute rich output has a different
publication owner and is not inferred from Run File capture events.

Interactive compute uses `ComputeOutputAnalytics` to summarize retained rich
output at **one capture workflow per newly admitted execution**. Images,
non-plain-text MIME bundles and display updates use the existing persistence
result; generated project figures use that same path after collection. The
observer stores bounded retained/rejected counts and structured coverage facts,
and emits one terminal summary when the execution ends. A known rejection or
persistence failure makes capture failed, including partial retention.
Project-scan warnings describe incomplete coverage independently: reaching a
depth, entry or time limit does not establish that an artifact was lost.
Retained output without a known rejection completes even when the
code later fails or is interrupted. No rich output or capture failure means
skipped, regardless of the execution outcome; execution failure and cancellation
remain separately recorded as `compute-run` outcomes. Plain text and
clear-output controls alone are not artifacts.

Capture schema version 2 distinguishes `retained`, `partial`, `none`, `failed`,
and `unobserved`, alongside `complete`, `partial`, or `unavailable` project-scan
coverage and a closed reason category. Empty output with incomplete coverage is
`unobserved`, not evidence that no figures existed. Counts are bounded and bucketed;
interactive counts include retained display updates, not unique files or figures.
Starts identify the schema and capture source; outcome, coverage, reason and counts
are terminal observations. Capture reasons stay separate from operation failure classes.
Run File uses its saved receipt and identifies its separate publication owner;
when that receipt does not enumerate rejected candidates, their count is unknown.
Historical events without the version marker retain their older, coarser meaning.
Do not combine them into a version-2 capture failure rate.

The summary does not read transcripts, files, chart contents or warning text,
and adds no network or persistence request. At most 1,000 active executions
are correlated; overflow starts are ignored without evicting tracked work.
Consent changes clear correlation, and stale-generation, pre-consent,
restored, unattributed or post-terminal output does not create or reopen a
capture. Existing output storage and execution ownership are unchanged.
Durations include queueing/execution, not just persistence. Completion proves
technical retention, not that a chart rendered or a researcher accepted it;
a failed capture is not proof that no partial write occurred.

Voice schema version 2 measures one committed dictation job, beginning when the
user stops recording (including the final audio flush), with exactly one local
completed, failed or cancelled outcome. Empty clips close as audio failures;
cancelling correction closes as cancelled and bypassing correction delivers the
original transcript once. Microphone/recorder failures and recording cancellation
use separate `voice.recording.*` events, outside the transcription denominator.
Total job, transcription and correction timings are separate buckets. Correction
can be disabled, corrected, fallback, bypassed or cancelled; fallback remains a
successful usable local transcript. Completion measures the delivery callback,
not proof that the user submitted or accepted the transcript.

The UI binds the job to its original connection and collection context. A
previously verified context does not expire mid-job; the server validates it on
every voice event and strips it before queueing. Unknown/Off work is never replayed,
and a server restart invalidates old outcomes. A
server must advertise lifecycle version 2 before the UI sends these job events.
Essential permits failure metadata only; recording and successful-use events
remain Product. Audio, transcripts, correction requests, document contents and
raw error text are never analytics properties. These additive bounded properties
use the existing revision-10 gateway wire contract; no new ingestion endpoint or
gateway deployment is required.

Browser PDF export emits `pdf-export` once for the initiating coalesced render/
publication operation. Completion waits until its existing source checks,
publication and presentation/source-association calls succeed. A duplicate
request sharing the work emits no second attempt, and a later retry can emit a
new one. Failed rendering, publication or source/presentation checks remain
failures; they do not prove that no PDF was saved. Existing warnings remain
warnings, and completion is not proof that every element rendered faithfully.
The export menu labels explicit actions as `user`; other automatic update paths
retain `other` rather than guessing who initiated them.

`document-export` currently observes PDF Save Copy, including URL authorization
in the export-menu path and the reader's existing save host. Only a `saved`
receipt completes; `cancelled` and typed/raised failures stay distinct. A web
`download-started` result closes local observation without inventing a terminal
success or failure: the browser cannot confirm durable saving. Do not turn
started-minus-completed into a failure or abandonment count. PDF generation
and saving a copy are separate operations, not two independent user jobs;
neither includes document names, paths, URLs or error text in analytics.

Source imports use a small optional Promise observer at the existing
coordinator's actual item-processing seam and the agent source-add seam.
`SourceImportAnalytics` bridges to the same `AnalyticsService`; there is no
global listener, second operation store, import retry, or additional filesystem/
network request. Unavailable analytics bypasses outcome inspection.

`source-import` has **item-attempt** grain. A successful source-store return
emits `scient.operation.completed`; duplicates/possible matches emit
`scient.operation.skipped`; material/import errors emit `failed` with an
unknown failure class. Later batch bookkeeping or staging cleanup can fail
without undoing a saved source, so it must not erase that completion. The
existing batch state, UI errors and retries remain unchanged. A retry which
finds that saved source is a skip, not a second useful completion.

Beginning a batch, polling a completed batch, and cancelling unprocessed items
emit no item attempts. A partial batch can contain successful and failed
attempts; a real retry creates a new attempt, without linking private source
or operation IDs. Durations exclude time waiting in the batch. Agent additions
remain pending human review. Preflight/PDF preparation, batch abandonment,
bookkeeping/cleanup errors and review acceptance are not covered by these
events. A returned store failure is not proof that no partial filesystem write
occurred. Skips are visible in outcome/latency reports but never qualify as
meaningful completed scientific work.

Revert failures observe only the canonical `checkpoint.revert.failed` activity
kind. Its private summary and payload are never read; the failure class remains
`unknown`. Completed/failed revert event IDs are deduplicated in bounded local
memory. This covers reported outcomes, not an unreported server crash.

Registered operation kinds without producers are not usage evidence. Non-PDF
document/figure exports,
migration, desktop main-process crash, and cloud/mobile coverage still require their own
authoritative seams and proof. `client.connected`/`client.turn.requested` remain
unregistered as described below. Failure categories not known from a safe typed
source remain `unknown`.

For dashboards, successes and failures need the same consent population.
Essential-only failures must not inflate a Product success-rate denominator.
Completed/stopped/failed turns must not be double-counted. Device profiles and
consenting installation pseudonyms are not unique people. Durations are buckets,
not exact percentile measurements.

## Deletion and activation gates

The desktop no longer sends deletion requests, and its analytics worker no longer
carries one. The rest of this section describes the gateway, which keeps its
deletion handling. The globally disabled runtime remains inert.

The gateway owns atomic D1 erasure, durable anti-resurrection tombstones,
delivery leases, and downstream erasure state. Its separate
`DESKTOP_INGESTION_ENABLED` and `DESKTOP_POSTHOG_EXPORT_ENABLED` gates remain
false during preparation. Neither is enabled by building this desktop code.

The approved storage split keeps Diagnostic-class events only in Scient's
central Cloudflare D1 ledger, with 30-day pruning. Operators access aggregate
diagnostic reports through the website repository's `bun run analytics:report`;
these records are not stranded on users' devices. Until 2026-11-17
Essential/Product-class events were also exported to EU PostHog; the gateway no
longer exports anything. It still forwards installation deletions to PostHog for
the copies sent before then, until that project is deleted.

PostHog erasure is asynchronous. Deletion stays pending until the provider
verifies its person/event erasure operation, not merely submission. The gateway
rejects tombstoned identities;
the app rotates identifiers and never intentionally reuses a deleted identity.
Provider verification is not a synchronous transactional guarantee over every
ambiguous capture. Desktop account linking remains disabled. See the gateway
README for qualification, pending/blocked status and deployment procedures.

Useful local checks include package contract/outbox/worker tests, service/UI
tests, provider lifecycle and operation observer tests, the real gateway
SQLite migration/retention/deletion suite, whole-repository checks, and the
packaged analytics worker. These do not prove deployed configuration, live
PostHog queries, Windows/Linux behavior, or human privacy-UI acceptance.

The bundled analytics worker is a sibling of every emitted server module,
including lazy CLI chunks. Its location must not depend on an entry or chunk
filename. `scripts/lib/analytics-worker-packaging.test.ts` builds and relocates
that boundary, then exercises delivery, restart identity, and saved Off consent.

The website candidate also contains an opt-in cross-repository test. After
building the exact desktop candidate, run it from the website root:

```sh
SCIENT_ANALYTICS_DESKTOP_ROOT=/absolute/desktop bun run test workers/events/src/desktopPipeline.test.ts
```

It exercises the built worker through a loopback gateway, actual SQLite ledger,
mocked PostHog export, consent reduction, deletion and rejected late replay.
It is intentionally skipped in ordinary website-only CI and makes no external
request. Supplying a sibling path alone is not proof it was built from the
intended revision; record the candidate and build command with the result.

Also run that proof with the desktop's actual Electron runtime, because an
ordinary Node run does not verify Electron's native SQLite support. From the
website root, after building the desktop candidate:

```sh
SCIENT_ANALYTICS_DESKTOP_ROOT=/absolute/desktop \
ELECTRON_RUN_AS_NODE=1 \
/absolute/desktop/apps/desktop/node_modules/.bin/electron \
  node_modules/vitest/vitest.mjs run workers/events/src/desktopPipeline.test.ts --maxWorkers=1
```

`ELECTRON_RUN_AS_NODE=1` is essential: this runs the backend execution path
without creating a desktop window. Record Electron/Node versions and repeat
on each supported platform; one macOS result is not Windows/Linux proof.

## Client presentation metadata

The inherited host now sends bounded client presentation metadata during the authenticated
connection: surface, app version, broad operating-system and device class, web deployment type, and
connection method. The server validates those values and can persist the supported session fields so
connection management can describe current clients. Invalid or unknown values are ignored and never
reject a connection.

Upstream's `client.connected`, `client.turn.requested` and `feature.used` events, and any event
upstream adds later, are sent as recorded.

## Scient's own features

[`ScientFeatureUsage.ts`](../../apps/server/src/telemetry/ScientFeatureUsage.ts) records Scient's
features the way T3's `FeatureUsage` records T3's:

- **People:** Scient WebSocket requests (Compute, data tables, Run File, Accounts and papers,
  extensions, skills, custom models, PDF export, podcasts, transcription words) join T3's
  `feature.used` table, credited to the
  connecting surface. Scient's HTTP actions (Overleaf, Sources, LaTeX SyncTeX and toolchain,
  images, thread queue, conversation import/export, Word export) record `feature.used` with
  `outcome` (`ok` or `error`) and `durationMs` through one router middleware keyed on the path.
- **Agents:** Scient's working tools (`SCIENT_ACTION_TOOLS`: compute, notebooks, LaTeX, PDF,
  export, Overleaf, papers, sources, accounts, podcasts, transcription, projects, skills) record
  `mcp.tool.invoked` on
  success too. Read, list and status tools stay failure-only, as in T3, except
  explicit WhatsApp reads, which count successful calls to measure adoption. Background
  WhatsApp sync and successful status polls are excluded.
- **Every tool's success rate:** agents call read and status tools in loops, so instead of an
  event per call, [`ToolTurnAnalytics.ts`](../../apps/server/src/telemetry/ToolTurnAnalytics.ts)
  counts every call of Scient's MCP server except the browser's (`preview_*`, which has
  `browser.turn.summary`) per calling thread in memory, and the turn's terminal observation sends
  one `mcp.turn.summary`: `calls`, `failures`, `cancelled` (a call with no result because it was
  stopped), `recoveredFailures` (a failure a later call of the same tool got past),
  `endedOnFailure`, `toolCount`, `msBuckets` (all calls under 250 ms, 1 s, 3 s, 10 s, 30 s, 60 s
  and slower) and, for the 32 most called tools, `tools` with `toolCalls`, `toolFailures`,
  `toolCancelled`, `toolMs` (total) and `toolMaxMs` item by item; the rest are summed in
  `otherToolCalls`, `otherToolFailures` and `otherToolCancelled`. A tool's success rate is
  (`toolCalls` − `toolFailures` − `toolCancelled`) / `toolCalls`; its failures' codes stay on
  the failed calls' `mcp.tool.invoked`. A call that asks for input and is retried counts once,
  calls from outside clients (no calling thread) are not counted, and a turn that ends after a
  server restart loses the calls before it. Turn summaries and `mcp.tool.invoked` use the same
  tool names. Thread launch, send, send with attachments, transfer, queue and pending request
  keep their upstream `t3_*` identifiers even though agents call them as `scient_*`.
  Earlier builds omitted successful launches and attachment sends from handoffs and used
  `scient_*` names for their failures and turn counts. Account for this change when comparing
  activity across versions.
  Each thread keeps running totals, never a list of calls, so a long turn costs no more memory than a
  short one, and only a host that collects analytics keeps them. An MCP call names its thread
  but not its run, so each call reads its thread's run generation when it starts: the generation
  moves when a working run ends or another replaces it, not when a run starts after an idle spell.
  A call counts, browser calls too, only if its generation still holds when it returns, for the run
  then working; only that run's end takes it. A call that starts before the observer sees its run
  begin counts in that run; cancelling a message queued behind a working run leaves that run's
  calls in place; and a call that returns after its run ended, even once the next run has started,
  counts in neither.
- **What a person answered:** tools that show a person a card or a sign-in succeed whatever they
  did, so `outcome: ok` alone cannot tell a saved key from a declined card.
  [`ToolAnswers.ts`](../../apps/server/src/telemetry/ToolAnswers.ts) adds `answer` from the
  result's closed status: `scient_account_add` and `request_secret` (`saved`, `declined`,
  `cancelled`, `timed_out`, and for Accounts `exists`, `signed-in`, `turned_off`, `linked`,
  `choose`, `unavailable`) and `scient_account_sign_in` (`signed-in`, `needs-user`,
  `password-rejected`, `code-rejected`, `limited`, `failed`). `cardShown` says whether the person
  saw a card (an agent passing a value it already had, or an account Accounts already holds, shows
  none) and `accountKind` (`api_key`, `website`, `university`) which kind of account was asked
  for. `request_secret` successes are now recorded for this. Other prompts a person answers
  already carry their answer: Needs-you entries (`credential.needs_you` `outcome`), connector
  sign-ins (`extension.sign_in.finished`), agent sign-ins (`provider.lifecycle.*` with
  `action: sign-in`), approvals and questions (`provider.request.responded` `decision`) and
  sign-in windows (`accounts.browser_window`).
- **Compute language:** `compute-run` operations from interactive Compute carry `language`.

- **Messages people send:** `client.turn.requested` carries the message's length (`messageChars`,
  `messageWords`) and Scient Agent's /stats frustration signals (`yelling`, `profanity`,
  `anguish`, `negation`, `repetition`, `blame`), for every provider. They come from
  [`UserMessageSignals.ts`](../../apps/server/src/telemetry/UserMessageSignals.ts), copied from
  Scient Agent's `user-metrics.ts`; only the counts leave it, never the text. /stats's optional
  model judge is not run.

Each entry names an action someone chose, never a read, refresh or subscription. Builds, source
imports and code runs keep their existing operation events, so they are not counted twice. To
measure a new Scient feature, add its method, route or tool to that file; its test fails if a
route or tool name no longer exists.

### Extensions

[`ExtensionAnalytics.ts`](../../apps/server/src/telemetry/ExtensionAnalytics.ts) says which
extensions and skills people have, sign in to and use, by their names, because the names show
which connectors and skills people need. That includes ones a person built or added themselves:
a connector's catalog or registry name, or else its hosted service's host or its server's name
(`connector`), its server and display names (`connectorServer`, `extensionName`), an agent's own
MCP server (`mcpServer`), a plugin and its marketplace (`plugin`, `marketplace`, from private and
local marketplaces too), the tools agents call on any connector (`tool`), and each skill's name and
description (`skillName`, `skillDescription`). Never an address, path, key or account.

A plugin is named by its own id: the `name@marketplace` in the id the agent gives (Claude prefixes
it, as `claude:user:x@shop:0`), else the id itself with no marketplace. A marketplace's display
name (Codex reports one) never replaces the id's, and a scoped npm id (`npm:@lab/x`) is never split
at its scope.

Every name and description is free text someone wrote, so one sanitizer in the contract
(`guardedText` in `contract.ts`) cleans each one; producers do not clean or cut them, except at its
4096-character input limit (`ANALYTICS_TEXT_INPUT_LIMIT`), where the sanitizer drops the token such
a cut may have left unfinished. It strips control characters and, before any cut, replaces an
email, a link (`scheme://`, `www.`, a host with a path), a file path (also inside backticks, quotes
or brackets, and a Windows path with spaces) or a run of seven or more digits (a phone number or an
ID) with `[email]`, `[url]`, `[path]` or `[number]`. It then cuts a name to 80 characters and a
description to 256 (the wire's longest string) without ever cutting a marker, and drops a value
with nothing left but markers. A registry-shaped name gets no pass around it. An email-shaped
plugin id is never split into a plugin and a marketplace. These events are `product` level, so
turning product analytics off stops them, names included.

Every extension event is otherwise closed: the contract keeps only the fields below, each a closed
value, count or guarded name, and drops anything else. A plugin's `version` is never sent.
`pluginSource` is `local`, `remote` or `unknown`, and `scope` is from a closed list. The agent
instance (`providerInstance`, and `callerProviderInstance` on tool calls) is sent as before.

- `extension.observed`: each Scient connector when Scient starts and then once a day
  (`owner: "scient"`), and each agent's own plugin and MCP server from its provider snapshot
  (`owner` = the agent), when Scient starts, at each provider change and once a day from the
  snapshot already held, each state once a day, so a server that becomes signed in reports again.
  Each agent's skills come the same way (`extensionKind: "skill"`, with `skillName`,
  `skillDescription`, `scope` and `enabled`), once a day however many projects list one. Each
  agent's plugins, MCP servers and skills, and Scient's connectors, have their own daily room of
  500, so many skills never crowd out plugins or servers. A look sends at most 200 rows; the rest,
  and any row the analytics queue turns away, wait for the next look, a minute later.
- `extension.inventory_truncated`: an inventory cut short, once a day per owner and kind, with
  `owner`, `extensionKind` and how many distinct extensions it left out (`omitted`). It is
  `critical`, so a queue the inventory filled still takes it.
- `extension.changed`: every saved connector change, from any path: `added`, `removed`,
  `connected` (signed in), `credential_replaced`, `needs_sign_in`, `needs_key`, `enabled`,
  `disabled`.
- `extension.sign_in.started` and `extension.sign_in.finished`: each connector sign-in, with
  `outcome` and, when it fails, why (`failureClass`, or `reason`: `denied`, `expired_link`,
  `exchange_failed`, `service_<OAuth error code>`, `service_error`, …).
- `extension.broke` and `extension.restored`: see Breaks and recoveries.
- `extension.tool.called`: every tool call an agent makes through Scient's connector proxy, with
  `tool`, `callerProviderInstance` and what the agent got: `ok`,
  `denied` (off, not signed in) or `error` with `failureClass` (`busy`, `session_gone`, `lost`,
  `rejected`, `not_mcp`, `http` with `httpStatus`, `unanswered`: MCP headers whose answer never
  came, a 202 or 204 with no answer, or the error Scient writes for a local program that stopped or
  restarted before answering). A call is `ok` only once the service's or program's own answer
  arrives; an MCP result that reports a tool error still counts as `ok`. An unanswered call neither
  opens nor ends an outage.
- Extensions page actions carry the connector they add, and `providers.plugin.action` the
  instance, plugin and MCP server it acts on; removing or switching a Scient plugin names it. These
  `feature.used` actions (`extensions.*`, `providers.plugin.*`, `providers.store.*`,
  `providers.skills.*`) are closed like the extension events: feature, surface, variant, outcome,
  duration, the names and the instance, cleaned.
- `mcp.tool.invoked` for `scient_skill_load` and `scient_skill_save` names the skill
  (`skillName`) and its description (`skillDescription`: a load's from its result, a save's from its
  `SKILL.md`), cleaned the same way.

Calls to an agent's own MCP servers do not pass through Scient, so their use is not counted.

### Built-in browser

Browser events report a site as its host only
([`scientBrowserSite.ts`](../../packages/shared/src/scientBrowserSite.ts): private, loopback,
link-local, carrier-grade NAT (100.64.0.0/10) and single-label hosts, and names with no public
suffix (`server.corp`, `john.smith`, checked with `tldts`), are `local`, any other IP address `ip`,
file pages `file`, other schemes `internal`), never the path,
query, title, page text, form values or user names. Each browser event has a closed normalizer in
`contract.ts` that drops any other field and any site that is not a host name; its enum fields,
`errorCodes` and `actActions` keep listed values only, never another code-shaped string. Tab-level
events share the tab's `owner` (agent when an agent opened the tab), `takenOver` (a person then
took control of that agent tab; only server-browser tabs report takeovers), `popup` (another
tab's page opened it), `runtime`, `headless` and `profile` (main, incognito or another profile,
never its name).

From the server ([`BrowserPageAnalytics.ts`](../../apps/server/src/telemetry/BrowserPageAnalytics.ts)),
for tabs people and agents drive:

- `browser.page.loaded`: one per finished main-frame load, from the preview manager's events.
  `outcome` is loaded, failed or download; `loadMs` runs from the first Loading report; failures
  carry Chromium's `errorCode` and, when it is a Chromium name, `errorName`, once per navigation
  however often the desktop repeats it. A Success with no Loading before it (title updates,
  same-page changes) is not a load. `takenOver` appears on loads after the takeover.
  A server page that Playwright reports crashed carries `rendererCrashed: true`. A generic
  -2 load failure alone cannot establish a crash. No description is sent.
- `browser.tab.closed`: the tab's lifetime, loads, failures and distinct sites (counted up to
  200), and `openedFor` when a Scient feature opened it (`papers` for paper fetching). The feature
  names its tab once it has opened, so `openedFor` is on the tab's close, not on its first load.
- `browser.page.blocked`: a page that stopped a feature, as the feature's own page check names
  it (`sign_in`, `bot_check`, `paywall`, `terms`, `institution`, `refused`), only when that check
  ended the fetch, with the page it stopped on. Paper fetching is the only reporter today.
- `browser.download.started` records a server-browser download before waiting for the file.
  A fresh random `downloadRef` pairs this observation with its finish on one installation.
  It is independent of the file id and carries no address or name. An unmatched start can
  reflect a transfer still in progress, an observation outside the window or lost telemetry.
  Older clients send only the finish.
- `browser.download.finished`: how a server-browser download ended (`saved`, `failed`,
  `too_large`, `discarded` when its tab was closing after a copy) with a `downloadSize` bucket.
  A transfer interrupted before the copy can report `failed` even when its tab closed.
  The gateway expires failed transfers after 60 days. Match the starts and finishes within
  that window to avoid counting expired failures as missing finishes. Its `site` is
  the file's host, or the page's when the file has no web address (a paper fetched inside the
  page). These events cover copies to the server's temporary storage, including copies from
  a desktop tab relayed to the server. They do not confirm that someone saved a file through
  the desktop's own download dialog.

Takeovers, features and downloads reach the analytics through `BrowserTabNotes`, which browser
code writes without waiting.

`browser.turn.summary` ([`ScientMcpAnalytics.ts`](../../apps/server/src/telemetry/ScientMcpAnalytics.ts))
is one per agent turn that called `preview_*` tools, from the per-thread call ledger: calls,
failures, failures followed by any success of that tool (`recoveredFailures`), the longest
failure streak, whether the turn ended on a failure, total/p50/p95/max call time and, per tool
group, `<group>Calls`/`<group>Failures`/`<group>Ms` and `<group>MsBuckets`: call counts under
250 ms, 1 s, 3 s, 10 s, 30 s, 60 s and slower. `sites` (most frequent first, at most 16) has
`siteCalls` and `siteFailures` item by item, and `actActions` (the `preview_act` actions, at most 16) has `actActionCalls` and `actActionFailures`, so successes per site and per action are calls
minus failures. It also lists failed sites, error codes, the failures' own classes
(`failureClasses`: `page_not_ready`, `host_overrun`, `control_agent_mismatch` and the other
`control_<reason>` values, `stale_ref`, `script_exception`, `navigation_network`,
`accounts_denied` …, from a closed list), page load errors and how often a page needed another
account. Error codes alone said `timeout` for both a page that was not ready and a host that
overran, and `control_interrupted` for every way control was lost. With every tool group and the longest host names it stays within the
wire limits of 64 fields and 16 KiB.

A successful call to the same tool can target another page. `snapshotRetries` has two
counts. The first counts immediate repeats of a failed snapshot with just the same explicit
tab id, when the repeat started after the previous call ended. The second counts those
repeats that returned a page tree and URL without a load error. Both counts stay in one
turn. Only the counts leave the process. The page can change between reads. Neither
measure establishes that a task or a write completed.

From the desktop renderer, `browser.site.viewed`
([`browserVisibleTime.ts`](../../apps/web/src/scient/analytics/browserVisibleTime.ts)) gives one
tab's on-screen time on one site as a `visibleTime` bucket (under 10 s up to over 1 h): the time
it was the shown tab of a window that was not hidden, at most 16 sites per tab. Each event is one
on-screen stretch, sent when the tab stops being shown, the window is hidden or the view goes
away, so a quit or reload loses at most the stretch in progress. A stretch is recorded under the
consent in force when it began (`recordScientAnalyticsInContext`), so one longer than the client's
status cache still arrives, and time from before consent is never sent. `AnalyticsUiAdapter`
rejects a stretch whose context is missing or from before a server restart, as it does for voice
and operation outcomes. Only the desktop app's hosted tabs report it.

Successful tool calls are still not recorded one by one; `mcp.turn.summary` counts other tools' calls. A failed `preview_*` call's
`mcp.tool.invoked` also carries its `site`, its `preview_act` `action`, a snapshot timeout's
first `pendingStage`, and failure classes for lost control (`control_<reason>`) and refused
elements (`stale_ref`, `bad_locator`, `bad_selector`). An action can report `target_ambiguous`,
`target_hidden`, `target_missing`, `target_covered`, `target_changed` or `focus_lost`. These
describe what the browser observed at the time. They carry no selector or page text and do
not establish who caused the problem or whether any input reached the page. A typed browser error can identify the
underlying `browserOperation`, `browserRoute` (server, client or Chrome), `browserStage` and
`browserTimeoutMs`. This timeout is the effective operation budget from the error, possibly
shorter than the full call including queueing, transport and other stages. A host that did
not answer in time (`host_overrun`) and one reporting its own timeout (`page_not_ready`)
both leave the cause unknown. Older versions assigned these to Scient and external
respectively. The server can identify a call that expired before starting in the tab's
queue (`queue`) or while waiting for control to return (`handback`). These stages
leave ownership unknown. Human control and account denials have their own classes. Tab closure
(`scient_preview_close`) stays in the ordinary tool summary even when its failure is
included in browser diagnostics. A missing `preview_network` entry appears as `request_lookup`.
The id may never have existed or the bounded tab history may have evicted it.
Network calls keep the broker's error code in analytics even when the tool tells the
agent the network data was unavailable. A profile check can exhaust the budget before
the browser receives a request. Its stage is `access`. The largest recorded timeout
is the server's 660,000 ms budget for opening or recovering a browser. When a call ends
after its run, its failure event keeps the evidence from that call. It cannot read the
next run's site history or add to its totals.

### Accounts saves and fills

The server's `feature.used` for `accounts.save` says what was saved: `variant` `create`, `update`
or `repair` (a phone replacing a rejected key) and `accountKind` (`website`, `university`,
`api_key`, `database`). `accounts.fill` names the filled row's `accountKind` and `signInState`
(`working`, `broken`, `signed_out`, `unknown`), read from Accounts as the fill starts, so fills of
broken sign-ins can be counted. Saves an agent asks for are `mcp.tool.invoked` with `answer` and
`accountKind`. Builds before this sent neither field.

### Sign-in and browser-import observations

The desktop renderer records what Accounts and the browser observe about sign-ins, as
`feature.used` through [`accountBrowserAnalytics.ts`](../../apps/web/src/scient/analytics/accountBrowserAnalytics.ts),
whose closed field types are the full list. Every event carries `browserPlatform`, the desktop
app's own platform (`getClientPlatform`), not the server's, which can be another computer, and
`site` where it knows one (`accountSite`; Google's own events name Google's sign-in host).

- `accounts.google_signin.blocked`: Scient's browser stopped a Google sign-in page (`variant`:
  credentials, transit or rejected; `context`: tab, popup or frame), recorded once by the window hosting
  the tab. It is not the person's screen: what Google would have shown is unknown.
  The notice over it records the person's answer as `credential.repair` with `surface: "browser"`,
  `credentialKind: "website"` and the site it restarts at (Google's own for Google's sign-in):
  `opened` (Open in my browser), `reconnect` (the sign-in window, whose outcome is
  `accounts.browser_window`) or `dismissed`.
- `accounts.huji_setup` records the choice of guided setup or import (`started`), opening HUJI,
  a handoff, a local image problem or an early close. `closedAt` groups the last observed step.
  A `no_result` may mean a window could not open or an older desktop reported a close.
  Closing a window alone does not prove a failure. Count starts as attempts, not unique people.
- `accounts.huji_trial` is the server result of one setup test, including preparation and saving.
  Group by route (`variant`), `stage` and `outcome`. Only `saved` counts as success.
  `open_timeout` occurs before dispatch. `dispatch` means the click was attempted and gives
  no proof of delivery. `timeout` follows a dispatch attempt. Compare the
  selected interval by source (`timing`), the last page category, whether a refusal was already
  visible and whether the document changed. The existing university sign-in counter covers
  the same RPC. HUJI events accept only fixed fields and categories. None sends
  an account or attempt identifier, site, credentials, page content or error text.
  A trial can report browser route and readiness, furthest phase, first or replacement setup,
  retry of the same unexpired guided capture, and duration including preparation. Retry tracking
  is local and ends with the process.
- `accounts.huji_profile` reports outcome (ok, error or cancelled) and duration
  of a requested follow-up sign-in. An already connected profile skips this step. These event
  totals cannot be joined into a per-person funnel or prove that a publisher granted access.
- Background `credential.renewal` attempts on university rows set up for HUJI codes carry
  `hujiAutomatic: true`. This excludes policy stops before an attempt and routine checks.
  A successful renewal can reuse an existing session without entering a new code.
- `accounts.browser_window`: one run of the sign-in window in the person's own Chromium browser,
  with its outcome, the browser kind, its purpose and, when Google cookies came back, Google's
  answer right after the copy. `copied` means cookies were written, not that a sign-in will last.
- `accounts.browser_import`: one import or refresh from a browser on this computer, with coarse
  counts of what it imported (`importedUnit`: cookies, or sign-ins for an import into Main) and of
  protected (app-bound) cookies that couldn't be. `partial` includes an import into Main that left
  one of Main's own sign-ins in place.
- `accounts.google_copy.checked` and `.ended`: Google's first definite answer about a copied Google
  sign-in, and the first time Google stopped accepting one it had accepted (no account it accepts,
  an empty list included), with coarse age buckets of the copy and of the last time it was seen
  working. A copy Google never accepted is `checked` invalid and never `ended`; no answer from
  Google counts as neither. This is an interval observed while Scient ran, not an exact
  lifetime, and it says nothing about why a session ended.

Each of these carries the collection context in force when its work began
(`beginAccountBrowserObservation`), and `AnalyticsUiAdapter` drops it when consent changed or the
server restarted since, as it does for voice and operation outcomes. A sign-in window opened while
collection was off therefore records nothing, even if it closes after collection was turned on. A
copy's lifetime is followed only when the copy was made under the consent still in force; the
local record of copies (versioned, per environment and profile, in the window that owns Accounts)
keeps that context, forgets a copy once it differs, and holds times and source kinds only, never
addresses or cookies.

### Credential lifecycles

`credential.*` events give every holder of a sign-in or secret one shape (agent sign-ins,
connectors, website and university sign-ins, API keys, Source Control, dictation), recorded on the
server through [`CredentialAnalytics.ts`](../../apps/server/src/telemetry/CredentialAnalytics.ts),
except `credential.repair`, which the renderer records and `AnalyticsUiAdapter` fences like the
events above. The contract closes every field: `credentialOwner` comes from a list per kind (agent
driver, generator or speech engine kind, forge) or, for a connector, the shape of a public MCP
Registry or Scient catalog name; a website's owner is its site. Sites follow
[`scientBrowserSite.ts`](../../packages/shared/src/scientBrowserSite.ts), the browser events' rule,
so a host with no public suffix is `local` and a public numeric address `ip`. The contract applies
the same rule again (DNS shape, then the public-suffix list), to credential events and to a
`feature.used` that names a `site`, so no producer can send a private host name.

- Nothing a holder stores says when a credential last signed in or since when it is broken, so a
  local ledger (`analytics/credentials.json` in the state directory, keyed by a hash of the local
  id) keeps those times. With analytics off it is neither read nor written. A broken spell sends
  `credential.broke` once and only its end sends `credential.restored`; a person's own sign-out
  removes the credential instead of breaking it.
- `credential.inventory` (at most one per 20 hours, by kind, status and age bucket) is the survival
  denominator. A source that cannot list yet (Source Control before its first discovery this run,
  dictation while Accounts is locked) keeps its kinds' ledger entries rather than dropping them.
  Ages are intervals seen while Scient ran, not exact lifetimes.
- Website, university and API-key transitions are read from Accounts snapshots. The code acting on
  a row names itself (`withAccountSignal`) around the writes it causes, kept 10 seconds after it
  ends, so a transition says whether a renewal, a check, an agent or the person caused it; a
  snapshot alone cannot.
- An API key's row gets a status at its value's first successful use (Accounts records that one
  success, and one after a refusal, never every use) or once uses refuse it. A key saved but never
  used is left out of the inventory, and a new value starts untried again; keys last used before
  this was recorded count again at their next working use. Two uses refusing a key break it
  as `rejected`, `detectedBy: "connector_call"` for a connector's or plugin's use and
  `turn_failure` for any other, when it was seen working; a later use that works restores it. A
  dictation engine counts as working while the Accounts key it names, directly or through its
  custom-model connection, is saved, not refused, and not refused to that engine itself (its own
  401, which alone doesn't mark the key); an engine whose key was never seen working, or is the
  connection's own (no status), is left out of the count.
- Recording never waits: the ledger changes in memory, and one background fiber sends the events
  and saves the file, in order.
- `credential.needs_you` is read from the same snapshots, which are sampled (the changes stream
  keeps only the latest), so an entry raised and cleared between two is never seen. Entries already
  listed when the server starts report neither their raise nor their end. The code that clears an
  entry says how it ended (`withNeedEnded`): `answered` (the sign-in, approval or secret it asked
  for), `dismissed` (the person dismissed it or cancelled the sign-in) or `expired` (Scient withdrew
  it). An entry that leaves without one is `answered` when its sign-in is seen working, else
  `abandoned`.
- `credential.transfer` (sign-ins sent to or received from another computer) is sent with
  `credentialKind: "website"` and no site: the copies of one profile travel as a site count. Count
  transfers by event name, not by kind, and leave them out of per-kind website counts.
- `credential.check` before a scheduled run carries the pinned sign-in's kind and site once its row
  is read; a check that ended before that (Accounts locked or unreadable, or an internal error)
  carries `credentialKind: "unknown"`. An internal error is `outcome: "error"`, `verdict:
  "internal_error"`: reading the pin failed, and the run goes ahead (`runProceeds: true`), or the
  check of a pin it read failed, and the run waits for a sign-in (`runProceeds: false`).
- `credential.renewal` with `blocked_by_policy` ("Sign in only when I ask") or `limited` for a
  sign-in the one rule refused is read from the attempt's closed `block`, not its message. A
  background renewal's `blocked_by_policy` is sent once per signed-out spell. Neither sent
  anything, so `attemptsBucket` does not count them. A code from WhatsApp is `twoFactor:
  "whatsapp"`.
- A renewal that ends `failed` says where it stopped in `stopReason`: `captcha`, `needs_person`,
  `managed_device`, `network_limited`, `off_site`, `choose_account` (an account list without the
  saved one, common on Google), `unconfirmed`, `missing_details`, `password_returned`,
  `password_sent_once`, `too_many_steps`, `wrong_account`, `cancelled`, `could_not_notify`,
  `signed_out_here`, `browser_error` or `other`. It is read on the computer from the attempt's
  fixed messages or the factor it met; the message never leaves. Builds before this sent a bare
  `failed`.
- `provider.lifecycle.*` sign-ins say `signInKind`: `reconnect` when this computer saw the
  instance signed in before (this run, or the ledger from an earlier one), else `first`. A failed
  turn's `authFailure` comes from the adapter, or from a code that names the account; a bare HTTP
  403 is not one, since it also refuses a model, a region or a request. A status check that finds
  the provider refused its sign-in (`auth.rejected`) breaks it as `rejected`, else `signed_out`.
- An agent's Reconnect on Accounts opens its sign-in card in place and records
  `credential.repair` `reconnect` with no `outcome`: whether it worked is that credential's
  `credential.restored`, sent once the provider shows the sign-in working again.

## Breaks and recoveries

Whatever drops and comes back reports both ends the same way: one break event per spell (repeated
failures of the same spell add nothing), and one recovery event when it works again, with
`sinceBrokeBucket` (the credential buckets: `under-5m` to `over-90d`) for how long it was broken.
Spells are kept in memory, except credentials' (their ledger, above): a restart forgets an open
spell, so its recovery is never reported.

| What                               | Break                                                               | Recovery                                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Sign-ins, keys, connector sign-ins | `credential.broke`                                                  | `credential.restored` (`sinceBrokeBucket`)                                                                      |
| WhatsApp's background connection   | `feature.used` `whatsapp.connection_failed`                         | `feature.used` `whatsapp.reconnected` (`sinceBrokeBucket`, from when the connection went down)                  |
| An agent provider's readiness      | `provider.readiness.changed` to `warning` or `error`                | `provider.readiness.changed` to `ready`, with `sinceBrokeBucket` from the first warning or error                |
| A connector answering agents       | `extension.broke` (`failureClass`: `failed`, `not_mcp`, `http` 5xx) | `extension.restored` (`sinceBrokeBucket`, `failedCallsBucket`) once an answer to a call arrives                 |
| A LaTeX document building          | `scient.operation.failed` (`latex-build`)                           | the next `scient.operation.completed` of that document: `recovered`, `sinceBrokeBucket`, `failedAttemptsBucket` |

WhatsApp phone removal and restrictions end an outage with their own state, not a reconnect. A
provider that is disabled or leaves the snapshot drops its spell. A connector's refused key or
sign-in, or one found missing, is a credential break. Only a request that failed on the network
(a refused, reset or unresolved connection, a TLS or certificate failure, or a timeout), or an
answer that is not MCP or is a 5xx, opens a connector break: a request Scient could not build, an
unrecognized local error, a saved sign-in Scient could not read, a key it could not borrow, a
sign-in it could not renew right now, Scient's own address policy, a busy connector, an expired
session or a tool's own 4xx does not. A spell
ends when the first answer to a call arrives, a tool's own error included, timed by that answer even
if the stream stays open: headers followed by silence do not end it, and a call still waiting
changes nothing. Connector outage events name the connector as the other extension events do, with
its hosted service's host as `site`. A
LaTeX document is told apart by its local build key, which never leaves the computer; a cancelled
build neither opens nor ends a spell.

## Whose failure, and what agents run outside Scient

A failure count mixes Scient's bugs with ordinary bad code. Failed `scient.operation.*` events and
failed `mcp.tool.invoked` calls carry `failureOwner`: `scient`, `code` (the code or document being
run), `input` (a request the caller got wrong), `environment` (a missing runtime, package or
permission), `external` (a network or remote service), `cancelled` or `unknown`.
[`FailureAttribution.ts`](../../apps/server/src/telemetry/FailureAttribution.ts) decides it where
the typed failure is still in hand, with a closed `failureCategory` beside it. A runtime-reported
error is the code's own, unless its error class names a missing package, memory or network; a
missing package in Scient-managed Python stays `unknown`, since its Toolkits are Scient's promise.
A run that never reached the kernel, an app restart or a broken bridge connection is Scient's, and
so are an admission the runtime never acknowledged (`admission-timeout`), session state Scient
could not save (`persistence-failed`), a bridge protocol error (`protocol-error`) and a bridge
missing what Scient needs (`missing-capability`). A kernel that died (`kernel-exited`) or stopped
answering (`kernel-connection`), and any other runtime exit (`runtime-exited`), stays `unknown`. A
run Scient refused because its source changed is `input` (`source-conflict`). A run file that never
started says why: `source-changed` (`input`) or `runtime-missing` (`environment`). A PDF export
reports its typed error code as the category (`renderer-unavailable`, `publication-failed` and
`partial-publication` are Scient's; `output-write-failed` is `environment`; `render-failed` stays
`unknown`; the rest are `input`); an export from the editor or the Browser names the step it failed
at (`unsaved-changes`, `prepare-failed`, `render-failed`, `publication-failed`, `source-changed`,
`renderer-unavailable`, `delivery-failed`). Builds up to 0.6.30 sent no reason for PDF exports.
Error names and messages never leave the computer.
A tool call that ends with no result is `exception` and Scient's, except arguments the tool refused
(`invalid_params`, `input`) and a cancelled call (`interrupted`, `cancelled`).
A broad tool failure built from a more specific cause keeps that cause as a fixed `failureClass`
([`ScientMcpAnalytics.ts`](../../apps/server/src/telemetry/ScientMcpAnalytics.ts)
`withFailureClass`), and the class decides the owner: an archived thread or one with no run to
steer is `input`; Scient's own projection reads failing, or a delegation command that left no task,
is `scient`. A browser `execution` failure is `code` only when the page reported the script's own
exception (`script_exception`); any other execution failure stays `unknown`, since a broken browser
call shares the tag. An Accounts failure without a connector's own class reports its reason
(`accounts_invalid_input`, `accounts_denied`, …), and `accounts_unavailable` stays `unknown`.
Exact codes: a merged or hostless pull request and an oversized script result are `input`; a
preview that gave up while Scient's browser was still downloading (`preview_browser_installing`) or
unpacking (`preview_browser_unpacking`) is `scient`. A delegation naming a model its provider does
not list (`delegate_model_not_offered`) or a name matching several (`delegate_model_ambiguous`) is
`input`; a model that needs a newer provider CLI (`delegate_model_needs_update`) is `environment`.
A LaTeX build that failed as `compile_error` also carries `texErrorClass`, what TeX stopped on,
read from TeX's own fixed wording of the build's first error
([`latexLog.ts`](../../apps/server/src/scient/latex/latexLog.ts) `latexErrorClass`):
`undefined_control_sequence`, `missing_package`, `missing_file`, `undefined_environment`,
`mismatched_environment`, `missing_begin_document`, `already_defined`, `option_clash`,
`preamble_only`, `no_line_to_end`, `float_error`, `unicode_character`, `missing_dollar`,
`unbalanced_braces`, `misplaced_alignment`, `runaway_argument`, `missing_number`, `double_script`,
`missing_control_sequence`, `capacity_exceeded`, `font_error`, `write_failed`, `bibliography`,
`graphics`, `package_error`, `class_error`, `latex_error`, `emergency_stop` (only when nothing
before the stop was reported), `other` or `none`. The message, command, file and package names
never leave the computer.
Older builds keep their earlier owners, so compare owners by `appVersion`.
Compute runs also carry `actor` (`user` or `agent`), `entry` (`console`, `file`, `selection`,
`cell`, `run-file`) and `runtimeSource`.

## Word, PowerPoint and Excel

One recorder ([`officeAnalytics.ts`](../../apps/web/src/scient/office/officeAnalytics.ts)) serves the
three editors and their readers. `app` is `word`, `powerpoint` or `excel`; the closed lists of
actions, reasons and file contents are in
[`officeEvents.ts`](../../packages/scient-analytics/src/officeEvents.ts), and the event normalizer
drops everything else. A name that is not listed becomes `other`, which means the list needs an
entry.

| Event                    | Sent                                                                                                                        | Properties                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `office.switch.observed` | By the server, once per app when it starts, once a day while it runs, and at each change                                    | `app`, `enabled`, `change` (`none`, `on`, `off`)                                                                                                                                                                                                                                                                                                                                                                                       |
| `office.opened`          | Once per opening of a file in a reader or an editor, when it is ready, fails or is left before either                       | `app`, `surface` (`reader`, `editor`), `outcome` (`ready`, `failed`, `left`), `switch` (`on`, `off`, `unavailable`), `readyMs`, `waitedMs`, `kept`, `limited`, `afterFailure`, `reason`, `failureOwner`, _file_, _client_                                                                                                                                                                                                              |
| `office.session.started` | When an editor is ready and on screen, and again when someone goes on after a session ended by itself                       | `app`, `sessionRef`, `continued`, _client_                                                                                                                                                                                                                                                                                                                                                                                             |
| `office.session.ended`   | One summary per session: the editor was left or closed, ten minutes passed without a key, click or scroll, or the app quits | `app`, `sessionRef`, `endedBy` (`reader`, `closed`, `idle`, `hidden`, `quit`), `visibleMs`, `activeMs`, `actions` with `actionVia` (`toolbar`, `menu`, `keyboard`, `page`) and `actionCounts` item by item, `otherActions`, for each step (`edit`, `save`, `draft`, `merge`, `copy`, `draw`) `<step>Ok`, `<step>Problems` and `<step>Recovered`, `saveP50Ms`, `saveMaxMs`, `typedKeys`, `typingP50Ms`, `typingP95Ms`, _file_, _client_ |
| `office.problem`         | When a step fails or is refused, at most three times per session for one step, action and reason                            | `app`, `surface`, `sessionRef`, `step`, `result` (`failed`, `refused`, `withheld`), `reason`, `failureOwner`, `action`, `shown`, _file_, _client_                                                                                                                                                                                                                                                                                      |
| `office.gave_up`         | Someone went to the reader, another program or a copy within two minutes of a problem that nothing had put right            | `app`, `sessionRef`, `how` (`reader`, `other-program`, `copy`), `step`, `result`, `reason`, `failureOwner`, `action`, `afterMs`, _client_                                                                                                                                                                                                                                                                                              |

_File_ is `fileSize` (`under-100kb` to `over-20mb`), `items` (slides, sheets or, as the file itself
says, pages: `1` to `over-50`), `contains` (a list from a closed set, such as `charts`,
`pivot-tables`, `tracked-changes`, `comments`, `macros` or `right-to-left`) and `containsPartial`
when a part was too large to look at. _Client_ is `route`, `clientOs` and `clientDeviceType`.

**Contents never leave.** No text, value, formula, comment, name (file, folder, sheet, style,
object, author), document or thread identifier, or error text is read into an event. `sessionRef`
is random and made for one session. The file's facts are read in a worker from the names of its
parts and a few fixed XML marks; only the closed names come back.

**What the numbers mean**

- `readyMs` is from the request until the document is laid out and its pages are known (`reader`,
  just before the first page is painted, or for a project workbook when its first rows are read), it
  takes edits (`editor`, Word) or the first slide or cells are painted (`editor`, PowerPoint and
  Excel). It is not sent when the window was hidden meanwhile, or for a try
  after a failure that nobody saw begin. `kept` marks a document still in memory from a moment
  before: leave those out of speed. `limited` says that the reader was already known to leave
  something out; pages left out later are not reported.
- `editOk` counts accepted actions. A run of typing is one `type` action, ended by a pause of two
  seconds or another action. `copy`, `find` and `save` are actions but not edits. Edits of an agent
  are not here: `mcp.tool.invoked` has them (below).
- `<step>Problems` counts every problem of the session, including those over the cap of
  `office.problem`. Use it for rates and `office.problem` for reasons; never add the two.
  `<step>Recovered` counts problems after which the same step, and for an edit the same action,
  worked in that session. Word's saves that go on failing for the same reason are one problem until
  one works. A problem that comes after the summary, such as a late failed save of an editor left
  for the reader, is an `office.problem` with that `sessionRef` and in no summary.
- A file that does not open is only in `office.opened`, never in `office.problem`.
- `withheld` is something the person was not offered and not told about, such as an object on a
  slide that cannot be selected. Nobody tried it, so it is in `office.problem` only and in no
  `<step>Problems`. `shown` says whether there was a message.
- `office.gave_up` can also name the step `open`: the file did not open and they went elsewhere.
- `typingP50Ms` and `typingP95Ms` come from the browser's own Event Timing: from the key to the next
  frame, in steps of 8 ms. The browser does not report frames within 16 ms, so `16` means 16 ms or
  less. `typedKeys` is how many
  keys were timed: not those in Find, a dialog or the toolbar, and not those Word held until it had
  the turn and then played again, as after each pause. A browser without
  Event Timing sends neither.
- Going to the reader ends the session, after the save that comes with it. The editor may stay in
  memory: coming back is a `continued` session and no new `office.opened`.
- A chart brings its data as an embedded workbook, so such a file has `embedded-files` as well.
- `activeMs` adds up the time between keys and clicks in the editor when it is under 30 seconds.
- Word saves by itself. `saveOk` counts each time the file caught up with edits made in this editor;
  saves of an agent's or another window's edits are not counted, unless one write held both.
  `saveP50Ms` is how long the server took to write it. In PowerPoint and Excel the action `save`
  counts presses and `saveOk` the saves that were confirmed, also when that came later.
- `copyOk` means that the download was started. Whether it was kept is not known.
- `draw` counts slides and areas of a sheet painted after the first, which belongs to the opening.
- Word's shortcuts reach the document without a command, so a change right after one is counted as
  that shortcut's action, and as `other` when the shortcut is not listed in `wordAnalytics.ts`.

**Excel** ([`sheetAnalytics.ts`](../../apps/web/src/scient/sheets/sheetAnalytics.ts)) is told by the
open workbook of each command and what came of it.

- Every cell that is entered is one `type`, or one `formula` when it starts with `=`; there are no
  runs of typing. A cell chosen from its list is `choose-item`. Whether a text starts with `=` is
  all that is looked at, and it stays in the window. Which functions are used is not recorded.
- An edit that changes nothing, such as entering what is already there, counts as neither. One that
  is left out because the one before it was refused is not a second problem.
- The reason of a refusal is `why`, a closed code beside its text (`RefusalWhy` in
  [`session.ts`](../../packages/scient-sheets/src/session.ts)). The text can quote the file, as a
  rule's own message does, and is never sent. A refusal added later must name its code to compile.
  `conditional-format` also stands for a validation rule that cannot be moved, and `chart` for a
  picture.
- A workbook that can only be read, or that another window has open, shows in the editor all the
  same. For editing it did not open: `failed` with `unsupported` or `other-window`.
- A file that changed outside is a `merge` problem once, when the person is asked, and `mergeOk`
  when edits of theirs went into it. Discarding them is no `mergeOk`. A second one, `refused`, says
  that not all of them had a place there. `unconfirmed` is a file that is as they left it, with a
  save in between that got no answer. Opening the file anew for this is no new `office.opened`, and
  the session goes on.
- `draftOk` is an opening that brought back edits from before, or edits that could be stored on the
  computer after all. Saving them to the file instead is neither.
- `copy` and `cut` count once the cells are on the clipboard, and are no edits: cut cells that are
  pasted are `cells-move`. When one fails (`engine`, `too-many`) that is in `editProblems` all the
  same.
- However many things go wrong with one opening, it is one `failed`. A workbook unlocked with a
  password is only shown, so for editing it is `failed` with `protected`.
- The reader of a project workbook gets rows from the server, not the file, so it reports no _file_.
- The cell being typed in when the file is closed is kept, but not counted.

**Agents** edit Word through `scient_word_edit` and `scient_word_undo`. Both are in
`SCIENT_ACTION_TOOLS`, so each call is one `mcp.tool.invoked` with the reason of a refusal in
`failureClass`; a call that changed the document but not yet the file has `outcome: ok` and
`failureClass: word_not_saved`. The editor that shows the same document records nothing for it.

**What stays uncounted.** A crash, a kill or a power cut loses the summary of the session in
progress. It leaves an `office.session.started` without an `office.session.ended`, so the share of
lost sessions is known and their contents are not. Quitting sends the summary first
(`scient:quit`, `pagehide`), as far as the server still answers. A server restart or a change of consent ends what an open
session can report. An opening or a session counts from the moment the client knows that it may
collect, so the first ones after a connection can be missed; what was done before is not sent. A key that the Word engine itself ignores (in a locked field, say) is not a
refusal here, as the engine does not say so. File actions outside the file panel, and what someone
then does in Word, PowerPoint or Excel, are not seen.

## Compute sessions, packages, notebook runs and worktrees

These answer whether Compute works for agents and people, and whose failure it is when it does not.
Each comes from the service that owns the outcome, at a seam other changes should keep calling:

- **`compute-session`** (`scient.operation.*`): one per session start, from reservation to ready,
  in [`ComputeSessionAnalytics.ts`](../../apps/server/src/telemetry/ComputeSessionAnalytics.ts),
  fed by `ComputeSessionService.publishSession` (every session record change). It carries
  `sessionKind` (`console`, `file`, `notebook`, `agent`, `run-once`, `notebook-run`), `actor` (who
  asked for the session, from its `requester`), `lifetime` (`session` or `fresh`) and, once a
  runtime is chosen, `runtimeSource`, `runtimeVersion` (major.minor), `runtimeOrigin` (a category
  such as `conda`, `venv`, `pyenv`, `homebrew`, `jupyter-kernel`; never an environment's name),
  `runtimeArchitecture` and `privateKernel` (Python launched with Scient's own ipykernel). A
  failed start adds `failureStep`: `admission`, `project`, `discovery`, `verification`, `setup`,
  `launch`, `connection` or `handshake`, and the runtime facts listed under
  [An agent's Compute call](#an-agents-compute-call). A start refused before any session existed is reported
  once from `startSession`. A clean run that waits for room reports one start, with
  `waitedForRoom: true`; its earlier refusals are not failures. A start stopped before it was ready
  is `cancelled`. One a server crash interrupted is `failed` (`app-restart`) when the next server
  settles it. An outcome is sent even when Scient could not save the session.
- **`compute.session.ended`**: one per session that was ready, with `endReason`: `completed` (a
  fresh session whose run finished), `stopped`, `reclaimed` (closed to make room for another
  session), `app-quit` (stopped as Scient closed), or a loss (`server-restart`, `kernel-exited`,
  `transport-failed` and the other run loss reasons, owned as for runs). Sessions a previous server
  left running are reported when this one settles them (`recovered: true`), shortly after startup;
  their duration ends at their last recorded activity. A session's own history is not replayed.
- **Sessions closed to make room.** Nothing closes an idle agent session until another session
  needs its slot. Count those with `compute.session.ended`, `endReason: reclaimed` and
  `sessionKind: agent`; `idleBucket` (`under-10m`, `10m-1h`, `1h-6h`, `6h-24h`, `over-24h`) says how
  long each had been idle. When the same chat later has a new session of that language ready, its
  `compute-session` completion carries `replacesReclaimed: true` and the same `idleBucket`. Their
  ratio is how often closing a session cost an agent its variables. The chat is matched in memory
  and never sent. A session closed before Scient restarted still matches, without the bucket.
- **`compute-run`** adds `lifetime`, `runtimeVersion`, `runtimeSource: unresolved` for a run settled
  before its session chose a runtime (it used to report the reservation's placeholder), and for a
  missing module `missingPackage`, only when the module is a public package in the contract's list
  ([`computeFacts.ts`](../../packages/scient-analytics/src/computeFacts.ts)); any other name is sent
  only as `missingPackageListed: false`. A run whose session never became ready has the session's
  own owner, category and step. Run File reports `actor` too.
- **`compute-package-install`**: one per package added to a session, from the person's library
  panel or an agent's `scient_compute_setup` (an agent's call carries its invocation context), at
  `ComputeSessionService.addPythonLibrary`. It carries the listed `packageName` (or
  `packageListed: false`; an import name is not mapped, since `docx` is not `python-docx`),
  `installer`, `packageDestination` when it finished (`project`, the project's own environment, or
  `beside`, Scient's folder for that Python) and the failed `installStep`. `PythonLibraries` marks
  each failure where it happens: an invalid name, a session that is not running or a destination
  Scient refuses (`destination-refused`) is `input`; a Python that changed or a conflict with
  installed or pinned packages is `environment`, except that a changed Scient-managed Python is
  `scient`, as is Scient's missing installer; an unreachable index is `external` (uv reports it only
  in its text, so its fixed network phrases are matched and only the category kept); and a failed
  resolution or download is `unknown`.
- **`notebook-run`**: one per fresh notebook run or sweep, from `NotebookRuns.start`, with
  `notebookMode` (`fresh` or `sweep`), `parameterised`, `sweepSize` and `sweepFailed`. A failing
  cell is owned as its compute run is (from the error's class), and a session that did not start as
  that start is; otherwise the run says why: `setup-failed`, `parameters-too-large`,
  `empty-notebook`, `project-changed`, `not-a-notebook`, `notebook-busy` (`input`),
  `output-copy-failed`, `publication-failed` (`scient`), `no-results` (a sweep setting that wrote
  none, `code`), `notebook-not-saved` (`unknown`: the file may have been edited meanwhile) or
  `cells-incomplete` (the session ended first; its own end says why). Up to 0.6.45 a session that
  never started was reported as `cancelled` or `cells-incomplete`. A run whose cells finished
  but whose results or notebook could not be saved is `failed`. A sweep that saved any setting
  completes. Stop, and interrupting a cell, is `cancelled`. Cells run interactively stay
  `compute-run` events with `entry: cell`; cells of a fresh run carry `lifetime: fresh`.
- **`worktree-provision`**: one per new thread or delegated task that asked for its own worktree,
  from `ThreadLaunchService.prepareInBackground`. A failure carries `failureStep` (the
  `ThreadLaunchError` operation), and, from the typed cause, `platformMethod` and `platformReason`
  (`symlink`, `PermissionDenied`). Windows refuses symbolic links without Developer Mode; Scient then
  uses a junction or hard link, so only a refusal of those too is reported, as
  `environment`/`permission` like other permission refusals. Git failures are
  `unknown`/`git-failed`, a missing base `input`/`base-ref`. A setup script that ran and failed is
  `code`/`setup-script`; one Scient could not run is `unknown`/`setup-script`.

One rule in [`ComputeFailures.ts`](../../apps/server/src/telemetry/ComputeFailures.ts) decides whose
failure a session start was, and sessions, their runs, notebooks and agents' tool calls all read it.
The code that fails marks its error with the step and whether the runtime chosen was Scient's own;
the mark is found through the error's causes. Scient-managed Python is Scient's promise, so its
failures are `scient`. A person's own runtime that is missing or fails its check is `environment`.
Once it passed, a failure to launch, connect or become ready may be either's fault and stays
`unknown`. Adding Scient's private kernel is `scient` (or `external` when the index is unreachable),
and a full host is `scient`/`capacity-reached`. Prefer `unknown` to a guess when adding a step.

### An agent's Compute call

`mcp.tool.invoked` says by itself why a Compute, notebook, results or data tool failed and at what
step, since no identifier joins it to the session's own events. Handlers note what they learn in
[`ComputeCallFacts.ts`](../../apps/server/src/telemetry/ComputeCallFacts.ts); every field is
optional, and a field that is not known is left out rather than guessed.

- **Whether the tool or the code failed:** `outcome: error` is the tool failing. `outcome: ok` with
  `runStatus: failed` is code that ran and failed. `runStatus` is `succeeded`, `failed`,
  `cancelled`, `lost`, `queued` or `running` (still going when the wait ended); a notebook run
  reports its worst cell. A run whose session never started is `ok` with `cancelled` or `lost` and
  carries the start's `failureStep`, `failureClass` and owner. Count runs that never started by that
  step, not by `failureClass` alone: `ok` with `compute_notebook_failed` is a fresh notebook run
  whose code may have succeeded but whose notebook or results could not be saved, with the
  `notebook-run` reason in `failureCategory`. `compute_results_failed` is the same for a script that
  was to publish results: `no-results` when it wrote none, else `publication-failed`.
- **Code that never ran:** a run Scient refused also has `runStatus: failed`. `ok` with any
  `failureStep` means none of its code ran: `start` for a program whose file changed or whose
  runtime is missing, `submit` for a session's run whose source changed or that was not accepted. A
  program run that failed also has the owner and category of its `compute-run`. Why a program did
  not start is kept in memory for recent runs only, so a call that reads it after Scient restarts
  says `not-started`. Cells run in a person's notebook session report only their worst `runStatus`.
- **Why:** the typed reason is `failureClass` (`compute_capacity_reached`, `compute_runtime_missing`,
  `compute_session_not_running`, ...), with the owner and `failureCategory` from the rule above. A
  call Scient's tools refuse themselves has a class from `ComputeRefusal`
  (`compute_file_missing`, `compute_options_conflict`, ...) and is `input`. `compute_unclassified` is
  a failure of no known kind: give its error a typed reason. The error code stays `compute_failed`
  so older reports still group.
- **Where:** `failureStep` is a session start's own step when it was one, else how far the call had
  got: `workspace`, `request` (arguments and the file they name), `session` (finding the one named),
  `start` (a start whose step is not known), `submit`, `execution`, `output`, or `operation` for a
  tool's work that runs no code. A new tool step calls `atComputeStep`.
- **Which runtime:** `runtimeProblem` says why none could be used or the chosen one did not start:
  `none-found`, `store-alias` (only the Microsoft Store shortcuts), `selected-missing`,
  `environment-broken`, `managed-unavailable`, `unsupported-version`, `missing-requirement`,
  `unusable`; `spawn-missing`, `spawn-denied`, `spawn-failed`; `probe-timeout`, `probe-exit`,
  `probe-output`; `kernel-install`, `host-install`; `start-timeout`, `start-exited`,
  `kernel-failed`, `ports-taken`, `bridge-mismatch`. Code that fails marks its error with
  `markComputeFailure`. `runtimeChoice` is how the runtime was decided (`automatic`, `explicit` or
  `project`) and `runtimesFound` how many there were. When a check refused the runtime that should
  have run, `runtimeSource`, `runtimeOrigin` and `runtimeVersion` describe that one, on the failed
  `compute-session` too, which up to 0.6.45 said `unresolved`.
- **What filled the host:** a start refused with `capacity-reached` has `capacityLimit` (its slots),
  `capacityIdle` (idle agent and script sessions not closed for it) and `capacityKept` (idle Consoles
  and notebooks, which only a person closes), on the failed `compute-session` too. The rest were at
  work. Added after 0.6.45 with a limit that rounds memory up, so compare limits by version.
- **What it asked for:** `language`, `entry` (`console`, `file`, `cell`, `run-file`), `sessionKind`
  and `sessionUse` (`reused`, `started`, `named` by the agent, or `fresh`).
- **Retry and recovery:** `priorFailures` is how many calls of the same tool failed in this turn
  since it last answered, counted when the call starts, so `ok` with `priorFailures` is a recovery. An
  answer resets it even when `runStatus` is `failed`, because the tool worked. Another tool's
  failures, a new turn and calls from outside clients are not counted. `sessionRetried` is Scient
  itself asking again because the session closed under the call.

These facts were added after 0.6.45. An older version lacks them, and 0.6.44 and earlier also lack
`failureClass` and `compute-session`, so a missing field there says nothing about the cause.

Successful `scient_compute_run_file` and `scient_compute_save` calls are counted like
`scient_compute_run`. A Run File whose program
failed before its figures could be collected reports that capture failure with the program's own
owner and category instead of Scient's `artifact-collection-failed`.

`language` is one of a fixed list, else `other`: a custom Jupyter kernel's language is free text.

Never sent: code, cell sources, outputs, error messages or names of exceptions, interpreter and
environment paths or names, notebook and file names, package names outside the public list, and
git or file system error text. `missingPackage`, `packageName`, `runtimeOrigin`,
`runtimeVersion` and an agent call's facts are closed by the contract itself, so a caller cannot widen them.

## Why a turn or delegated task failed

`provider.turn.failed` keeps `failureClass` and adds the cause a provider gave, when it gave one.
A Scient Agent turn whose code is `usage-limit` reports `usage_limit` even when the agent's own
classifier said `provider_error` (it keys on cost caps and HTTP 429); only the report changes, not
recovery. Claude's `usage_limit` with `compaction_failed` is a failed compaction under a rate limit,
and holds queued work as a usage limit should; break it out by `failureCode` when counting quota.
A Claude turn whose result gives no API status reports the SDK's terminal reason
(`turn_setup_failed`, `model_error`, `api_error`, `blocking_limit` and the rest) or
`sdk_result_error`; when that reason is generic and the turn's last message carried the SDK's
closed error, the code is `assistant_<error>` (`assistant_authentication_failed`,
`assistant_oauth_org_not_allowed`, `assistant_billing_error`, `assistant_model_not_found`, ...).
A query that ends with no result is `claude_stream_ended`, or `claude_query_failed` when it
failed without a process exit. Builds up to 0.6.30 dropped these codes.

- `failureCode`: one machine reason. Scient Agent reports its error classifier's kinds in
  `prompt_result.error.kinds` (scient-agent `SA-FAILURE-KIND`), and
  [`OmpTurnOutcome.ts`](../../apps/server/src/provider/omp/OmpTurnOutcome.ts) keeps the most
  specific: `cost_cap`, then `oauth-expiry`, `usage-limit`, `account-policy`, `auth-failed`,
  `content-blocked`, `payload-rejected`, `context-overflow` and so on down to `transient`, then
  `http_<status>` for an agent without kinds. The OMP host names its own outcomes:
  `process_exit`, `prompt_result_timeout`, `drain_busy`, `idle_confirmation_failed`,
  `command_rejected`, `command_timeout` and `rpc_failed`. A failed turn with no kind or status
  names where its evidence came from: `unrecognized_error_kind` (kinds this build does not list),
  `prompt_result_error`, `retry_exhausted`, `assistant_error` (the last message ended in error) or
  `prompt_command_failed` (the prompt command itself failed). A retry the host stops after it
  never resumed is `retry_stalled` unless the provider gave a code other than those; an out-of-memory kill is `oom_kill`;
  an ACP agent that sent nothing until the inactivity watchdog stopped it is `prompt_inactivity`.
  Claude result subtypes and process exits, `api_error_<status>`, and Codex error variants and
  ChatGPT sharing codes come from those adapters. Antigravity reports Google's RPC status (with
  `httpStatus`), `mcp_load_failed` when a tool server failed to start and aborted the turn (with
  `toolServerOwner`: `scient` for Scient's own server, `connector` for one Scient delivered to the
  session, `user` for one in the profile's own `mcp_config.json`, or `unknown` when no single
  source lists the name; and `httpStatus` when Scient's bridge reported one), and
  `harness_error` for another harness error; a Claude turn sent to a custom API endpoint carries `customEndpoint: true`; Droid reports its turn-end reason
  (`model_usage_exhausted`, `model_rate_limited`, …) and `no_active_subscription`.
  [`failureCodes.ts`](../../packages/scient-analytics/src/failureCodes.ts) lists each
  provider's known codes, ChatGPT sharing codes included by name, and the contract itself drops
  anything else, since a code that only looks like an identifier may be free text a provider sent.
- `httpStatus`: the provider's HTTP status, 100 to 599, on the failure itself
  (`OrchestrationV2ProviderFailure.httpStatus`).
- `retryAttempts`, also on `provider.turn.completed`: retry attempts the provider reported anywhere
  in the run (native retry rows sit on their own nodes, not the run's root), each retry cycle
  counted at its highest attempt. These are reported attempts, not proven requests. Zero means none
  was reported.
- `started`: `false` when the run failed before its provider session started (the session would
  not open, or its workspace could not be prepared). Such a run with no provider failure has
  `failureClass` `unknown`. A run stopped before it started reports nothing.

Every turn outcome (`provider.turn.completed`, `failed`, `stopped`) and `provider.request.completed`
carry `runRef`, the first 16 hex characters of a SHA-256 of the local run id, so a run's outcome
joins its request totals without sending the id. Turn outcomes also carry `providerVersion`, the
provider runtime's own release (Scient Agent's version, for example), when it is a plain release
number. `app.diagnostics` adds `oldestEventAgeBucket`, how long the delivered batch's oldest event
waited on the computer, so an outage shows as late delivery rather than missing events. A renderer
`app.health` termination adds `exitReason` (`crashed`, `oom`, `killed`, `abnormal-exit`) and
`exitCode`; on macOS exit code 5 (SIGTRAP) is a Chromium `CHECK`, not memory pressure.

The failure is the run's latest failed root error item, as `latestRootProviderFailure` picks it; a
retry that recovered or a subagent's error is not the turn's failure. These fields explain a
failure; they do not change its class or what recovery does with it.

A failed `mcp.delegated_task.finished` adds `failurePhase` (`before_provider` when the child run
failed before its provider started a turn, `provider`, or `unknown` when there is no local child
run, as for a task on another machine) and the child run's `failureClass`, `failureCode` and
`httpStatus`, read by [`DelegatedTaskFailure.ts`](../../apps/server/src/telemetry/DelegatedTaskFailure.ts)
from the run the task reported, never from its result text. A call refused before a task exists is
a failed `mcp.tool.invoked`, not a finished task.

Agents also run programs in their own terminal, which bypasses Scient's tools. At each turn's end
the native observer sends one `provider.commands.observed` per program category the turn ran, with
`commandCount`, `failedCount` and `stoppedCount`.
[`CommandCategories.ts`](../../apps/server/src/telemetry/CommandCategories.ts) reads the command
on the computer and keeps only the category (`python`, `r`, `stata`, `latex`, `hpc`,
`document-convert` and so on, or `shell-other`); the command, its arguments and output never
leave it. Codex and Claude commands arrive as `command_execution`; native providers' shell tools
as `dynamic_tool` with the command in their input. Scient's own workspace-preparation and
sign-out rows are excluded. A command counts once, when it ends; a nonzero exit or a failed
item counts as failed.

The contract reads these fields with closed lists, so free text becomes `unknown` or is dropped.
The gateway accepts them unchanged; reference queries on the ledger live in the website's
`workers/events/src/attributionPipeline.test.ts`.

## Desktop app updates

The desktop updater records two Essential events, both fully closed: their normalizers read every
field, so nothing passes through as recorded. Versions are public release numbers or omitted;
URLs, hosts, paths, raw errors and the updater's `message` never enter them.

`app.update.outcome` records a start and one terminal outcome per check/download attempt:
`check` and `download` (`started`, `completed`, `failed`), `install` (`handoff-attempted`,
`failed`, `skipped`) and `apply` (`completed`, `not-applied`, `superseded`). `trigger`
is `user` or `background` (startup and four-hourly checks, the background download, and
Scient's own installs); `apply` carries no `trigger`.
`installMode` on `install` and `apply` says how the install began: `click` (Restart now, Settings,
the menu, startup recovery or another device), or Scient's own at `quit`, after inactivity
(`idle`) or at `launch`. The install record carries it to the next launch's `apply`, so
automatic and clicked installs that reached their target can be counted apart. `skipped` records
a Quit or a launch that found a downloaded update and left it, once per opportunity and never
for the idle check, with `installMode` `quit` or `launch` and `skipReason`: `automatic-off`,
`work-running` (work, terminals or recordings, or readiness that could not be read),
`quit-confirmed` (the person confirmed stopping work; an update never starts over it),
`update-busy`, `not-installable` (this version's install did not apply before, its archive is
gone, or the launch could not record its attempt), `unsaved`, `check-failed` (failed, or no
answer within 10 seconds; the check itself still records its own outcome when it ends),
`launch-tried` (a launch install of this version already began once), `not-ready` (the cached
archive or macOS preparation was not ready in time, or the feed stopped offering it),
`newer-offer` or `pending-open` (Scient was opened with a file or link that waits for the app,
which the restart would lose). A Quit or signal during a launch install records nothing for it.
A launch skip is written to the facts journal in the background, so startup never waits on it.
A skipped outcome is not an install attempt and has no later `apply`.
`failureClass` (failed only) comes from electron-updater's codes, HTTP statuses and Node/Chromium
network errors: `network`, `timeout`, `certificate`, `http_4xx`, `http_5xx`, `feed` (the feed lacks
a channel file, release or asset), `checksum`, `signature`, `disk_full`, `permission`,
`configuration`, `cancelled`, `internal` or `unknown`; a feed error wrapping a transport cause
reports the transport cause. `targetVersion`, `sourceKind` (`github`, `scient_mirror`,
`administrator`), `packageKind` (`zip`, `nsis`, `appimage`, `deb`; omitted when unknown), a random
per-attempt `attemptRef` and `durationBucket` complete it. The rejected promise, not the updater's
matching `error` event, is a check's or download's outcome; an install records one failure
however many paths report it. An install attempt starts at Restart now: a failed native
preparation is its `failed`, while a restart paused because a window could not save records
nothing. `handoff-attempted` is recorded just before the installer takes
over; the next launch reports `apply` with the same `attemptRef`: `completed` when the target
runs, `not-applied` when the old version runs again (once, not at every launch), `superseded`
when another build runs. A handoff without a later outcome is unresolved, not a failure; there is
no timer that restarts servers after the handoff.
A finished download also says what it transferred, from electron-updater's own progress events
([`updateDownloadTransfer.ts`](../../apps/desktop/src/scient/updateOutcomes/updateDownloadTransfer.ts)),
whether it completed or failed: `downloadSizeBucket` (bytes received, over every transfer of the
attempt), `downloadMode` and `throughputBucket` (bytes over the time from the download's start to
the last bytes reported, on a monotonic clock, so checking the package or a final stall is not
counted). The updater's own speed is not used: after a resumed download it counts the bytes
already on disk. `downloadMode` is `full` when the last transfer's total is the size of an offered
package, `differential` when a completed download ended on a smaller one, so a differential
download that fell back to the whole package is `full`. A failed download last seen in a smaller
transfer is `unknown`: electron-updater falls back, and the whole package can fail before its first
report. So is a smaller one from an administrator's feed: a differential download that fails its
checksum falls back to the whole package, and a server that sends that without a `Content-Length`
gets no report of it. Scient's mirror and GitHub send one. It is also `unknown`, with no size or
speed, when there was no progress event: a package already in the cache or a failure within the
first second. Size and speed are also absent when the
reports do not cover the download: a transfer first reported with bytes already held, a completed
one whose end was not reported, and any administrator's feed, where electron-updater can request
several ranges at once and report none of them. A failed whole package's size runs to its last
report. Reports come about once a second, so up to about a second of data can be missing before a
failure or a fallback. Block maps are not counted.
`sourceKind` can change within a check: the start names the first provider tried, and the
result names the final one. A download uses the provider that offered the update, even after
a failed recheck. Installation uses the source captured at download completion, omitting
it when no source is known in this process.
An `apply` outcome omits `sourceKind`: the install record does not retain the previous
process's feed. Its `attemptRef` links to the original handoff instead of guessing from
the new process's configured feed.

Completed and failed downloads also carry `downloadElapsedBucket` from the start of the transfer
attempt to its outcome, on a monotonic clock. This uses the startup intervals below so a 5 s
attempt and a 55 s one are distinguishable; the historical `durationBucket` is unchanged.
`firstProgressBucket` runs from the same start to the first valid progress report, and
`progressToEndBucket` from the last valid report to the outcome. Reports can be delayed: these
are neither time to first network byte nor verification time. `longestProgressGapBucket` is the
longest interval between consecutive valid reports, absent with fewer than two reports. It can
include sleep or delayed delivery, not just a network stall. Interrupted downloads can have a
start but no outcome, so these distributions describe only completed and failed attempts.
`progressPattern` describes only what the reports showed: `no-change-observed` (no observed
change of total or backwards counter, even if a stalled download resumed in place),
`total-changed`, `counter-reset` (backwards at the same total), `both`, or `no-reports`. The last
omits all progress intervals. A change of total followed by a full download can indicate a
fallback; no reports can mean a cache hit, unsupported reporting or an early failure. Do not
count either as a confirmed cause. Compare completed and failed attempts separately by version,
package and source, and count missing observations separately from fast ones.

`app.update.summary` is sent at launch, when the status settles somewhere new (a check or a
restart's preparation in progress is not a change, and a daily summary due during a
preparation is skipped) and daily while running: `reason`, `status`, `channel`, `behind`
(`yes` when a newer offer is known, `no` for an approved older/equal target or a
successful check that found none, and `unknown` after a failed check even if an older
offer remains retained), `stageAgeBucket`, `lastCheckAgeBucket` (last successful check, or `never`),
`errorContext` on errors, `progressBucket` and `sinceProgressBucket` while downloading,
`readyAgeBucket` when downloaded, `disabledClass` when off and `droppedFactsBucket`. A ready
update waiting for days is not a failed install. `readyAgeBucket` counts from the first time
this version finished downloading, in this run or an earlier one
(`runtime/desktop-update-ready.json`, kept until a launch runs that version or a newer one), so
it shows how long an installation has sat on a downloaded update across restarts.

Releases from 0.6.37 until the fix (`server.ts` gives the telemetry receiver the runtime's
analytics layer) delivered none of these facts, nor `app.health` terminations: the receiver was
first built outside the runtime's analytics and acknowledged every fact as never to be sent, so
the desktop dropped them. Absence of these events from those builds is not evidence of anything.

Installs run with every backend stopped and an apply outcome is known before any backend starts,
so both events wait in a persisted journal in the desktop process
([`DesktopUpdateFacts.ts`](../../apps/desktop/src/scient/updateOutcomes/DesktopUpdateFacts.ts):
at most 64 facts and 14 days; drops are counted into the next summary). It records nothing while
analytics is off for that launch (release metadata, `SCIENT_ANALYTICS_ENABLED`, `DO_NOT_TRACK`, a
CI runner without explicit opt-in, or a managed policy without telemetry) and deletes what an
earlier launch kept. Facts travel on the telemetry
pipe's `desktopUpdateStatus` report to one backend (the primary when ready, else the first ready
one; two backends have two installation identities). That backend's `ScientRecordedAnalyticsIngest`
queues them with their own event ids and times, through the normal shape checks, and the desktop
forgets them only after the outbox persisted them or analytics there must never send them. A fact
offered again stays one event: the outbox and gateway both ignore a repeated id. Pending facts are
offered again every five minutes, so a timed-out ingest or a lost acknowledgement is retried. A
primary started without the telemetry pipes (WSL-only) takes them over authenticated HTTP instead
(`POST /api/scient/desktop-update-facts/v1`, served only by a desktop-mode backend without the
pipes and only to the desktop's own bootstrap session), polled every 30 seconds
while facts are pending; its response lists the ids the outbox holds, as the pipe's acknowledgement
does.

## Desktop startup timing

`app.startup.timing` says how long a launch took to show a usable workspace, so slow first opens
(for example on Windows) show up in real users' data. It is an Essential event, fully closed like
the update events, recorded once per desktop process by
[`DesktopStartupTiming.ts`](../../apps/desktop/src/scient/startupTiming/DesktopStartupTiming.ts)
into the update-facts journal above, so it follows the same gate (nothing is journaled while
analytics is off for that launch) and the same delivery to one backend.

- `uiReadyBucket`: from the desktop process's start to the first time a renderer reports the
  existing workspace readiness (local primary connected, settings hydrated, live snapshot, not
  navigating; the same signal an update restart's measurement ends on) on a chat, the no-project
  screen or Getting Started, where a first launch opens. Getting Started reports startup only: it
  never fetches an update restart's token, which the restored chat or no-project screen spends.
  The desktop takes the restart's ready time before startup timing writes its journal.
- `backendReadyBucket` and `windowShownBucket`: the primary backend's first readiness and the
  first main window shown; a stage the launch never reached is absent.
- `restoreBucket` and `windowToReadyBucket`: time remaining until the usable workspace
  after the first backend readiness or window show, respectively. These are measured before
  rounding and can overlap; do not add them or infer CPU time. If readiness came first or the
  milestone was missing, that interval is absent. Compare each distribution by launch kind,
  version and platform, with the number of reporting installations alongside the launch count.
- `restartReadyBucket`: after an update restart, from Restart now in the old version to the usable
  workspace in the new one. It comes from the update restart measurement (`DesktopRestartTiming`),
  so it covers saving, preparing, quitting, installing and starting on every platform. Each version
  times its own part on its monotonic clock, so a clock correction while either runs does not
  change it. Only the gap between them, from the old version's handoff to the new one's start, is
  wall time: a correction inside that gap cannot be told from a longer or shorter install unless
  the gap becomes negative or passes 15 minutes. It is absent on other launches, when that
  measurement is abandoned (over 15 minutes, or a clock that moved that far or backwards past the
  click), and when Getting Started opened first, where the time would include the person's own.
- `launchKind`: `first-after-install`, `first-after-update`, `later` or `unknown`, from the version
  startup recovery records in `desktop-last-started-version` once a launch's primary backend is
  ready (whether or not analytics is on), read before this launch overwrites it. With no record and
  no earlier state the launch is first after install. With no record but an existing local
  environment id or desktop settings, the kind is `unknown`: that state comes from a build older
  than the record or from a first launch that stopped before its backend was ready (the server
  writes its environment id while starting), and nothing local tells them apart.
- `platform`, `architecture` and the envelope's `appVersion`/`buildChannel`, as on
  `app.session.started`, and `projectRestored` (a project opened rather than the no-project screen).

Times reach the journal, and leave the computer, only as buckets: `under-2s`, `2-4s`, `4-8s`,
`8-15s`, `15-30s`, `30-60s`, `1-3m`, `3-10m`, `over-10m`. The desktop buckets them
(`startupBucket` in `DesktopStartupTiming.ts`) and the contract accepts only those values, plus
`over-60s` for the three startup stages: builds before revision 12 sent it for anything over a
minute. Steps roughly double, so each is equally coarse relative to the time; a warm launch lands
under 2 s, while a first open that the operating system scans or reads from a cold disk, or an
update restart, can take minutes, so the slow end keeps its own steps. The event is sent with its time floored to the hour (`exportedOccurredAtMs` in the contract):
it shares a session with `app.session.started`, whose exact time would otherwise give a
millisecond interval. A launch that never reaches readiness (quit or crashed first, a remote-only
primary, or staying on Settings) records nothing. Visiting a readiness screen later can include
the person's time in Settings or with the window closed, so these intervals are not pure startup
work. This event does not count all launches. Neither does `app.session.started`: it marks each backend analytics session
(`ScientAnalytics.ts`), so a desktop process that exits before its backend starts analytics adds
none, and a backend restart within one launch adds another.

## Windows install timing

`app.install.timing` splits a Windows install into parts. The installer
([`installTiming.ts`](../../scripts/scient/installTiming.ts)) keeps its start time in memory in
`.onInit`. As the last step before it may start the app, it writes one small file,
`com.scientfactory.scient.install-timing.json` in `%LOCALAPPDATA%`: its start and end times, the
version it installed, whether the app's updater started it (`--updated`), and whether it replaced
an app (`update`, also for a reinstall of the same version) or not (`fresh`). A registration whose
app is gone counts as `fresh`. It starts no process and ignores every error, so an error cannot
fail an install. The write is synchronous and has no time limit of its own, like the template's
own copy of the whole installer into the same folder just before. The folder is outside the install folder, which
an update empties and whose permissions the installer restricts.

[`DesktopInstallTiming.ts`](../../apps/desktop/src/scient/installTiming/DesktopInstallTiming.ts)
does nothing until the workspace is first usable. It then reads the file in the background, deletes
it and records one fact, under the same gate as startup timing; with analytics off it only deletes
the file. It records only after the delete succeeds, so a crash can lose the report but never
repeat it. Only a packaged Windows app does this.

- `installerRunBucket`: installer start to end.
- `restartToInstallerBucket`: Restart now to installer start, for an update this launch finished
  and the updater started. An installer the person ran, such as after a failed update, has none.
- `installerToLaunchBucket`: installer end to this process's start. If an earlier launch never
  became usable, this covers that launch too.

The app deletes a file for another version and reports nothing. It also reports nothing when the
times it uses are out of order (a clock that moved). A part that lasted over an hour, such as an app
opened the next day, or whose time is missing or unreadable is left out; with none left, nothing is
recorded. The buckets and
hour-floored send time are startup timing's.

## macOS first install

macOS download-to-first-open time is not measured. The quarantine and `kMDItemDownloadedDate`
attributes that could date it are missing from many installed apps (an update installs without
them), and Node reads extended attributes only through a subprocess or a native module.

## Background running

"Keep Scient running in the background" is on by default on macOS and Windows, and on Linux when
a status notifier host (the tray area) is registered on the session bus at launch
([`DesktopBackgroundDefault.ts`](../../apps/desktop/src/scient/backgroundRunning/DesktopBackgroundDefault.ts));
with none, Linux starts with it off. Two Essential events, fully closed like the
update events, say whether it works there. [`DesktopBackgroundFacts.ts`](../../apps/desktop/src/scient/backgroundRunning/DesktopBackgroundFacts.ts)
records them into the update-facts journal above, so they follow the same gate (nothing is
journaled while analytics is off for that launch, and what an earlier launch kept is deleted) and
the same delivery to one backend. App version and build channel come from the envelope. Both
events also carry `platform` (`macos`, `windows`, `linux`, `other`): the desktop's own, since the
backend that delivers them can be a WSL one, whose session reports Linux for a Windows computer.
No window title, path, name or free text enters them.

`app.background.summary` is sent at launch, once a day while Scient runs, and when a Quit goes on
after windowless time since the previous summary:

- `reason`: `launch`, `daily` or `quit`.
- `enabled`: the switch's effective value. A change takes effect at the next start, so after a
  `setting-changed` the behaviour follows the previous value until Scient starts again.
- `setBy`: `default` (no choice stored, so this computer's default applies) or `person`. On
  Linux, `enabled` with `setBy: default` is the tray-area check at launch.
- `daily` and `quit` only: `windowlessCount`, the windowless periods begun since the previous
  summary, and `windowlessTimeBucket`, the time with no window since then, including a period
  still under way. Consecutive `daily` and `quit` summaries cover disjoint intervals, so their
  counts add up; time is one bucket per interval, so totals are ranges (two `1-10m` intervals are
  2 to under 20 minutes) or a distribution of buckets, never an exact sum. A forced stop, crash or
  update install sends no `quit` summary, so the interval since the last summary is lost then.

`app.background.event` has a closed `kind`:

- `window-returned`: an app window was first shown during a windowless period, which ends it.
  `via` says how it was asked for: `tray`, `dock` (macOS delivers the Dock icon and opening the
  app again as the same activation), `second-launch` (Windows and Linux) or `other` (a link, an
  opened file, a menu, or a window nobody asked for). A window created hidden that never paints
  does not count; a request made while the backend is still starting keeps its `via` for the
  window that shows once it is ready.
- `window-not-shown`: a request for a window failed: no window existed after it although the
  primary backend was ready, its page failed to load for good, or no window showed within two
  minutes. Each request counts at most once, whichever failure comes first. It is an attempt: the
  period stays open, Scient stays windowless, and the next request loads a failed page again (so a
  second launch can retry); a later `window-returned` can follow for the same period.
- `quit`: Quit while windowless, told from the period and tray choice when Quit began (a window
  shown during the check does not hide it). `via` is `tray` (Quit completely) or `other` (`Cmd+Q`,
  the Dock menu, logging out); `quitPrompt` is `none` (nothing running), `confirmed` or
  `cancelled`. A cancelled Quit is an attempt, not an exit: the period goes on.
- `tray-failed`: `reason` is `no-icon` (no icon file for the platform) or `error` (Electron
  refused). A Linux desktop with no status notifier host shows no tray and reports no error, which
  this cannot see; there the default is off, so only a person who turned the switch on runs
  windowless without a tray.
- `splash-fallback`: with the switch off, a Quit cancelled with no window open showed the
  connecting splash because the primary backend was not ready.
- `backend-restarted`: the primary backend became ready again while windowless; by design no
  window opens.
- `setting-changed`: the person used the switch: `enabled` and `previousSetBy`.

`window-returned`, `window-not-shown` and `quit` carry `windowlessBucket`, how long the period
had lasted at that point. Windowless times reach the journal, and leave the computer, only as
buckets: `under-1m`, `1-10m`, `10-60m`, `1-6h`, `6-24h`, `1-3d`, `3-7d`, `over-7d`; the desktop
buckets them and the contract accepts only those values. A period that ends with none of these
events (a crash, a forced stop, an update install) has no ending event.

**Installations.** Facts reach analytics through one backend's outbox, and each outbox has its
own installation identity. On Windows the native backend and a WSL-only primary are different
outboxes, so the same desktop counts as one installation per delivery mode. Counts here are per
reporting backend installation; a change between native and WSL-only delivery breaks that
installation's history (its setting changes and periods continue under another identity).

| Question                                                                | Where the answer is                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How many installs on each platform have it on, by default or by choice? | Per installation, its latest summary folded with any later `setting-changed` (a summary can lag a change until the next launch or day): `platform`, `enabled`, `setBy`                                                                                                                                                     |
| How often does Scient run with no window, and for how long?             | `daily` and `quit` summaries: summed `windowlessCount`, and `windowlessTimeBucket` as a distribution or a range of totals. Do not add the events' `windowlessBucket`, which would count periods twice                                                                                                                      |
| How do people come back?                                                | `via` on `window-returned`                                                                                                                                                                                                                                                                                                 |
| How do they quit while windowless?                                      | `via` and `quitPrompt` on `quit`; actual exits exclude `cancelled`                                                                                                                                                                                                                                                         |
| Does it fail?                                                           | `window-not-shown` (attempts), `tray-failed`, `splash-fallback`, `backend-restarted`                                                                                                                                                                                                                                       |
| Do people turn it off again, and after how long?                        | `setting-changed` with `enabled: false`. Time to turn-off only from that installation's observed `setting-changed` to `enabled: true`; without one (default-on macOS, Windows or Linux with a tray area, or an upgrade with a stored choice) the earlier exposure is unknown, at best a lower bound from its first summary |

The conformance corpus has ordinary and hostile cases for both events. The gateway accepts them
unchanged (revision 10); its copy of the corpus is regenerated with the command above.

## App health

Each report shows whether a problem that was fixed once comes back. T3's own signals for such
problems (`perf.signal`, `server.perf.summary`) belong to its Full tier, which Scient does not
offer, so they are never sent.

| Event                          | When                                                                                                                               | Properties                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `app.name_lookup.stuck`        | macOS stopped answering name lookups and [the fallback](./provider-lifecycle.md#when-macos-stops-answering-name-lookups) took over | `agentsSwitched`                                 |
| `app.name_lookup.recovered`    | macOS answers again                                                                                                                | `agentsSwitched`, `durationMs`                   |
| `app.cpu.high`                 | the server averaged half a core or more over two checks in a row, five minutes apart, with no agent working at either              | `cpuPercent`, `mainThreadPercent`, `busyMinutes` |
| `app.window.buttons_corrected` | once per launch, when macOS had mirrored the window buttons and Scient moved them back                                             | none                                             |

- `agentsSwitched` is false when the computer has its own proxy, which agents keep. A server that
  stops while lookups are stuck sends no recovery.
- `cpuPercent` is of one core, so it can pass 100. It covers the server process with its worker
  threads, not the windows, agents or other programs Scient starts. A low `mainThreadPercent`
  beside it means the work is in worker threads. Long work that no agent asked for counts too.
- `app.cpu.high` repeats at most every six hours while one busy stretch lasts, with the length so
  far in `busyMinutes`. So a stretch can last longer than its last report says. A check below half
  a core, or one that finds an agent working, ends the stretch; the next one is reported anew.
- `agentsSwitched` says the fallback was turned on for agents. A busy provider switches once it is
  idle, and one with its own proxy setting keeps it.
- The window fact travels with the update facts but is kept in memory only: older releases reject a
  whole journal that holds a name they do not know.

The reports must not cost what they look for. The CPU check runs every five minutes and reads two
counters the system already keeps; with analytics off it does not run. Only a busy server is also
asked whether an agent works, which reads the active threads as keep-awake does every minute. The
other reports add nothing until the problem happens.

## Privacy invariants

Analytics must never include prompts, responses, file contents or paths, URLs (except a public skill
source's host and path, see [personal skills](./scient-skills.md#personal-skills)), credential tokens
or user-assigned device names. Dedicated account observations
may include a provider-reported email; account/device owner IDs are hashed. As in T3, this rests on what
the code records: no call site passes free text. The wire check backs it up by dropping free-text
keys and any value that looks like a path, link or email address outside that
account-event exception. New upstream instrumentation is
sent as recorded, so review new `analytics.record` call sites during alignments.

Who an install belongs to is sent as `install.owner_observed`, at most once per
owner per process. `distinct_id` stays the random installation identifier; owners
are a separate fact so a rule can change and apply to all history. The server
reads the OpenAI `user_id` from the Codex login and the Claude `accountUuid`, then
sends only their SHA-256 hash from `hashTelemetryId`. A Codex `account_id` is a
workspace a whole Team shares, so it is not used. API-key logins have no owner.
Owner events are Product class, so they are kept for the raw-event retention period
and exported to PostHog. Client-reported owners are not wired up. Generic T3
delivery and relay tracing remain disabled.

The detailed current event schema and tests live in `packages/scient-analytics`. Historical design
and capability evidence remains in
[`docs/reports/scient-specific-capabilities.md`](../reports/scient-specific-capabilities.md).

## Account observations and activation

Revision 11 adds `install.account_observed` and `install.profile_observed`.
The gateway and generated conformance corpus must land before a desktop release
using the account-email exception. The gateway defaults
`IDENTITY_ANALYTICS_ENABLED=false`, independently of existing ingestion/export
controls. With this flag off it acknowledges but discards account/profile/device
observations and collects no new request-network observations. Activation waits
for the reviewed privacy notice; ordinary quality instrumentation remains usable.

The account observer uses authenticated provider snapshots, not credential files
or browser profiles. Codex and Claude expose email and plan labels; Grok exposes
email. Other providers contribute only fields they actually publish. Antigravity,
Cursor, Droid, Pi, OpenCode and arbitrary ACP drivers do not currently expose a
consistent account email/tier in their Desktop snapshots. Their model and tool
usage is still recorded. Scient Agent's optional RPC `emails` list supplies
active stored OAuth email metadata in newer agent builds; older builds remain
compatible. Connected service IDs identify access to a service, not a subscription
tier. API-key login options are not reported as subscription accounts.

MCP and provider-turn model dimensions accept bounded names reported by agents,
including Pi and custom models. Turn/request reports include the primary model
and distinct-model count where usage lists them. Browser calls are counted before
the tool response returns and consumed by the turn terminal observation; collection
resets clear the ledger. Download and LaTeX failures use bounded classes, never
raw diagnostic messages.

When activated, Cloudflare retains linked usage until two years after the
installation's last activity and diagnostics for 60 days. Local outbox limits
remain separate delivery-buffer limits. Account, profile, device and network
observations stay outside PostHog. Deletion covers these observations as well as
the event ledger. Permanent daily totals contain no account/installation IDs;
shared-IP/time download candidates never change canonical identity automatically.

### Transcription

Each transcription job that ends sends `transcription.job.finished`
([`TranscriptionAnalytics.ts`](../../apps/server/src/telemetry/TranscriptionAnalytics.ts)) with
its `stage` (`completed`, `failed`, `canceled`, `interrupted`), `engine` (`local`, `openai`,
`xai`, `openrouter`, `cloud`, `chatgpt`, and `subtitles` or `import` for a recording's own
subtitles or an imported transcript), a failed job's `failureCode` (its closed `error.code`:
`tool-unavailable`, `decode-failed`, `recognition-failed`, `provider-key-rejected` …),
`durationBucket` (wall time), and whether it `resumed`, was started `byAgent` or is a `lesson`,
with its `subtitleMode`. A start that passed its input checks but failed before its job existed
(FFmpeg could not be downloaded or would not run, no model, no engine) sends the same event with
`beforeJob: true`, so every accepted start ends in exactly one event and the share FFmpeg stopped
counts those too; any failure while FFmpeg is being prepared is `tool-unavailable`. Starts refused
for their input (a missing or wrong file, a transcript with no usable cues, a refused setting)
send nothing. Before this, file transcription had no
signal but agents' tool calls,
so the share of jobs FFmpeg stopped could not be seen. Since Scient downloads its own FFmpeg
(#1484), each download sends `feature.used` `media_tools.install` with its `outcome`,
`durationMs` and, when it fails, the step (`failureClass`: `download`, `verify`, `setup`,
`timeout`). No file, path, language, word or transcript text is sent.

Podcasts had no signal at all. A person's podcast request now records `feature.used`
`podcast.generate` (variant: the narrator's provider, or `staged` when publishing audio already
made), `podcast.publish` (`desktop`, a recording made on this computer) or `podcast.cancel`;
status checks and upload chunks are not features. Changes to transcription words record
`transcription.words` (`add`, `remove`, `accept`), never the word. The agent's podcast and
transcription start and cancel tools count every call.

### WhatsApp

With product analytics enabled, opening WhatsApp settings records a
`feature.viewed` event for `whatsapp.setup`. The server records `feature.used`
with the prefix `whatsapp.` for link_started, linked, link_failed, connection_failed
(once per connection outage, reset after reconnecting; phone removal and account
restrictions are excluded), reconnected (the end of that outage, with `sinceBrokeBucket`), enabled (verified messaging setup), request (a new job
accepted from a chat, including owner follow-ups), reply, reply_unconfirmed
(delivery uncertain) and reply_failed (definite send failure or answer retrieval
exhausted). Chat activity uses direct or group only. Reply duration runs from
local observation to send confirmation. It includes offline waits. It does not
measure when someone read a message. Progress updates and scheduled jobs are excluded.
Successful agent sends and explicit reads now count alongside failures in
`mcp.tool.invoked`. Successful status polls remain excluded. Counts from older
clients cannot measure successful usage. No phone number, conversation identifier,
group name, content or attachment is collected by these events.

## Verification codes

With product consent, `feature.used` with `accounts.code_attempt` summarizes each sign-in
engine invocation that encounters a code step. A resumed engine can emit a separate event.
Repeated looks within an invocation contribute to one summary. Group by trigger, including
`manual_tab`. Each observed source has a closed result in `messagesRead`, `mailRead`,
`outlookRead` or `whatsappRead`. The current step retains the strongest result across
readers of that kind in the order found, timeout, unavailable, empty. A switch change
or new challenge resets these reader fields. Absence means no completed observation.

`match` describes the first qualifying lookup, or none or unchecked. Automatic means
eligible at lookup. Only a successful typing operation sets `entry` and `source`.
`retried` means a second entry occurred, which can be a different challenge. The buckets
`matchBucket`, `offerBucket`, `entryBucket` and `durationBucket` start at first detection.
The first publication of a card with candidates sets `offerBucket`. It cannot tell
whether the person saw the card. Renewals
keep `codeWaitBucket` and add the finer `codeDelayBucket` for the same wait.

Compare match and entry rates within a trigger. Report signed in, passed the step,
rejected, needs user, unconfirmed, cancelled and error separately. Passing a step
requires evidence for a sourced code. Sign-in success alone does not establish which
message was accepted. A person can type directly in the page. Missing entries do not
measure manual use. Unobserved delivery cannot be used as a denominator for recall.
Use labelled fixtures for correctness. No sender, message, code, host, login, account,
tab or project identifier belongs in these summaries.

## Personal details and autofill

Three product-consent `feature.used` summaries cover different parts of the flow. Use the feature property to separate them from general RPC and tool counts. Browser observations retain the consent context from focus. An absent context suppresses collection. A development build may send nothing.

| Feature                     | What to measure                                                                                                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accounts.personal_details` | Ordinary save, suggest and remember operations. Mixed lists, owner reveals, removals, handoffs and private operations stay out of these summaries.                                           |
| `accounts.detail_lookup`    | Ordinary project lookups by field, keyword, chosen ID or browse. Inspect none, ambiguous and unique results by basis. A unique browse result can be metadata only.                           |
| `accounts.autofill`         | Ordinary field detection, no match, offered, dismissed, selected, filled, failed, edited and remembered. Compare by platform, broad kind, required state, candidate count and ranking basis. |

Protected fields emit no browser observation. The event normalizer also drops older protected and manual-result events. Test private approvals with local synthetic fixtures. Do not derive protected-item ownership from usage data.

For a single release and interval, count offers per detected field and selections per offer. Separate first-choice selections from alternatives within each basis. Compare the selected basis with the top basis. Split ambiguous and conflicting suggestions out before measuring first-choice uptake. Count fills per ordinary selection. Review edits after fills as a possible indication of a mismatch. A user may simply be refining a correct answer. These ratios count events, not unique people or matched sessions. Filter to eligible product-consent clients before interpreting adoption.

Offer speed includes lookup and ranking. Fill speed starts at the final click. Fast is under 100 ms, normal is under 500 ms and slow is the rest. Inspect stale, invalid, changed, bridge, timeout, unknown receipt, hidden, vault, recording, release and preference outcomes separately. A preference failure can follow a successful fill. An expired suggestion is a dismissal or cancellation. Custom text without a saved label match does not enter the browser funnel. Rapid focus changes and app exits can interrupt a funnel. A filled event verifies short-term retention, never form submission, downstream acceptance or semantic correctness. Confirm accuracy separately with labelled synthetic forms and review corrections.

The closed event schemas discard arbitrary fields and restrict categories. Never attach a typed or saved value, raw task, field label, account, site, origin, profile, tab, token, screenshot, image, exception text or document to these events. Keep analytics failures independent of the fill. Contract tests use sentinel data to verify filtering.

## Work observations

Revision 12 accepts additive product events. The closed `work.observed` event uses the existing run reference and, when supplied by the domain, a similarly derived continuation or delivery parent reference. No thread, user, project, file, input, content or search value is added. The live observer retains up to 2,048 active or waiting runs with up to 256 direct app-owned children per run. Unobserved admissions are skipped. Turning off collection clears correlations. Losing the process, missing data or hitting a bound can prevent observing closure.

- `terminal` reports the run result including pre-start cancellations. A direct origin requires an explicit web or mobile user message without a recognized system marker. Queued and steering flags are evidence observed during the run. `afterInterruption` is a new direct request within two minutes of a started interruption. It does not identify who interrupted the run. `redirect` is a later observed reassignment of that same pre-start cancelled message within ten minutes.
- `overlap` counts other live threads at start. Provider changes compare successive observed starts in the same thread. First progress and gaps use assistant content or selected tool updates. Gaps include both ends and can include user waits. Children are direct and app-owned only. Truncation suppresses counts. `drained` records the first observed finish of a cohort pending at termination. It can include failures and says nothing about a user's satisfaction.
- `startup` and `shutdown` report committed reconciliation counts. They can overlap with turn events. They do not count crashes. A separate `work.observed` event with signal `event_loop_stall` records delays of at least five seconds, process RSS and the main database file size in MiB when available. T3 Full-tier events stay excluded. No WAL or file path is sent.
- `attention` reports batches of twenty actual window ticks, scheduled every 15 seconds, with nested counts of visible, focused and recent trusted keyboard, wheel or pointer input within a minute. Fully hidden batches are suppressed. Sleep and throttling can drop samples. Windows can overlap. No keys or coordinates are read. `navigation` counts a sidebar action to a different thread. Search fields report a first nonempty edit after focus or clearing as `feature.used`, independently of RPC fetches.
- `voice` reports mounted composer insertions and local dispatch within 30 minutes of the last insertion on the same draft, with an edit flag expressed in the result. It cannot show which words survived. `document` covers the first Markdown write result and changes of outcome per retained transport, including autosaves, and the PDF copy dialog outcome. Download start and completed save are distinct. These UI signals require a current collection context.
- `mcp.turn.summary.toolRecovered` counts failures followed by a success of that same tool within the same turn. The overflow bucket uses `otherToolRecovered`. A missing array is unknown. No inference about whether the tasks were the same is warranted.

- Delegation reports include a separate one-way task reference and, if known, the parent run reference. They support counting repeated reports without collecting thread identifiers or assuming every repeat is an error.
- Compute figure actions report opening, pinning, opening interactively and initiating a download. `agent_artifact` requires a local agent-origin marker. Other origins are grouped as `artifact`. No artifact name, path, URL, content or identifier is included. Counts are actions and cannot be read as a unique adoption rate.

### Dictation, responsiveness and delivery checks

These additions use the existing revision 12 `work.observed` envelope on enabled installations. The UI sends reports in the original environment's collection context. The server checks it again. All new fields pass through a closed normalizer. Models contribute size categories. The language is a setting, never a guess from speech. The execution host contributes a memory tier. Hardware measurements for a linked environment describe that host, which may differ from the client and from the microphone device.

**Dictation.** A visible mounted control can report exposure. An activation can lead to setup, cancellation or a microphone request. Permission denial, missing devices, busy devices, unsupported capture and unknown errors are distinct. Track endings and unmounts can interrupt recording. A second request on the same control within 60 seconds is a retry candidate. A clip can be a deliberate addition. The PCM check samples every sixteenth frame of a 24 kHz clip. Quiet means RMS below 100 PCM16 units and clipping means at least 1% of sampled amplitudes reach 32700. These are level warnings. Speech presence and intelligibility remain unknown.

The recording clock ends at stop. The next clock starts there and includes the final audio flush, vocabulary preparation, transcription, optional correction and delivery. A stored draft has different evidence from a mounted insertion. Local speech reports its own wait, load, inference, acceleration and CPU retry measurements on explicit-model jobs. The category `other` covers the catalog cloud path. Spell changes compare the returned text to the renderer's local spelling pass, so changes already made in the engine are invisible.

An ordinary mounted composer tracks only offsets and totals for up to 32 clips. A range crossed by an edit, an unobserved length mismatch or a very long prompt makes edit effort unknown. Edits before or after a dictated range count as mixed typing. Punctuation-only changes are separate. Minor lexical changes affect up to 20% of original UTF-16 units cumulatively. Repeated edits count repeatedly. An expired or unmounted draft can lose attribution. The attribution window is 30 minutes from the latest insertion. Accepted and queued require command or streamed admission. Only a matching durable rejection proves rejection. A dispatch without a matching turn request is counted separately as blocked. Ambiguous command responses remain unconfirmed. A restored draft can be credited on a successful retry. No audio, transcript, vocabulary, per-keystroke event, device label, model identifier or draft identifier enters these summaries.

`route` is where the chat runs. `transcribedOn` (`local` or `linked`) is the computer that made the last transcription attempt, on `transcribed`, `failed` and the steps after them. `switchedComputer` says another computer failed first, and `recognitionMs` then covers both attempts.

**Responsiveness.** Measure the first visible ready composer in each renderer and explicit sidebar switches after two animation frames. Sample input paint at most once per 30 seconds. Command round trip includes server processing. First visible requires an assistant element for the corresponding run in the viewport. Match keys stay in a bounded renderer map for up to two minutes. Queued turns, missing rows, a hidden window or navigation can censor a wait. Record first paint independently of collection status arrival and omit the duration when the renderer starts hidden. Report disconnection and reconnection together once the same context is available again. Gaps of a minute or more omit duration because the computer may have slept. A permanent disconnection or server restart can leave no report.

Workspace launch reports separate time to backend request, backend wait and time from backend readiness to a usable workspace when these milestones exist. Database setup time is separate and may overlap. Compare five-minute server samples with long event-loop delays. Use process CPU relative to one core, system free memory, database file size and metadata read latency as context. Compare late foreground timers with the number of active thread shells at regular samples. Neither a timer delay nor a slow file stat isolates the cause.

**Delivery.** Before enqueue, each live terminal observation for a started run or failure increments its session counter for that outcome. A cumulative checkpoint is attempted after 25 additional eligible endings, on the next periodic machine sample and on orderly shutdown when dirty. Compare only sessions with a delivered start. Deduplicate sequence numbers and count through the most recent checkpoint. Separately reconcile individual terminal observations and provider outcomes by installation and run reference. Missing whole sessions, failures before local observation and tail loss after the last checkpoint remain possible. Nothing here backfills past records.

#### Offline accuracy benchmark

Use only a specifically consented set of reference pairs and an installed native speech model. From the Desktop checkout run

```sh
node apps/server/scripts/benchmark-dictation.mjs --consented MODEL WAV REFERENCE.txt
```

Supply more WAV and UTF-8 text pairs in the same order on each machine. Use 16 kHz mono PCM16, up to three minutes per clip. Run the same model, corpus and order per comparison. The runner reads explicit inputs only. It reports model load, elapsed time, real-time factor and word errors for first and warm passes. The first pass includes one first inference. Scoring lowercases NFC text, separates words on punctuation and counts substitutions, deletions and insertions. Word segmentation is limited for languages without spaces. This is a local model benchmark. No automatic correction, server queue or microphone is involved. No analytics client is initialized.
