# Upstream maintenance

T3's `apps/desktop/src/preview/CdpRelay.ts` now re-exports the implementation in
`packages/shared/src/scientCdpRelay.ts`. Apply upstream transport changes there
so Electron and the installed Chrome adapter keep one implementation. Run both
Desktop's CdpRelay tests and the server's ChromeTabs tests. Keep external tab
selection explicit and outside the broker's default thread assignment.

Keep Scient's account checks at the preview boundary. The broker sends a
keyed request only to ServerBrowser. Manager creates those tabs headless,
and ServerBrowserContexts checks the profile generation and store identity
on the host. Preserve the private sign-in and human control checks in
ServerBrowser, ServerBrowserPage and SessionControl when updating T3's
input, recording or capture paths. Run the persistent context, Chrome sign-in,
human control and ServerBrowser tests with the relay tests above.

T3 revokes every element ref when any frame changes and reports a sent click as
failed when its page is slow. Scient keeps the page's own refs through changes in
other frames, revoking them on a new document or address, and returns that click
as sent. `preview_open` waits for the person in a tab it reuses. Keep the marked
blocks in ServerBrowserPage and ServerBrowser.

For private sign-in, keep `/finish` outside the normal app shell and read
its fragment before routing or telemetry. ServerBrowserStream and the
client keep the viewer proof in the opening message. Preserve revocation
on the live stream and the HTTP file routes. Run the FinishSignIn browser,
private viewer, client permissions and stream tests after upstream changes.
On managed hosts the same route must stay outside authenticated startup.
Keep guest approval separate from the locator. A new-profile invitation
uses a separate, temporary Chromium process and the public-only proxy.
Preserve both the network boundary and the explicit Finish step.

Scient owns subscription-model policy in `packages/shared/src/scientModel.ts` and quota
fallback in `packages/shared/src/scientAgentModelFallback.ts` and `packages/shared/src/usageLimits.ts`,
mounted in `ChatView.tsx`.
Preserve exact-ID hidden defaults (new IDs visible), saved visibility/order/favorites and
custom models, and explicit/persisted thread and global selections. Preferred subscription
models, not catalog order, drive implicit defaults and the shared new-turn/explicit-resume
quota fallback: configured fallback first (including an explicitly chosen API route or
same-family account; default hiding cannot override it, but explicit hiding can), then
Scient Agent's OpenAI, Anthropic, Antigravity, Muse Code accounts,
subject to visibility, availability, sign-in, quota and task compatibility. Automatic
new-draft fallback triggers only when current credible runtime evidence confirms the
default route is blocked and a replacement has remaining quota; unknown, stale,
non-blocking, or unrelated model-scoped readings retain the default, and the composer notice
names the exact applicable limit while omitting the switch-back shortcut during confirmed
blocks. Composer `/usage-limits` in a Scient Agent thread shows only limits applicable to
the selected route while Usage → Limits remains aggregate. Never silently
choose metered API routes automatically or auto-resume a limited thread. This automatic
chain can recover a standalone-provider thread too. Antigravity's native
`google-antigravity` and CLI `antigravity-cli` catalog identities stay distinct; Hydrogen is
preferred when offered even though the CLI source catalog names Carbon as its own default.
Current choices and user controls: [Providers](docs/user/providers.md#model-visibility-and-subscription-defaults)
and [Usage](docs/user/usage.md#subscription-quota-fallback).

Mobile diff grammar tests: `apps/mobile/src/features/diffs/nativeReviewDiffHighlighter.test.ts`
disables Shiki's per-line wall-clock timeout in its real-highlighter test wrapper.
The inherited 500ms cutoff can return partial tokens and incomplete grammar state
under runner contention, so equivalent inputs can produce different highlighting.
Keep this test-only override when syncing upstream: these tests cover grammar
boundaries, line/character batching, and cancellation, not elapsed-time fallback.
Production retains the timeout and its partial-highlighting behavior; changing
that behavior needs a separate decision about responsiveness and grammar recovery.

Scient owns desktop/web reader-position policy. The owners are Scient-only files in
`apps/web/src/components/chat/`: `readerScrollPolicy.ts` (the reading end),
`readerScrolling.ts` (reader input, the one position writer, per-frame bookkeeping and
idle end keeping, restore), `readingPositionStore.ts` (session storage),
`responseFollow.ts` and `useBoundedAnswerFollow.ts` (the send follow), `liveFollowOffset.ts`
(return to a follow), `useTimelineEndControl.ts` and `unreadTimelineMessages.ts` (Scroll to
end and its count). They are mounted in marked regions of `ChatView.tsx`,
`MessagesTimeline.tsx` and `timelineScrollAnchoring.ts`; ChatView's reader navigation
(placement cancel, Scroll to end, gesture listeners, thread-switch reset) stays in
marked regions there because it shares refs with upstream's anchor callbacks. The outer
timeline never maintains the live end during streaming, tool activity, completion, or queued
sends (LegendList `maintainScrollAtEnd` stays off). While idle and resting at the reading
end, `useReadingBookkeepingFrame` (`chat/readerScrolling.ts`, mounted in MessagesTimeline)
keeps that end in place through size changes of existing
rows and viewport resizes (measured on screen, reacting only when content moves the
text end), never for new rows or while the reader's own scrolling input is in motion,
paused during disclosure toggles and briefly after any click or key in the timeline. Scroll bookkeeping runs once per frame. The end is the latest answer's text
(`withReadingEnd`; the reader's own latest message before any answer), not trailing
changed files, tool groups, meta rows or the reader's own later messages. While a
turn runs (a running turn id, not merely a busy thread) or after it was interrupted
or failed, the end is its latest content row (busy indicators excluded), so its new
activity below the reader shows the end control; a completed turn that wrote no
answer keeps its latest content as the end. One rule,
`readerAtReadingEnd`, decides being at the end for the end control, sending,
navigation, saved positions and idle end keeping: at most the answer's last three
lines hidden, in its own line height, never less than the inherited 40-pixel band.
Send motion (Scient): the draft hero composer's move to the thread always animates
(260ms, decelerating curve; `useDraftHeroMotion` in `chat/timelineEntranceMotion.ts`), not only
with the opt-in panel animation setting; reduced motion skips it. A first prompt being placed is revealed top-down
and fades in on the same curve (clip and opacity only, never a transform, so the reveal's
measurements hold; `chat/timelineEntranceMotion.ts`, and a played entrance never replays on
row remount), and the "Working for" header carries a small breathing dot (`chat/liveActivity.tsx`); its line just
appears. Live activity (Scient): only the current activity row sweeps (`currentLiveActivityRowId`:
Thinking, the running-tool bar, an active compaction, a running setup stage), with a wider light looping continuously
at one pace per label (`--live-activity-duration`) over text resting at 55%
(`scient/presentation/scient-live-activity.css` refines the upstream live-activity utilities; the
sweep stays smooth (linear) over upstream #18191's `steps(30)`, an owner decision of 2026-10-13); the
upstream stepped `live-tool-shine` is no longer applied, and other live rows stay still
(`chat/liveActivity.tsx`). A step still running after 10s shows its elapsed time
(`LiveStepElapsed`, same file). While an
answer streams it is revealed as one flow (`chat/useStreamingBlockEntrance.ts`, `.streamed-reveal` in
`scient/presentation/scient-streamed-reveal.css`):
after a 1s buffer, lines appear top-down at ~4 lines/s (faster when >8 lines wait), at 65%, with
the full tone one line behind, crossing blank space between blocks 5x faster; the answer is
clipped to its revealed lines, so the follow scroll simply goes to the real end. The live
"Thinking" row fades out (keeping its place) while the answer right above it is appearing
(`useStreamingTextAppearing`). Revealed height is kept per message (bounded), so remounted
rows continue rather than replay; a caught-up reveal rests until the answer's content or width
changes. Stop shows everything that has arrived at once (`showStreamedAnswersNow`, from
`scient/chat/useStopGeneration.ts`). Upstream's 600ms per-block streaming fade in `index.css`
stays on underneath the reveal. The timeline's working state (`chat/timelineWorkingState.ts`) is held back until a
send's prompt is listed (the optimistic row, or a newer server user message than the dispatch
started from), and stays on while that prompt's own V2 run prepares or starts (the dispatch is
reset at admission; V2 reports that phase as connecting).
Preserve the existing first-message framing. One controller in ChatView owns the follow
(`chat/responseFollow.ts`), whose rule is that work is watched and answers are read. A reader at
the end of a working thread follows it: a send at the end, a prompt arriving at the end from
anywhere (including a queued prompt V2 delivers: its `queued_turn`/`promoted_queued_to_steer`
input intent keeps the message id, so it counts before the send's receipt), and arriving at the
end while the latest prompt's run works (scrolling down, Scroll to end, opening the thread there)
start or rejoin it. A follow the reader ended stays ended until they leave the end and come back.
It settles from the V2 run answering that prompt (the run its message belongs to, so a promoted
steer follows the run it went into, not its cancelled queue run), never from the thread looking
busy. A prompt's response ends at the next prompt. `chat/useBoundedAnswerFollow.ts` follows the
response's live end (traces, tools, short progress notes, the reader's queued messages after the
latest response) at a calm pace, and stops before the start of a read row passes the top margin:
a message still arriving, one `keepsSettledAnswerVisible` keeps when its turn folds, a plan, a
card, or work the reader expanded. Read rows the reader had scrolled past when they joined do not
stop it, unless still arriving. Past the stop it only shows the first lines of a message pushed
below the fold. Scrolling up by any means (wheel, keys, touch, scrollbar)
cancels pending placement and bounded following; scrolling down and clicks do not, and a text
selection holds it still. An upward scroll away from the end without reader input (assistive
technology) also ends a fresh-open end restore. Footer status never moves the reader: upstream's
footer-growth follow (`onFooterGrow`) is not composed (marked in `useTimelineFollow.ts`); the
reader's queued messages are kept reachable by the follow and `chat/queuedRunsInView.ts`, which
also shows Scroll to end while they are hidden below. The same control appears when the
composer covers the latest answer's actions, without changing the text reading position.
A completed reply offers Copy, Fork and Reply while its run finishes if the provider
marked it final or, for an unmarked reply, its own provider turn succeeded. If the
shell has no active run and the detail still shows one, also an earlier one,
`scient/chat/useMissedRunCompletion.ts` resumes the subscription from its cursor, then loads
one snapshot in case the cursor already passed the ending. A fork from a reply its run went on
past ends at that reply, also once the run has settled.
The end-of-timeline "Syncing messages..." status waits 2s instead of upstream's 400ms while the
cached messages already show; "Loading messages..." for an empty thread keeps upstream's delay
(marked in `ChatView.tsx`).
Keys count only when they scroll the timeline: focus in it or nowhere, no modifier, not in a
field (a menu's arrow keys or a shortcut leave the follow be).
While the reader scrolls toward the end (wheel, keys, touch, scrollbar drag), the follow never
writes the scroll position (a write cancels the browser's smooth scroll in motion); it resumes
from rest 250ms after their input stops. ChatView hands every end report to
`useTimelineEndControl`, which reacts to transitions only and changes the follow modes there.
The timeline never pins to its end, so a report of leaving it is never swallowed (upstream's
handler swallows it because its list pins; restoring that hides Scroll to end while an answer
grows below). The existing Scroll to end button jumps to the bottom with an unread badge
counting responses; while the thread works the reader then follows it again. Do not add a
second navigation button. A reader who leaves while the follow is still going (saved as
`followingPromptId`; never inferred from resting at the end) comes back to where the follow
would be now for that saved prompt (`chat/liveFollowOffset.ts`, the same stop rule): its
response's end unless that passes a read row's start, else that row at the top margin, or its
latest message's start there if it would be below the screen; a later prompt (from another
window) never moves it further. The follow then carries
on while that prompt's run works. Reading positions resolve by message/turn identity, load up to two pages of missing
history before falling back to a neighbor or the end, and
survive same-window reloads; never restore an unrelated absolute pixel offset.
The reading position has one writer, `useSaveReadingPosition` (`chat/readerScrolling.ts`);
upstream's raw write in `handleScroll` is removed, so a placement in flight never replaces a
record that names its message. When syncing T3 #17348 (a `liveFollowEnabled` parameter on
`rememberTimelinePosition` storing `atEnd: liveFollowEnabled || position.atEnd`, a `paintOnly`
prop, a save on follow opt-out): keep the one writer, and do not adopt
`liveFollowEnabled || position.atEnd`; Scient has no live follow, so pass `false` or drop the
parameter in a marked hunk. `paintOnly` duplicates Scient's `positionHistoryLoading` gate.
Capture native scroll positions synchronously before Legend's deferred callbacks;
debounce only session storage and flush captured positions on navigation/page exit.
A remounted list must finish restoration before saving again. Reserved anchor padding
is excluded from both end-control visibility and send eligibility.
Nested tool-output scrolling and the shared mobile scroll policy are unchanged.

Kept answers (Scient): once a turn settles, upstream folds everything but the turn's last
assistant message behind "Worked for…". Scient keeps an earlier message visible in place when
it reads as a real answer: structure (a heading, a list of two or more items, a table, fenced
code, display math, an image) or at least 400 characters
(`@scientfactory/conversation/answer-visibility`). Short progress notes still fold with the work.
A kept answer gets the copy button, time and spacing of the final answer, but not its other
roles: forking, the trailing tool footer, created-thread summaries, the unread count, fork
baselines and export still use the last message. The one marked mount is in `deriveTurnFolds`
(`MessagesTimeline.logic.ts`), so rows, find in thread and citations agree; the row flag
`keptAnswer` is set beside `showAssistantMeta` and rendered by the marked checks in
`MessagesTimeline.tsx`. Owner: `apps/web/src/scient/threadTimeline/keptAnswers.ts`. Keep the
rule out of `deriveTerminalAssistantMessageIds`.

Timeline rows (Scient): Scient bodies live outside `MessagesTimeline.logic.ts` and are called
from marked regions: fork separators (`scient/fork/forkTimelineMarkers.ts`, row
`ForkMarkerSeparator.tsx`), imported-turn folds (`scient/fork/historicalTimelineTurns.ts`),
compact trace paths (`scient/presentation/compactPathLabel.ts`, `TracePathLabel.tsx`), the
setup card kept after handoff (`scient/threadTimeline/postHandoffSetup.ts`) and subagent
workflow grouping (`scient/presentation/subagentRowGroups.ts`). Scient's trace icons
(`scient/presentation/traceIconSet.tsx`, overrides in `traceIcons.ts`) are consulted at one
marked mount before upstream's `WorkEntryIcon` switch, which stays upstream's text. A new
upstream icon name (T3 #18865 adds `"code"`) falls through to that switch and needs no Scient
change unless Scient wants its own drawing.

Chat Markdown (Scient): code blocks render through T3's `chat/MarkdownCodeBlock.tsx`. Its
Scient seams are two optional props. `dir` (default `"ltr"`): `ChatMarkdown.tsx` passes
`chatCodeBoxDirection(...)` so a Hebrew or Arabic plain-text box reads right to left, and Copy
message reads the same `dir`. `onCopyFailure(cause, copyButton)`, with a ref on the block's
Copy button: chat shows T3's anchored "Failed to copy" toast beside that button (as Copy message
does), and the Mermaid card shows its own error. T3's block alone only logs the failure. The loading placeholder in `ChatMarkdown.tsx` is not `aria-hidden`,
so Copy message keeps code whose highlighting is still loading. The rich editor's code header
keeps Scient's `CodeBlockActions.tsx` and `CodeBlockTitle.tsx`. Closed Mermaid fences render
even while the answer streams; Vega-Lite and Plotly fences wait for settlement. These render
through `scient/presentation/ScientRichFence.tsx`. Its Mermaid card, document previews and Word
capture use the shared Pele lazy renderer in `chat/MermaidDiagram.tsx`, with Scient recovery,
resource notices, theme snapshots and native exports around that renderer. The old Mermaid
engine and isolated frame are removed, not retained as a fallback. Generic links, tables and media
use upstream's extracted `chat/Markdown*` and `ChatMarkdownMedia` owners with marked Scient mounts.
`ChatMarkdown.tsx` otherwise keeps upstream's layout and renderer
names; every Scient edit there sits in a `SCIENT-FORK` region that names its owner. The Copy
message rich flavour reads chat's Markdown through `scient/clipboard/chatMarkdownPipeline.ts`,
which imports one marked export list from `ChatMarkdown.tsx`; math copy lives in
`scient/clipboard/mathClipboard.ts`, called from marked hunks in `markdown-clipboard.ts`.
`FileCitationHoverCard` lives in `scient/markdownEditor/`; `AssistantCitationChip.tsx` carries
only marked mounts for file quotes. Chat tables open wrapped, ignore the word-wrap setting,
never pin column widths and never truncate cells; the table scrolls instead (#393). Inline code
that is an exact CSS colour shows a swatch (`scient/markdown/inlineCssColor.ts`). Chat videos
have no Expand button, as upstream (#9253).

Scient's local Preview discovery requires an explicit web URL before sending
HTTP(S) traffic. Preserve this deliberate boundary in `PortScanner.ts`: passive
listener enumeration enriches ownership metadata but never authorizes a probe,
including common ports and terminal-owned processes. Probe only the declared
protocol and retain private Compute endpoint protection. A process-local denylist
cannot protect kernels belonging to another Scient instance. Project-action
Preview URLs remain the existing automatic-preview integration; do not restore
speculative global probing during upstream alignment.

Scient's desktop update control retains the inherited idle check icon and update
actions. Its active states use a compact primary-colored button with Update,
download percentage, or Retry copy. The labeled button is 28px tall and
uses plain download/restart icons without status badges. Preserve the marked presentation
seam in `SidebarUpdatePill.tsx` and `getScientDesktopUpdateLabel` in
`desktopUpdate.logic.ts`; updater state, IPC, release-note focus, and Electron
installation remain inherited. Do not copy the updater into a second component
or restore upstream's muted active-state styling during alignment.
Scient's sidebar icon rail (`apps/web/src/scient/sidebar/SidebarNavRail.tsx`, on by default,
`sidebarNavRailEnabled` in Settings → Labs) moves the footer's utility buttons into a column along
the sidebar's edge; `Sidebar.tsx`, `AppSidebarLayout.tsx`, `SidebarChrome.tsx`,
`LabsSettingsPanel.tsx` and `settingsSearch.ts` carry marked mounts, and the footer row and the
rail share `scient/sidebar/useSidebarUtilityActions.ts`. The rail's one Code review item opens pull
requests or issues; both pages' titles are `scient/codeReview/CodeReviewTitle.tsx`, a switch
between them, mounted in `PullRequestsColumn.tsx` and `IssuesPage.tsx`. With the rail on,
`SidebarChromeHeader` renders the same update control in the brand's place
(`placement="header"`): the brand while idle, without the idle check icon or its animation latch;
the compact Update after the Scient symbol when there is something to act on; its cards open
below. The header control keeps owning `useUpdateEverything`, so the other-updates circle reaches
the rail through a portal (`scient/sidebar/railOtherUpdatesSlot.ts`) rather than a second control.
An empty draft asks one question, "What should we work on?", and picks its project in a chip
above the composer; marked regions in `DraftHeroHeadline.tsx` restyle upstream's project combobox
as that chip and add **No project** as its last item in place of the line under the heading.
Upstream's `DraftHeroProjectHeading.tsx`, which puts the picker in the sentence, stays unmounted
(a knip entry) so its changes still merge.
Scient downloads an offered update in the background (`autoDownloadLoop` in
`DesktopUpdates.ts`), through the same action reservation as a user's download. A failed
download of one release retries after 1, 5 and 15 minutes, then hourly and every 4 hours; a
check does not reset that schedule, and a newer release starts at once and replaces the pending
download. electron-updater's own `autoDownload` stays off. Until the update is ready the control
stays idle (its tooltip reports the download); a failed download shows Retry, whose download
shows progress. A ready update shows **Update** ("Restart and update to …"), which opens a card
anchored above the control with **Restart now**; that card stays until used, dismissed, pressed
again, or its update stops being ready. A download the user started (Retry) announces its card
with a 5-second timeout and never restarts by itself. Every install from the card, the footer,
Settings or a pass names the version it showed, so a build that replaced it is refused, not
installed. Restart installs without the confirmation dialog. The notice and the shared install
call live in `apps/web/src/scient/desktopUpdate/updateReadyNotice.tsx`; callers carry
`SCIENT-FORK` markers. Upstream's `showDesktopUpdateDownloadedToast` and
`getDesktopUpdateInstallConfirmationMessage` stay in place but unused by these
callers; do not reintroduce the confirmation during alignment. A managed policy's feed stays the
update source on every channel. Keep electron-updater's own install-on-quit off.
Scient owns automatic installs in `apps/desktop/src/scient/automaticUpdates`. The per-machine
preference defaults on. After the quit guard or a 30-minute idle period and cancellable
notice, require a fresh backend preflight and use the same version-bound save barriers.
Quit must stay closed. Only idle, launch and requested restarts ask the installer to reopen.
At launch, before the backend starts (a `DesktopApp.ts` seam calling
`DesktopUpdates.installReadyUpdateAtLaunch`), an update an earlier run finished downloading
(`runtime/desktop-update-ready.json`) installs when the preference is on, without either save
barrier: no window has loaded the app and nothing runs. It never retries a version whose install
did not apply, and starts at most once per version: once the install holds the updater, the
record keeps `launchAttempted` for that version (within 5 seconds), or the install does not
begin. A launch install never waits behind another check; it leaves the update for later. It
also leaves it (`pending-open`) when this run was opened with a file or link that waits in
memory for the app (`scient/automaticUpdates/launchActivation.ts`, noted by the opened-file
queue, `DesktopWebLinks.receive` and the provider sign-in handoff), checked before it starts and
at each save barrier, the last just before the handoff. Its skip facts are forked, so startup
never waits on the facts journal.
The feed check waits up to 10 seconds and the download up to 15 seconds. On Mac a known
local archive without transfer progress gets up to 45 seconds for hashing and copying.
After those checks the single launch attempt gives Squirrel.Mac up to two minutes for local preparation.
It stops waiting if a file or link arrives. Other platforms keep their 45-second limit.
Past any deadline the app starts as usual. The check is forked into the
updater's scope, so one that outlasts the wait keeps its reservation and records its own
outcome. The lifecycle owns shutdown, unchanged: the launch install has no Quit or signal
handler of its own. `DesktopApp` (through `scient/automaticUpdates/installAtLaunch.ts`) passes it
the `DesktopShutdown` request, and that request (from a Quit, a signal or a relaunch) is the only
thing that stops startup. The request ends the waits, not Squirrel's work. One that arrives later
makes the installer leave Scient closed, decided with nothing left to await before the installer
starts. Once shutdown is requested, `quitting` is the lifecycle's: no postponed, failed or
interrupted install clears it, and startup returns right after the launch install
(`DesktopShutdown.isRequested`), so no backend or window starts during that shutdown. Scient is
therefore left closed only while the lifecycle's ordinary shutdown is under way, which macOS
relies on when it leaves the exit to the lifecycle. Separately, `NodeRuntime.runMain` interrupts
the main fiber on SIGINT and SIGTERM: a launch install that has not called the installer yet is
interrupted with startup, gives the updater back, and the app exits without installing (a
Squirrel.Mac update already armed still installs at that exit). The ready record is written after the downloaded state is
published, one write at a time, through a temporary file renamed over it (retried twice on
failure; a leftover temporary file is removed). Electron 44.10.1 pins Squirrel.Mac `fffea30e4a339a7f7d69a3391314b72548d209bd`,
whose `downloadAndPrepareUpdate` arms installation after ordinary termination. Electron's
public API has no prepare-without-arming or cancellation operation; changing
`electron-updater.autoInstallOnAppQuit` cannot change that native guarantee.
Only begin native preparation after a manual request or an eligible automatic
install has saved work and rechecked the preference and activity. Outer `update-downloaded` proves only the archive download.
After authorization, `MacUpdatePreparation.ts` uses Electron's public updater API and
matches native `update-downloaded.updateURL` to the exact random loopback ZIP URL emitted
by the pinned electron-updater patch (`nativeUpdateUrl`). Never replace this receipt with
MacUpdater's unversioned `squirrelDownloadedUpdate` boolean. Manual and idle preparation wait up to five minutes.
Ordinary Quit waits at most five seconds for a new native preparation and never waits again
for a pending one. Quit can take over a manual or idle wait. Both saves still apply. A failed save requires
explicit confirmation before continuing ordinary Quit without an install record. Only a matching
native readiness event permits an install record. An unfinished preparation can still complete
during shutdown. If it does not, the existing ready record lets the next eligible launch
recheck and install once. An unconfirmed Quit is not a handoff and does not spend that attempt.
A retry in the same process rejoins that native operation. A terminal native error invalidates the
download's install eligibility; retry refreshes the feed before reusing cached bytes and
uses the normal download retry schedule. Preparing again requires fresh explicit consent.
The install reservation spans `preparing`, both all-window save acknowledgements
(`DesktopUpdateSave.prepare` then `prepareForRestart`), concurrent backend shutdown and native
handoff. Backends remain running until the final acknowledgement. `quitting` becomes true
before the final barrier to prevent new windows, and that barrier locks renderer input before
saving; failure/interruption releases every lock before returning control.
The compact control shows only a state-specific, reduced-motion-aware spinner, never long
button copy. Its tooltip opens by itself with the progress, then for a few seconds with the reason
a restart stopped (`apps/web/src/scient/desktopUpdate/useRestartProgressNotice.ts`); with the
sidebar closed, progress is a corner toast.
The version shown by an install caller remains binding even when its final feed check
discovers and downloads a newer release. Late download events cannot replace the current
offer, and update events cannot mutate an install's reserved release.
Update outcomes and summaries (`app.update.*`, see `docs/internals/scient-product-analytics.md`) live in
`apps/desktop/src/scient/updateOutcomes/`; `DesktopUpdates.ts`, `DesktopTelemetryPublisher.ts`,
`DesktopBackendManager.ts`, `main.ts`, the telemetry contract and `DesktopTelemetryReceiver.ts`
carry only marked calls into them. The four-hour poller contains an unexpected failure per
iteration instead of ending; keep that when aligning upstream's poller.
Runtime Stable and Beta feeds use Scient's download mirror; Nightly keeps GitHub. A check the
mirror cannot answer runs again against GitHub, and a failed mirror download keeps the rest of the
run on GitHub. Download outcomes and fallback follow the provider of the last offer, which
electron-updater retains across failed rechecks. A check starts on the intended feed and ends
on the feed that answered or failed last. Installation uses the downloaded archive's provider
when known, not a later poll's feed. An administrator's feed remains `administrator`.
The build-time publisher stays GitHub so older
clients and the published `app-update.yml` keep their release compatibility.
The update pill shows only this app's own update. Other machines' servers and apps, provider CLIs
and Scient-managed runtimes appear in a Scient-owned circle and card
(`apps/web/src/scient/desktopUpdate/SidebarOtherUpdates.tsx`, `useOtherUpdates.ts`), mounted in
`SidebarUpdatePill.tsx`; its **Update all** runs upstream's pass without the confirmation. A pass
that downloads this app asks in a small card above the pill (`UpdateEverythingAsk.tsx`) only when
servers would stop running threads. Upstream's `SidebarUpdateCapsule` and `UpdateEverythingDialog`
are retained unmounted (knip entries) so their changes still merge. Scient replaces upstream's
5-second restart countdown with an idle check (`scient/desktopUpdate/restartWhenIdle.ts`): when a
pass that downloads this app finishes, this app restarts at once only while none of its own
threads is working and Compute has no running work; otherwise the pill shows Update. Upstream's
`waitForUpdateRestart` stays in place, unused. Managed runtimes join the pass through marked blocks in `useUpdateEverything.ts`,
where a server is left for later while its machine still updates a provider or runtime, and is
admitted again when its restart is due. Scient's tests follow the circle's retry path; upstream's capsule tests stay unchanged.
A marked root mount delegates browser "update available" toasts to Scient's
`scient/providerConnection/BrowserProviderUpdateNotification.tsx`, reusing the shared CLI and
managed-runtime update owners. Desktop availability stays in the circle. Browser dismissal
storage and published-version identities remain compatible.
Because a server waits while a provider update is queued, a marked seam in
`apps/server/src/provider/providerMaintenanceRunner.ts` records an interrupted update, including
one still waiting for the installer lock, as failed instead of leaving it queued. Upstream main has
the same gap, so this fix is worth upstreaming.
Server tests stay out of the source checkout. A marked seam in `ProviderReplayHarness.ts` makes
`orchestration-v2/scient-fork/ReplayWorkspacePolicy.testkit.ts` the replay default: a local thread resolves to
its project root, as in production, and a project-less test thread to its disposable replay profile.
Upstream leaves that cwd null, and `Orchestrator.ts` then checkpoints `process.cwd()`, the checkout.
A marked line in `apps/server/vite.config.ts` adds `src/testUtils/checkoutIsolation.setup.ts`, which
sets `GIT_CEILING_DIRECTORIES` to the checkout root, so Git started below the root cannot find the
repository.
Upstream's harness has the same fallback, so this is worth upstreaming.
A marked seam in `packages/provider-acp/src/server/AcpSessionRuntime.ts` keeps a prompt that
runtime teardown interrupts before its transport failure arrives as that failure, not as a
successful `cancelled` response. Upstream converts every interrupt-only cause there, so this is
worth upstreaming.
`DesktopUpdates.ts` forwards every real download progress event to the UI instead
of filtering at 10% boundaries; only logging retains the 10% milestones. Preserve
this small marked exception without changing the downloader's event cadence.
The Scient-owned `useScientDownloadProgress` hook smooths only the displayed
percentage and ring, bounded by confirmed progress. It must not drive updater
actions, completion, or shared state; reduced motion uses direct readings.

On a failed Codex turn, Scient keeps one interrupted answer even when the retry
only produced commentary. Upstream discards abandoned drafts on reconnect to
avoid duplicate answers. Preserve that behavior on success, Stop and continuation.
On terminal failure, `CodexAdapter.failedCodexReply` groups explicit final drafts
by intervening tool results. It keeps the longest trimmed draft in the latest
group with answer text and prefers the later attempt on ties. Any tool completion,
even a background command, can separate a correction from an older draft. A tool
completion alone cannot erase an answer. Provider-reported items remain authoritative.
Replay cases in `CodexAdapter.scient.test.ts` exercise the exception.

Scient owns held-queue release in `orchestration-v2/scient-fork/QueuedRunSend.ts`. Upstream
releases a held queue for any client send that starts or queues a run, except after worktree setup
failed without a worktree. Scient releases it only for an ordinary direct send that starts its own
run, including after such a failure, where the queue follows that checkout turn. A plain send that
Stop turns into a queued message joins the held queue. A stop made so a queued message runs next
(a `/goal`, or Send now into a running compaction) does not hold the queue
(`scient/orchestration/TerminalQueueHold.ts`). Upstream's release block in `Orchestrator.ts`
is not composed; marked expectations in `ThreadLaunchService.test.ts` and
`apps/server/stories/QueueAndHolds.scient.story.ts` assert Scient's rule. Send now on a held message is
upstream's `queued-run.start`, with its order and refusals; the same file reads an older Scient
client's `queue.resume` with a `runId` as that command.
Upstream's release of unattended messages after a later completed run is composed: the
terminal fence honours it as the one release without a command, and a message queued before a
Stop stays held (`releaseUnattendedHolds`, `Orchestrator.ts`).

The web queue is upstream's `QueuedRunsControl`, mounted through the composer's
`queuedRunsControl` slot. Scient's additions live in
`scient/threadQueue/useScientQueueParts.tsx` and enter the upstream file only through
`SCIENT-FORK queue-scient-parts` sections: failed-start Retry,
command errors and the delayed "Queuing…" status. Take
upstream's changes to the rest of the file as they are, including its single Send now action
without reordering; agents still reorder through `scient_queue`.

Scient owns the early-Stop exception in `orchestration-v2/scient-fork/PendingStartInterrupt.ts`
and `PendingStartOwner.ts`. Keep native receipt protection there, with paired
`SCIENT-FORK` mounts in upstream hosts. Local checkpoint preparation observes the
committed Stop directly and releases its scope before declined-start finalization;
native offering and adopted provider work retain their receipt-aware control.
Preserve upstream's effect ordering and transaction/cancellation machinery.
The maintained boundaries are in [the separation map](docs/internals/scient-fork-divergence.md#extracted-owners-and-host-mounts).

Scient's switch planning also runs on ordinary sends, so a project-folder move replaces the
native binding. For providers that negotiate per-thread workspaces in a pooled process,
`ProviderSwitchService.ts` compares the last bound workspace recorded by
`ProviderTurnStartService.ts` in the optional `nativeMetadata.cwd`, not the pooled process's
launch cwd; older records keep the conservative session-cwd fallback. Marked seams in
`ProviderEventIngestor.ts` and `RunExecutionService.ts` apply
`scient-provider/RecordedWorkspace.ts`, so the recorded value wins over an adapter's cached copy
of the same session's row. Detach passes Scient's optional `awaitRelease` (`provider-core`
`ProviderAdapter.ts`), and a marked block in `Adapters/CodexAdapterV2.ts` then waits up to 5
seconds for `thread/closed`, including a close still pending from an earlier idle unsubscribe,
because the next owner may be another app-server process. `ProviderSessionManager.ts` remembers
threads an idle unload released (`idleUnloadedProviderThreads`) so a later handoff detach still
joins that release. Preserve these divergences.

The same change pre-adopts two open upstream fixes in their touched hunks:
[#30647](https://github.com/pingdotgg/t3code/pull/30647)'s detach of the held native thread
(`ProviderSessionManager.ts`, without its per-thread config fixture churn) and
[#33767](https://github.com/pingdotgg/t3code/pull/33767)'s Codex unload delay launch argument and
closing-thread resume retry. When syncing, take upstream's version of those hunks, then reapply
the marked Scient additions inside them: the `awaitRelease` detach argument and
`idleUnloadedProviderThreads` fallback in `ProviderSessionManager.ts`, the release wait in
`CodexAdapterV2.unloadThread`, the `expectedRuntime` release argument, and the linked-environments
test assertions. See [provider lifecycle](docs/internals/scient-providers.md#registry-and-routing).

This is the public ScientFactory-owned T3-derived desktop application. Official
T3 supplies the maintained generic host platform; ScientFactory owns product
policy, identity, scientific behavior, release decisions, and every deliberate
divergence.

- Owned repository: `ScientFactory/scient-desktop`, default branch `main`
- Official upstream: `pingdotgg/t3code`, default branch `main`
- Writable remote: `origin`
- Fetch-only remote: `upstream`, push URL `DISABLED`
- Update mode: `thin-fork-merge`
- Machine state: [upstream-state.json](upstream-state.json)
- Alignment protocol: [T3 upstream alignment protocol](docs/internals/upstream-alignment-protocol.md)
- Bootstrap evidence: [Scient Next D4 bootstrap record](docs/internals/scient-next-d4-bootstrap.md)
- Authoritative migration policy: `Scient/docs/planning/t3-foundation-migration-plan.md`

Scient's public desktop CLI command is `scient`: Settings, the PATH installer,
and root CLI help/version output use this name.
`SCIENT_DESKTOP_IDENTITY.cliCommandName` owns the executable name.
Recovery commands, including parser advice, bind to this installation's absolute
launcher or running executable and entry script; they never guess an npm
package or dispatch an unrelated PATH command. Operational recovery retains
the resolved profile. Linux elevation preserves it through `--base-dir`, and direct Electron
invocations explicitly preserve Node mode. Windows snippets use PowerShell.

Scient-written `t3` launchers and existing owned PATH shortcuts are refreshed
atomically for compatibility, including previous-profile shortcuts; new
installs and startup never add a `t3` PATH shortcut. Settings reports canonical
`installedPath` separately from removable `legacyInstalled` state, so a blocked
canonical installation does not hide legacy removal. Foreign commands, broken
foreign links, and user-managed Windows PATH entries remain untouched. Failed
replacement preparation leaves the previous executable usable.

Preserve the old launcher ownership marker, internal package names, environment
variables, and `scient-next` state paths. Scient profile selection ignores
ambient `T3CODE_HOME` inside the safety envelope, including browser setup and
triage.

On 2026-12-07 the owner had the background service turned on. Scient registers `up`, `status`,
`service`, `update`, `__service-preflight` and T3's `connect` (`up --connect`) under its own
identity: systemd `scient.service`, launchd `com.scientfactory.scient.service`, Task Scheduler
`scient-<domain>-<user>` with `%LOCALAPPDATA%\scient\scient-task.xml`, the `scient-next` home, and
`scient-server-<version>.tgz` from Scient's releases or a policy mirror. T3's `install` and
`uninstall` stay unregistered because Scient ships no standalone CLI. The launcher also passes
`SCIENT_NEXT_HOME`, because Scient's server ignores `T3CODE_HOME`. The service never runs on the
desktop app's Electron: Task Scheduler can't set `ELECTRON_RUN_AS_NODE`, and an AppImage's mount
disappears after the command exits. A desktop-app CLI therefore picks the first `node` on PATH that
satisfies the server's `engines.node` (`BootServiceNodeUnavailableError` otherwise). `service
protect` writes only `90-scient-protect.conf` drop-ins and leaves T3's `90-t3code-protect.conf`
alone. Alignments keep these identities and never touch `t3code` units, T3's drop-ins or `~/.t3`.
Tests: the SCIENT-FORK cases in `cloud/bootService.test.ts` and `cloud/serviceProtection.test.ts`,
`serviceLauncher.scient.test.ts` and `bin.scient.test.ts`.

The D4 bootstrap integration base was
`a2ca89aa10f13a2222e08afd98c66285121d5ba2`, selected from freshly fetched
official `main` only after its untouched baseline passed. That historical
revision remains literal ancestry of owned `main`; it is not merely a reviewed
or observed tip.

The preceding alignment is [Scient PR #420](https://github.com/ScientFactory/scient-desktop/pull/420),
recorded in [the 2026-09-30 receipt](docs/internals/2026-09-30-upstream-sync-35be904f2f.md)
and `upstream-state.json`. It integrates all 20 official commits after
`d2c9281b8112dc3b2991642c4bdb985e4b08b9bb` through
`35be904f2fc40aa6d7a42778b6895e8274f3097f`, onto owned base
`136ab8ad104b92f100a6ccd8fac1e6ee0c884102`. The upstream merge
`efacdaf575f2cd3d65068d8e4e78a2ffb2b16578` preserves that exact official target
as its second parent. Owned-main catch-up merge
`14fb2478174667b49afaf6d7405526ed897d0c16` incorporates owned main
`e0efa3fa4346ea6b7c88c93b25b4638cea715fe4` without changing the official target.
The receipt separately records the original qualification and the 2026-10-01
catch-up checks and the Compute/conversation workspaces' explicit use of the existing root
test configuration; fresh hosted CI remains required. The [preceding alignment](docs/internals/2026-09-29-upstream-sync-d2c9281b8.md)
remains literal ancestry.

The range brings Codex 0.159 protocol support, Pro Max/Ultrafast capability
handling, OpenCode credential-grouped usage, Grok crash recovery, workspace-root
links, agent-question rows, pull-request navigation/layout fixes, and Vite+ 1.0.
Upstream ChatGPT subscription-sharing machinery is retained but dormant behind
Scient's tested activation boundaries. Native Codex authentication and Scient's
existing managed CLI lifecycle remain active. The receipt records composition,
backend and client review, complete passing qualification, and the isolated native
visual review. No protected release, cloud, telemetry, or publication boundary is
activated.

The preceding alignment is [Scient PR #428](https://github.com/ScientFactory/scient-desktop/pull/428),
recorded in [the 2026-10-01 receipt](docs/internals/2026-10-01-upstream-sync-5cc99e1c23.md)
and `upstream-state.json`. It integrates the next 20 first-parent official commits
through `5cc99e1c23980d7995a13c47f969b47cb68ed1be` onto owned base
`3b3c0b882e98f8df73544d68849f8101d0aecc18`. Upstream merge
`b6444f75637c8587f3c14b2b6a3cfb11daf750d0` retains that exact target as its second
parent. Owned-main catch-up merge `8934fe7cd8e568b09d839d8c9bb3ea0b5c84dcc9`
incorporates `22a3bcf6d9aec5489a9c0c00eac544b9ccfb2ed3` without advancing the
official target. The range adds scratch conversations, session restart, Claude
compact/subagent fixes, accessible suggestions, theme and hotkey fixes, and
agent-driven browser downloads. The receipt separates original qualification,
later static checks, and the owner's visual/manual acceptance. Create-from-name
and the deferred publication changes remain off.

The alignment after that one is recorded in
[the 2026-10-02 receipt](docs/internals/2026-10-02-upstream-sync-a3abb52660.md) and
`upstream-state.json`. It integrates 15 first-parent official commits through
`a3abb5266080c15b2a675d7f92b517b567c427e2` onto owned base
`299a8f8f7273fc06d1b99781dd8912dc21d6ad52`. Upstream merge
`10007bd9b3c531104a516b31f8339cdc72220a56` retains that exact target as its second
parent. The range is dominated by the Expo SDK 58 and React Native 0.88.0-rc.3
mobile upgrade, plus a cloned-project favicon fix, per-thread alert stacking, an
Android subscription widget, and an eas-cli pin.

**`expo-modules-core@58.0.9` removes every `@synchronized` block from its iOS
tree** — the count falls from 6 on `57.0.14` to 0. The repository's own
ThreadSanitizer regression harnesses, which compile the permissions registry and
notification centre straight out of the installed package, catch the resulting
races on `-[__NSDictionaryM setObject:forKey:]`. Hosted CI stays green because both
tests are `skipIf(platform !== "darwin")`, so this is a macOS-checkout failure
rather than a pipeline failure. This was the qualification gap at that historical boundary; the later V2 alignment below records the restored locks and passing native harnesses.

The alignment after that one is recorded in
[the 2026-10-02 receipt](docs/internals/2026-10-02-upstream-sync-54084ae1e6.md) and
`upstream-state.json`. It integrates 12 first-parent official commits through
`54084ae1e6c32809db040e4fa571c80fdf2d8ae4` onto owned base
`af07bfc0bd1838e9f2e569cde6e3263e49951225`. Upstream merge
`0b0fba47a69b381bbbdf4f7061e69ec952749de6` retains that exact target as its second
parent. Its overlap with the previous alignment is zero files.

`54084ae1e6` is upstream's repair for the Expo SDK 58 upgrade: it moves `expo`,
`expo-widgets`, `expo-sharing`, `expo-audio`, `expo-blur`, `@expo/cli`,
`expo-updates`, and others within SDK 58 and updates the patch map keys with them.
The Android subscription widget and the iOS Live Activity that 0.6.21 listed as
adopted were not working on 58.0.0. Mobile publication stayed held, so no public
build carried that breakage. The `expo-modules-core` thread-safety regression
above was untouched by that range. The later V2 alignment records its qualified repair.

The Orchestration V2 alignment is recorded in
[its receipt](docs/internals/t3-upstream-sync-20261003-ca7df394ed.md) and
`upstream-state.json` ([Scient PR #466](https://github.com/ScientFactory/scient-desktop/pull/466)).
It integrates 15 first-parent official commits through
`ca7df394ed8151fa77f856beefa90bc60a785d60` onto owned base
`ad215fd9157e86252a2ee1187e746b65c8b003be`. Upstream merge
`b8fbae4ffa84414b02461cf42a0afa4b10a03fcc` retains that exact target as its second
parent. The qualified tree was first proposed in #465, whose history the provenance
check rejects; it is republished unchanged on checkable history, and the original
lanes remain at tag `archive/v2-alignment-lanes-20261006`.

The alignment restores the permissions-registry synchronization at
`expo-modules-core@58.0.11` and preserves pending notification responses at
`expo-notifications@58.0.11`. Both packages are overridden to those exact versions
so a fresh resolution cannot pick a newer release and silently drop the patches.
Its updated harness compiles the installed manager and its actual Mutex backport
against the upgraded notification protocol. The native ThreadSanitizer,
reentrant-callback, registration-during-delivery and replay checks pass. Mobile
publication remains held.

Two Scient compositions matter here. Upstream's beta Working shelf folds working
and monitoring threads out of the inbox, but Scient's sidebar has two mutually
exclusive layouts, `status` and `sections`, and the Sections view replaces the
Status layout entirely. The shelf therefore lives only in the Status layout, and
the Sections view receives the complete inbox in normal order so the toggle can
neither hide nor reorder a thread inside a section. The shelf setting still
decodes to `false`, so the beta is opt-in. Separately, upstream's mobile update
documentation was removed from user Help; the mobile hold it recorded is now part of
[Mobile release](docs/operations/mobile-release.md).

The preceding qualified alignment is recorded in
[the 2026-10-08 receipt](docs/internals/t3-upstream-sync-20261008-468ade3049.md) ([Scient PR #472](https://github.com/ScientFactory/scient-desktop/pull/472)).
It receives 366 first-parent official commits through
`468ade30495c450ae4e731483187f77bc3c5e42b` onto owned base
`c8ec17b2a03ed567c5cbda21e01df158a55af55c`. Literal merge
`e434651620b6ad9e5a9b9c610199e0820fd3268f` retains that exact official target;
`6c51d1e2f74bac676cb033b344d8caaa75814f47` preserves the later owned-main catch-up.
Native Effect/RPC, scopes, MCP Apps and provider metadata compose with Scient's
policy, workspace and scientific owners. The receipt distinguishes complete local
qualification, independent reviews, actual-app approval and hosted delivery,
including retained publication holds and measured enforcement debt.

The preceding qualified alignment is recorded in
[the b24f0fbba0 receipt](docs/internals/t3-upstream-sync-20261008-b24f0fbba0.md)
([Scient PR #473](https://github.com/ScientFactory/scient-desktop/pull/473)).
It receives all 27 subsequent first-parent official
commits through `b24f0fbba09d8623c896081b4ff70aa7190c8fda` onto owned base
`3498143f7221634d9dd6b38e95f84839dc4d2bfe`. Literal merge
`71015aa7484971d7c84101b2294c88988bee2203` retains both as exact parents.
Server responsiveness, rich composition, diff search, current-title references,
Browser continuation and provider maintenance compose with Scient ownership.
Snapshot indexes append as migration 064; existing migration identities, the
Approvability guard and privacy-link withholding remain. The receipt records
two independent source reviews, complete local qualification, actual-app visual
evidence and the remaining hosted/platform boundaries.

The preceding locally qualified alignment is recorded in
[the 2a93885bac receipt](docs/internals/t3-upstream-sync-20261008-2a93885bac.md)
([Scient PR #487](https://github.com/ScientFactory/scient-desktop/pull/487)).
It receives all 63 subsequent first-parent official commits through
`2a93885bac5798a79d55069a0b5dc3e53c6176bc` onto owned base
`565b3bd15cbb7660250e53b2421915d2f6bdebc5`. Literal merge
`e0a46f2d5ace0b33fa4a8f714917f029f577db23` retains both as exact parents;
`ae3f8171fc548a9cb28d43dafba227279f6ddc52` and
`458b041da22fb1985b461196f78530e8dc30c153` preserve the earlier owned-main catch-ups.
`b75327a4359cfdb999ab6e0430bdf7af2c984363` additionally retains main
`91b9b7cb3f2ca0e777436fdca5a913addcb21ab0`: fork-by-reference history composes
with Find, paging, source deletion, inert inherited authority and truthful fork landing.
Conversation Find, compact-before-send, quotations, native Pi continuations,
bounded snapshots, Usage and client performance compose with Scient ownership.
Optional Muse remains disabled by default and system-installed; Scient lifecycle,
frozen history, managed runtime, privacy and publication boundaries remain.
The receipt separates complete local qualification with exact affected-scope reuse,
independent review and bounded stress from hosted CI and the user's visual acceptance.

Since that receipt, Muse lifecycle policy composes through
`apps/server/src/provider/MuseDriverComposition.ts`. Preserve the optional runtime
hook in `packages/provider-muse/src/server/driver.ts`, the generic package default
and the sole upstream MSP implementation. Private runtime, catalog and native
account policy belong in `scient/providerLifecycle`, not the protocol package.
The SDK's optional shutdown notification lets native qualification remove its
private home only after confirmed close, including initialization failure.
The shared auth completion contract distinguishes unverified native credential
writes from authentication. Muse stays disabled by default; see [provider lifecycle architecture](docs/internals/provider-lifecycle.md).

The previous locally qualified alignment through `bd2346eda2e2c380d1844869c7fd16c279d2190f`
is recorded in [the 2026-10-09 receipt](docs/internals/t3-upstream-sync-20261009-ec80933ac8.md)
([Scient PR #498](https://github.com/ScientFactory/scient-desktop/pull/498)).
It receives 160 official first-parent commits: the original 43 plus the
117-commit extension. It adopts canonical Effect 4 services, shared provider
and source-control packages, ModelCatalog and scoped MCP sessions while
preserving Scient's instruction, tool, fork, queue and lifecycle ownership.
Provider Settings retains visible built-in default slots even when disabled or
unconfigured; showing a row does not enable, install or persist an instance.
The receipt records complete aggregate local test qualification, static/build
checks, affected follow-up qualification, independent source review and explicit
native/platform limits.
Literal extension merge `de4f75bb7267e9bb0cbfcc5cc8ce8b2c8675222c` retains the
exact official target. Owned-main catch-up `71b1799a9db1feb1a8f102b5f528314e32230ca2`
retains main `397befbdaab86d5798c840168a398d653e96f081`, including transactional
legacy-source reconciliation and isolated Stable/Beta release channels.
The original 43-commit callback-composition tradeoff remains the maintainer's
bounded 2026-10-10 exception, documented with paired Scient comments at its
application seams. No publication authority or general extraction-line waiver
is added. The development candidate is held stopped until requested for app
acceptance; hosted CI qualifies the pushed revision separately.

The prior locally qualified alignment through `74dfbb697235b0db87355d3f8575dc2ba45dddf7`
is recorded in [the 2026-10-11 receipt](docs/internals/t3-upstream-sync-20261011-74dfbb6972.md)
([Scient PR #513](https://github.com/ScientFactory/scient-desktop/pull/513)).
It receives all 54 official first-parent commits after the previous boundary.
Literal merge `274000eb4a28df36ba2af097075bf5c215641e7f` has the exact PR #498
head `298c0c03053d71eeec72a37943196c877f3b326b` as its first parent and the
official target as its second parent. The source-control host migration,
Claude/Pi/OpenCode lifecycle and credential changes, authorization, bounded
queue/history, attachment metadata and preview/layout changes compose with
Scient's owned policies and scientific surfaces. No publication boundary is
activated. The receipt separates complete local tests, real native stress,
independent source review and final isolated desktop visual/interaction checks
from hosted CI, optional platform/account skips and the user's approval.
The isolated review candidate remains open for user acceptance; the layer
requires separate merge approval and does not alter its parent PR's policy.

The local alignment through `f23d0084b6e023ffb1af9e332d8666affc99d542`
is recorded in [the 2026-10-12 receipt](docs/internals/t3-upstream-sync-20261012-f23d0084b6.md)
([Scient PR #530](https://github.com/ScientFactory/scient-desktop/pull/530)).
It retains all 72 ordinary official commits through literal merge
`de8482724fa062fbea7daa4549cd70dc9e665b85`, whose exact second parent is the
frozen official target. The initial owned-main catch-up retains `f8babe1313`;
the later separate catch-up `43779ee83b358cb929e32cafa1a3e53f7eb147cd` retains
landed owned main `887e363db1eae11ca7d1566a48bd5c6c71d17f8f`, including the
reviewed model-account overlay repair. Neither catch-up changes the official boundary.
Scient provider instances/defaults, scoped guidance, native ownership and queue
holds, immutable migration identities, scientific surfaces and publication
controls compose with the incoming host behavior. The receipt distinguishes the
passing canonical local gate and physical native/platform checks from blocked
mobile UI, account/platform exclusions, hosted CI and the user's acceptance.
External PR #521 checks supplement qualification without importing its source
or ancestry; no alignment-speed gain is asserted. The owner approved the bounded
visual review and requested the installer-review candidate's shutdown; its owned
service, processes and ports were confirmed stopped. Merge and auto-merge are
owner-authorized through the required GitHub queue; release remains separate.

The local alignment through
`b03534fa7b847e8403322e416189c6293e6846e0` is recorded in
[the 2026-10-13 receipt](docs/internals/t3-upstream-sync-20261013-b03534fa7b.md)
([Scient PR #534](https://github.com/ScientFactory/scient-desktop/pull/534)).
Literal merge `3846a7fd443e0fc53d8ba520e7a82748cffcc67d` retains the exact
official target as second parent and all 99 ordinary donor commits. Separate
owned-main catch-ups retain the preceding alignment, Stop/queue owners and
landed early-check tooling, history/native-helper, provider lifecycle and
fork reliability owners through `ad35cc25320e`; none changes the official merge.
Narrow Scient owners preserve credential policy, native authority, provider
instances, scientific readers, immutable migrations and publication holds.
The complete local gate and subsequent affected qualification passed; the receipt
separates native desktop interaction, automated mobile checks, the owner's
desktop acceptance and deferred mobile visual review from exact-head hosted CI,
merge-group checks and actual delivery. No full-suite or end-to-end speedup is
asserted. The isolated development candidate was verified stopped; release
remains separate authorization.

The alignment through
`85272eeeae53c5baa1cba1a36d84bbec81a3a0b5` is recorded in
[the 2026-10-14 receipt](docs/internals/t3-upstream-sync-20261014-85272eeeae.md)
([Scient PR #559](https://github.com/ScientFactory/scient-desktop/pull/559)).
Literal merge `62d67b9db546917f452b5e1b67bfa9587260aa35` has exact owned base
`f1f2c0a214314c0a4ae2506a9a43ce28b749cfaa` and the frozen official target as
parents, retaining all 49 ordinary donor commits. Clean overlaps and untouched
Scient consumers were included in independent review. Narrow owners preserve
native Stop and queue authority, provider-instance identity and scoped guidance,
immutable migrations/attachments, scientific readers and publication holds.
Strict migration-ledger policy now has one marked Scient owner before execution;
reader footer metrics and StrictMode cleanup use the existing reader scheduler.
The receipt separates passing exact-head hosted qualification, local native Pi
and macOS checks, representative iOS interaction and remaining platform/live-flow
exclusions from the owner's pending visual acceptance and eventual delivery.
Hosted CI replaces duplicate covered local checks only under the owner's explicit
instruction for this pass; general qualification policy is unchanged. No cold
full-suite or end-to-end alignment speedup is asserted. Release remains separate.

The alignment through
`7ac952c630ef8a60d14ca8f6a0c7adce33db4bae` (`v0.0.46-nightly.20261014.3118`) is
recorded in [the 2026-10-14 receipt](docs/internals/t3-upstream-sync-20261014-7ac952c630.md)
([Scient PR #572](https://github.com/ScientFactory/scient-desktop/pull/572)).
Literal merge `d1db50fa986e888fc14cfbd18b86550eb403cfd7` has exact owned base
`9fad4fb8903e284d324169ab366a26e7f9f292c0` and the frozen official target as
parents, retaining all 89 ordinary donor commits. Scient keeps full SQLite
durability around upstream's reader and checkpoint workers, checks Windows
legacy database owners by process creation time, keeps archived and queued
work out of storage cleanup, and routes text-generation fallback by provider
instance. Release remains separate.

The alignment through
`a7025639c0e16aad3081106c935bf3025f601a1e` is recorded in
[the 2026-10-16 receipt](docs/internals/t3-upstream-sync-20261016-86f4a74c5d.md)
([Scient PR #574](https://github.com/ScientFactory/scient-desktop/pull/574)), which
first integrated through `86f4a74c5d789f2b4973616775a6adf19525bf4d` (literal merge
`36f81155864a8dec205da90b94f25fc205066360`, 86 donor commits) and was extended by
literal merge `0ebeec9e509336fc22bb107148dbecf64d9e9163`, whose parents are the
#574 head `e983657a24a7e75db5920dd1ce8950d1b028ec19` and the frozen official
target, retaining all 176 further donor commits. Scient keeps its labels, product
name and Stable/Beta channels, its publication workflows and CI structure, archived
and queued work out of settled-worktree cleanup, mode authority across steering,
write authority capped by the thread's current modes as upstream does (the extra cap by
a run's captured modes was removed on 2026-12-02; see
[Agent access](#agent-access)), and older clients' pull-request
views by gating branch deletion until clients decode actions forward-compatibly.
Release remains separate.

The previous alignment through
`d8e9fd267e26b7680f035edc0b40db09d2685dbb` is recorded in
[the 2026-10-19 receipt](docs/internals/t3-upstream-sync-20261019-d8e9fd267e.md)
([Scient PR #593](https://github.com/ScientFactory/scient-desktop/pull/593)).
Literal merge `e0e4158af17cacba28c2abc9e39457b194a964c8` has exact owned base
`2be0d794d09273a338aeaad74eae7fa733d6bf97` and the frozen official target as
parents, retaining all 575 donor commits. Every web file, and now mobile, compiles
with the React Compiler, and web React tests run in headless Chromium. Scient keeps
its read-acknowledgement policy, its revert dialog, the original database (which
`doctor` never offers to delete), the V1 tables its history import reads, full
SQLite durability and Scient-only update repositories; upstream's workspace write
authorization also covers Scient's own file writes. Release remains separate.

The previous alignment through
`f34ba437a5dec23a205ef5f670f7b10439ae98eb` is recorded in
[the 2026-10-19 receipt](docs/internals/t3-upstream-sync-20261019-f34ba437a5.md)
([Scient PR #607](https://github.com/ScientFactory/scient-desktop/pull/607)).
Literal merge `9ef3f49f0de3d380389e2e26d0ff9753ef37ff11` has exact owned base
`129f4af07bc3b78cab506086fcad0c5f12d7105f` and the frozen official target as
parents, retaining all 84 donor commits. Owned-main catch-up
`667f48d7916020076ac97190ef84748566aaf06a` includes
`7d6bd586a47220c44c880077fb64cf47e8fa9a78`; owned-main catch-up
`a0e936c50f2dfebe362a2fa3707aaecac1399797` includes
`17f7bfb2f47a4622f627b34d378bc33c1f43eb01`. Native V2 remains the queue and
execution owner; current Stop matching and native-child readiness compose through
existing Scient policies. Workspace/environment PDFs retain Scient's local
reader, while attachment previews and browser tabs remain separate contexts.
Scient's HTML-print export rejects a browser PDF fallback before printing or
publishing it, and workspace image refresh reaches both inline and Scient-card
renderers. SQLite durability, immutable migration history, analytics consent and
allowlists, and cloud/mobile/publication holds remain. Release remains separate.

The current committed alignment through
`ff787d1fedbdee3a9a6ffdf13bff893941e2c8b0` is recorded in
[the 2027-01-02 alignment receipt](docs/internals/t3-upstream-sync-20270102-ff787d1fedb.md), Scient PR #1805.
Literal merge `02cb9dc8068851e8617a797fbfe3680b415feb23` retains the 200 official commits after
`9ed15ebc47d` from owned base `4a2b6af92bfa5583c3ad98a073e1247325496591`.

The 2027-01-01 alignment through
`9ed15ebc47d9f639541004bb7aa436b7636d6439` is recorded in
[the 2027-01-01 alignment receipt](docs/internals/t3-upstream-sync-20270101-9ed15ebc47d.md), Scient PR #1786.
Literal merge `174ec32e24a6cf9659b621b1e83a36bcfa70c035` retains the 48 official commits after
`26d5ea2a22f` from owned base `609079f0947c831049264d4a743d74262627863b`.

The earlier 2027-01-01 alignment through
`26d5ea2a22f85bd075277026674b160f214838b5` is recorded in
[the 2027-01-01 alignment receipt](docs/internals/t3-upstream-sync-20270101-26d5ea2a22f.md), Scient PR #1780.
Literal merge `70e8b866aa8951de3a2d88ac819277ebc1348271` retains the 304 official commits after
`fef5e73d540` from owned base `f7711ac1a5ecca5377d644388278b01f6a4fdc96`.

The 2026-12-31 alignment through
`fef5e73d5402b74b3132d34131c6020e51ccf5ad` is recorded in
[the 2026-12-31 alignment receipt](docs/internals/t3-upstream-sync-20261231-fef5e73d540.md), Scient PR #1768.
Literal merge `fa4e15b09bfe7d5978ecbb707b2cdff61f553f40` retains the 257 official commits after
`b5bd152def9` from owned base `39f360105c7c31575eab5cdb04ababdad7078abd`.

The 2026-12-30 alignment through
`b5bd152def9492fca495f3869467b7ff9db4fca1` is recorded in
[the 2026-12-30 alignment receipt](docs/internals/t3-upstream-sync-20261230-b5bd152def9.md), Scient PR #1740.
Literal merge `cec4a404d76e32018cfd75c059c143af11d1b90d` retains the 322 official commits after
`e90402d94a6` from owned base `ba88ffb05744fecadec2b3aaab3248c9816d1955`.

The 2026-12-29 alignment through
`e90402d94a61df5e6acc55b696880f258803380a` is recorded in
[the 2026-12-29 alignment receipt](docs/internals/t3-upstream-sync-20261229-ff429606325.md), Scient PR #1717.
Literal merges `b3675be78571422a08f3aac974c22b88b243f4e6` and
`696f529968e0c41e1105f03d8a23b415d4ae918c` retain all 276 official commits after
`e997bff3967` from owned base `1ea0760230331321a6a94f86165ef550648d6a02`.
Merge `6409f675e24` brings owned main through `a05342945cc` into the alignment.
The delivery job key and shorter retention from T3 #67629 have a separate rollout review.

The previous committed alignment through
`e997bff3967abd43c18c7dc85274932c00d932f2` is recorded in
[the 2026-12-28 e997bff3967 receipt](docs/internals/t3-upstream-sync-20261228-e997bff3967.md), Scient PR #1695.
Literal merge `7e63bb38ac62bc5e48f93c13335d3113fdaffd0d` retains the 236 official commits after
`f803310c407` from owned base `48f87c53c3eda37dbf1f8942ec82f18bf7519358`.
T3 migrations 189 and 190 use Scient slots 200 and 201. The PDF changes run in
Scient's reader. The external MCP gateway stays off under Decision A.

The previous committed alignment through
`f803310c407e20ef08ce90a3bec1f71f7edeadb9` is recorded in
[the 2026-12-27 f803310c407 receipt](docs/internals/t3-upstream-sync-20261227-f803310c407.md), Scient PR #1677.
Literal merge `5d204ce460960d24996cf54a6236d4dfaef853d8` retains the 258 official commits after
`89559876e06` from owned base `e3e291058c090945365a2b11b844172cb3170f2d`.
T3's migrations 186–188 are 196–198 here. Migration 199 indexes rooms with guest
invitations. The MCP gateway stays off under Decision A.

The previous committed alignment through
`89559876e06f3337036d60095b4a1de5dc2775e9` is recorded in
[the 2026-12-26 89559876e06 receipt](docs/internals/t3-upstream-sync-20261226-89559876e06.md), Scient PR #1668.
Literal merge `7b6d448eca72843d5f5bb4507e902f0edfff52a5` retains the 287 official commits after
`fac3d473ed6` from owned base `e773d41617d47249e8ebfa5d76f2ad4a1a239b56`.
T3's migrations 183–185 are 193–195 here. The MCP gateway stays off under Decision A.

The previous committed alignment through
`fac3d473ed6b5ae6ec8ae4960838fdfbffe8cdbc` is recorded in
[the 2026-12-25 fac3d473ed6 receipt](docs/internals/t3-upstream-sync-20261225-fac3d473ed6.md), Scient PR #1658.
Literal merge `8bd5db4fb1bc7cbd7e08bd9c1d649c7d0f7cf1db` retains the 205 official commits after
`07972e48198` from owned base `70717f682bee79bc4ea0ce7c055cef51522152ee`.
T3's migration 182 is 192 here. The MCP gateway stays off under Decision A.

The previous committed alignment through
`07972e481983581b43f4036485981a8e95c46e80` is recorded in
[the 2026-12-24 07972e48198 receipt](docs/internals/t3-upstream-sync-20261224-07972e48198.md), Scient PR #1634.
Literal merge `7733362bcaf620a977ec7fdf4c2ac1a68e325eae` retains the 285 official commits after
`56f3548f94f` from owned base `0a7e7ae2694727b9a79caf54e5cfbe267eb1ddf6`.
T3's migrations 180 and 181 are 190 and 191 here. The MCP gateway stays off under Decision A.

The previous committed alignment through
`56f3548f94f4a778788d3d99eefe83f340db9295` is recorded in
[the 2026-12-23 56f3548f94f receipt](docs/internals/t3-upstream-sync-20261223-56f3548f94f.md), Scient PR #1594.
Literal merge `9ae13e96f6eb18d0bbb533ad74e730c4f4e9cc3e` retains the 213 official commits after
`22589b5c392` from owned base `789826286cb3f2a65bd354a4cec3e60e5ea6ff51`.
T3's migration 179 is 189 here. T3's setting that deletes old tool calls is not offered.

The previous committed alignment through
`22589b5c3920f0b10d138189f71d10343361aee2` is recorded in
[the 2026-12-22 22589b5c392 receipt](docs/internals/t3-upstream-sync-20261222-22589b5c392.md), Scient PR #1591.
Literal merge `24db5314f7cdb8e46573ddf83290df4d2922fc40` retains the 175 official commits after
`cdaa4e3e17b` from owned base `bb8e73436f8a0bb2c7439ec8a44dd093bce92d50`.
T3's migrations 174–178 are 184–188 here. T3's telemetry tiers are not offered.

The previous committed alignment through
`cdaa4e3e17b140302b4ce2b8220ddcecb27c945e` is recorded in
[the 2026-12-22 cdaa4e3e17b receipt](docs/internals/t3-upstream-sync-20261222-cdaa4e3e17b.md), Scient PR #1577.
Literal merge `c4054d5e8bd78394c90df31a24dcc5cefa562c91` retains the 154 official commits after
`e5bd73d9ffe` from owned base `11c8c32dc650804bfe94b2f8e72f5ea3b0158953`.
No server migration arrived in this range.

The previous committed alignment through
`e5bd73d9ffe68ee834280090a7934c1bffb92609` is recorded in
[the 2026-12-21 e5bd73d9ffe receipt](docs/internals/t3-upstream-sync-20261221-e5bd73d9ffe.md), Scient PR #1574.
Literal merge `49b2607522329782ac47907b620f6fde0a49686e` retains the 284 official commits after
`aa893fc2cc3` from owned base `37e752ead3c052a985578e543abac3a207566376`.
No server migration arrived in this range.

The previous committed alignment through
`aa893fc2cc3603255e26c1dc2948b5fcc978c47b` is recorded in
[the 2026-12-21 aa893fc2cc3 receipt](docs/internals/t3-upstream-sync-20261221-aa893fc2cc3.md), Scient PR #1566.
Literal merge `49c4791c8e23b165716a2f2eb6b7159140e00c0e` retains the 473 official commits after
`d713ef6f180` from owned base `3a715ea6809dbafbf5e9a3a3d9aff6df9cb5bd9d`.
T3's migrations 170–173 are 180–183 here. The service update deadline check uses migration 145.

The previous committed alignment through
`d713ef6f1804eb46abe4249b7992449b4c3bd8a8` is recorded in
[the 2026-12-20 d713ef6f180 receipt](docs/internals/t3-upstream-sync-20261220-d713ef6f180.md), Scient PR #1549.
Literal merge `aee47b244054d76576245198c24c7c721ce48a4d` retains the 378 official commits after
`f887baaea9d` from owned base `1e15fd88ae070f1f6d0bc92428d6f6f805e6894b`.
T3's migrations 165–169 are 175–179 here. Agent feedback stays off.

The previous committed alignment through
`f887baaea9d1d1b05dafc788e8058f692e05e3b6` is recorded in
[the 2026-12-19 f887baaea9d receipt](docs/internals/t3-upstream-sync-20261219-f887baaea9d.md), Scient PR #1541.
Literal merge `b461a8ad3836dcc8ed2ab095243dcc90d1124811` retains the 339 official commits after
`379b2c99e45` from owned base `54e6ed7f43212693189c6808289c0f0df2725ba4`.
T3's migrations 162–164 are 172–174 here. T3's WSL-only CLI command was held off until #1540 made
it install `scient`, and its per-version update retry limit is recorded but not enforced (#1539).

The previous committed alignment through
`379b2c99e457084c4ebec8c16f6019bd4f523009` is recorded in
[the 2026-12-18 379b2c99e45 receipt](docs/internals/t3-upstream-sync-20261218-379b2c99e45.md), Scient PR #1483.
Literal merge `088d75f195a0fd8515e3bd50df26087693a11a5a` retains the 492 official commits after
`51c6141ec4c` from owned base `3e26d29849949df68912fd7e3e16f8a951f7a5b9`.
T3's migrations 151–161 are 160–170 here. Scient's relay keeps unsealed Alchemy state until an AWS
account exists for T3's KMS state key.

The previous committed alignment through
`51c6141ec4cea07d399ae36befd7e3f4fb0b8e1d` is recorded in
[the 2026-12-17 51c6141ec4c receipt](docs/internals/t3-upstream-sync-20261217-51c6141ec4c.md), Scient PR #1467.
Literal merge `5bba8b21cad590cb58f9b39d7f6cf8f693f6f692` retains the 419 official commits after
`e783df705d0` from owned base `d4d6708e321f1ca8d2b71b0ac6dc4797218414e5`.
T3's lazy provider wrappers carry Scient's MCP session, podcast and pooled-workspace capabilities
only when stated, so Scient's driver wrappers state them. T3's migration 150 is 159 here.

The previous committed alignment through
`e783df705d01577366c19e6bb2743c1386b07261` is recorded in
[the 2026-12-16 e783df705d0 receipt](docs/internals/t3-upstream-sync-20261216-e783df705d0.md), Scient PR #1437.
Literal merge `eadfb3f3016564e82c63e18e0bf650bb50112775` retains the 293 official commits after
`ba20e03593a` from owned base `b5a1a65a8736ff04cce1bf258bf6643d58445166`.
Keep Scient's fork and import ownership rules in both maintenance paths and carry hidden
side-chat ancestry through switches and promotion. T3's widget migrations are 157 and 158 here.

The previous committed alignment through
`ba20e03593aacdeedf79df00619551dfe682c8bf` is recorded in
[the 2026-12-15 ba20e03593a receipt](docs/internals/t3-upstream-sync-20261215-ba20e03593a.md), Scient PR #1422.
Literal merge `fd39fc29d826a8c3eac9ecea11b7e5867e8fd017` retains the 111 official commits after
`ebd704cacd7` from owned base `445ff18532c9b291f7b17f7f878a96978e192fba`.
It adds opt-in provider updates, project-scoped Codex tool approvals, staged service
updates and a read/unread shortcut. Scient retains its workspace save and installer handoff.

The previous committed alignment through
`ebd704cacd718e79e4d211eab29fa52c63daa8ce` is recorded in
[the 2026-12-15 ebd704cacd7 receipt](docs/internals/t3-upstream-sync-20261215-ebd704cacd7.md), Scient PR #1414.
Literal merge `0d1c9ff27a9f0fc4da0ab71ac1a36548298aa2e2` retains the 59 official commits after
`5fd5923c171` from owned base `b9155cfbca6a3f852a010cc75f8faacb82015840`.
It takes T3's General Translation upgrade, which drops the synchronous message resolver, so
Scient's own code resolves text through `useMessages()`, `getMessages()` or a caller's resolver.
Scient's macOS service already runs a fixed program, so T3's launcher copy stays off.

The previous committed alignment through
`5fd5923c17174c512015a176ae418831e3bfdbc3` is recorded in
[the 2026-12-15 5fd5923c171 receipt](docs/internals/t3-upstream-sync-20261215-5fd5923c171.md), Scient PR #1408.
Literal merge `7a4a148326d9ac1b9137fc14ea21f579e223e7aa` retains the 200 official commits after
`cf49ef199fa` from owned base `54f6da3ede43b78fe6674b8a6bb311d5520c0e2c`.
It adds opening threads at the last message, thread group icons and colors, a separate
"waiting on you" list and steer-or-start scheduled tasks, and takes T3's revert of per-account
quotas. Scient keeps Ctrl+Tab for side-panel tabs and queues pinned or mode-changing scheduled
steers.

The previous committed alignment through
`cf49ef199fad16c35ae0d4db3b05311ba616f1fe` is recorded in
[the 2026-12-14 cf49ef199fa receipt](docs/internals/t3-upstream-sync-20261214-cf49ef199fa.md), Scient PR #1385.
Literal merge `a3a25677d7e43e23f072deff87b4ce03cd0e6757` retains the 163 official commits after
`226bcfcacca` from owned base `668798a3d7b4694bf68ee11b4f524da3a348611f`.
It adds recording attachments, per-account usage and quiet scheduled checks while preserving
Scient's voice choices, background tasks and sidebar sections.

The previous committed alignment through
`226bcfcacca7668105054ccbc19e3124372cb097` is recorded in
[the 2026-12-14 receipt](docs/internals/t3-upstream-sync-20261214-226bcfcacca.md), Scient PR #1384.
Literal merge `1c85c642c6c86e396f27580899217aeeee4c0d87` retains the 199 official commits after
`807bfad2907` from owned base `61f80428bee79185da9365d20a94948f9f5f1579`.
It adds archive search, groups usage by provider and batches progress writes while preserving fork history.

The previous committed alignment through
`807bfad2907755452ed62589abd4fc84b98593b0` is recorded in
[the 2026-12-13 807bfad2907 receipt](docs/internals/t3-upstream-sync-20261213-807bfad2907.md), Scient PR #1360.
Literal merge `21c52f8804ffc807dc4e58ce6ceb0df735c8ea2e` retains the 98 official commits after
`335a33ed708` from owned base `6bb3c0d2abf7567d0f23cca4d1fdc94ed28a88b0`.
It unblocks threads after failed or stopped runs, repairs the database only on the requested restart and fixes right-to-left names.

The previous committed alignment through
`335a33ed7086f15259c96f9160feefe06ae2af14` is recorded in
[the 2026-12-13 receipt](docs/internals/t3-upstream-sync-20261213-335a33ed708.md), Scient PR #1353.
Literal merge `e824865bf874e1caee2196ad29a207aaab3f0e4d` retains the 146 official commits after
`7f400a70bd2` from owned base `8970e2d9b8809f0270284de48089674401689e89`.
It checks database compatibility before writes, recovers interrupted steers and groups mobile threads.

The previous committed alignment through
`7f400a70bd29b430b6170047a4bbbb67192d9293` is recorded in
[the 2026-12-12 7f400a70bd2 receipt](docs/internals/t3-upstream-sync-20261212-7f400a70bd2.md), Scient PR #1339.
Literal merge `a0cdbaa776323d3c731b85e68590e14c4db793cf` retains the 139 official commits after
`90e275a07a0` from owned base `2c08a3d83e96987fd69d288a2b94f789b6befff9`.
It adds panels in thread windows, image sizing controls and rollback points after failed runs.

The previous committed alignment through
`90e275a07a0a19b55e5340ef1e17333d08b59e3e` is recorded in
[the 2026-12-12 90e275a07a0 receipt](docs/internals/t3-upstream-sync-20261212-90e275a07a0.md), Scient PR #1326.
Literal merge `5d5ae15c72b2426c15558b140003d63621612dec` retains the 23 official commits after
`02860cd9754` from owned base `d68c43deaeb03daf06a1da8b33eed06051ce3ae9`.
It adds opt-in background compaction, terminal search and saved changes-panel scope.

The previous committed alignment through
`02860cd9754da941d55bad6a694a1d845a56feaf` is recorded in
[the 2026-12-12 receipt](docs/internals/t3-upstream-sync-20261212-02860cd9754.md), Scient PR #1323.
Literal merge `6756bbc13f7c9b2256f2a113cde55ae86ccd64bb` retains 132 official commits after
`684a53a795f` from owned base `c65ca226c15141cf92fe66ccf415d4e1098fb3e1`.
Literal merge `15a299ec5ea8af9a09ed7e57ee9be83b783ab7ad` retains the remaining 250 commits.
Scheduled tasks gain gate scripts. T3 migration 135 is Scient migration 140.

The previous committed alignment through
`684a53a795febfc62e030508472780315c880827` is recorded in
[the 2026-12-11 684a53a795f receipt](docs/internals/t3-upstream-sync-20261211-684a53a795f.md), Scient PR #1320.
Literal merge `c87030ae10d748f54add458e032e5ad0352a7c41` retains the 374 official commits after
`c629d6ab657`, starting from owned base `e91550b4c18ee1be75eb136491b1bc675f465b63`.
Linked environments leave Labs and are always on, with T3's managed-policy key to turn them off.
It adds turning an agent's MCP server off from its sign-in notice and about 360 fixes. T3's
migration 134 is Scient's 139.

The previous committed alignment through
`c629d6ab6571c318e66ddccbbca552226a9f7e00` is recorded in
[the 2026-12-10 c629d6ab657 receipt](docs/internals/t3-upstream-sync-20261210-c629d6ab657.md), Scient PR #1311.
Literal merge `4d99c1bb80d8b9ffe58a5ceb5e3391a0430d5c58` retains the 223 official commits after
`bbe358e01e9`, starting from owned base `895ff50ec99ae2a69af08f03187f521375d7650f`.
It adds T3's Subagents tab beside Scient's Agents panel, 2 GiB direct attachments, question-blocked
steering and about 200 fixes. Scient's install-outcome report waits for T3's Windows install grace.

An earlier committed alignment through
`bbe358e01e99bf0c8ee6a817f62462c11f713698` is recorded in
[the 2026-12-09 bbe358e01e9 receipt](docs/internals/t3-upstream-sync-20261209-bbe358e01e9.md), Scient PR #1292.
Literal merge `db311ae3ff01454cc8a5e7587617a3b0d07fe8aa` retains the 105 official commits after
`42ac72efe7d`, starting from owned base `47b884ce2a1d574ef23d1c4bb60bff56c0a8d069`.
It adds thread pop-out windows (Labs, off), pinned thread groups and about 100 fixes. Scient's
awareness stays the single owner of agent browser guidance.

The previous committed alignment through
`42ac72efe7d45260efdf1fa31e528ebb5a990a4b` is recorded in
[the 2026-12-08 42ac72efe7d receipt](docs/internals/t3-upstream-sync-20261208-42ac72efe7d.md), Scient PR #1283.
Literal merge `c192bdbfa92dee320fa7cbf83f6ba179469fe624` retains the 171 official commits after
`6e864a17b24`, starting from owned base `166d3da93f13b1fd3c27cbd999da958f76b14ae6`.
It adds thread groups (Labs, off), a custom desktop frontend, Pair directly for Scient Connect
routes and about 150 fixes. The relay keeps a 40-connection Hyperdrive limit for Scient's PS_5 node.

The previous committed alignment through
`6e864a17b24898fb91aee5dcb0ef145659c26111` is recorded in
[the 2026-12-08 6e864a17b24 receipt](docs/internals/t3-upstream-sync-20261208-6e864a17b24.md), Scient PR #1273.
Literal merge `166d4e6810192dc09c46fc9b09c858c188d199c1` retains the 10 official commits after
`7c6d78336c9`, starting from owned base `a95b451843ee02de16ab5862ad2a80847ae3e5dd`.
It brings fixes only: Claude's waiting label, full issue keys in the sidebar and the quit hint above popups.

The previous committed alignment through
`7c6d78336c9655ac43953bbe0d82c0fa165269a2` is recorded in
[the 2026-12-08 7c6d78336c9 receipt](docs/internals/t3-upstream-sync-20261208-7c6d78336c9.md), Scient PR #1267.
Literal merge `3583427db928c3b4e9bf1dabf7be78b50b1f1551` retains the 203 official commits after
`a7ed469c9ae`, starting from owned base `a4ee2c4c0d9dd0b95a08e31d060a1152cb77897b`.
It brings faster thread opening, Space-to-scroll in previews, a fixed Cite placement and about 180 fixes.

The previous committed alignment through
`a7ed469c9ae5f81968036f5c56e0db4b30febd75` is recorded in
[the 2026-12-07 a7ed469c9ae receipt](docs/internals/t3-upstream-sync-20261207-a7ed469c9ae.md), Scient PR #1252.
Literal merge `f249c124876e6b710da5e5489849a6a7487759ed` retains the 218 official commits after
`758c14b397b`, starting from owned base `3b46d489c843dbc4ef448a4d65eac196db6aba61`.
It adds read aloud, agent setup on the Welcome page and incremental thread history.

The previous committed alignment through
`758c14b397b917d90c09ef0c86db0e12852f5c3f` is recorded in
[the 2026-12-06 758c14b397b receipt](docs/internals/t3-upstream-sync-20261206-758c14b397b.md), Scient PR #1248.
Literal merge `270df41f48b17b898eedbbf7366f383469e69389` retains the 269 official commits after
`8816644c572`, starting from owned base `b527bebbbc728be66ff36f25053ec0543835eb94`.
It adds a code viewer for file reads, previewed files in the draft and on-request oversized previews.

The previous committed alignment through
`0f7ae4e8aea9be49497376b6b3494519b5eb8b74` is recorded in
[the 2026-12-01 0f7ae4e8aea receipt](docs/internals/t3-upstream-sync-20261201-0f7ae4e8aea.md), Scient PR #1206.
Literal merge `1ad755dd903f9ccccb43318764f202544c85106a` retains the 50 official commits after
`e18269f9377`, starting from owned base `143994cc7068fd86ef0206f256829b6371d87d00`.
The range improves thread reconnects, composer behavior, and file handling. The
owned-main catch-up includes Scient's long-path editor and PR URL fixes.
The next account-deletion email service and Grok transition require owner decisions.

The previous committed alignment through
`e18269f9377a07437fe77a95676a6ac6c437eae2` is recorded in
[the 2026-11-30 e18269f9377 receipt](docs/internals/t3-upstream-sync-20261130-e18269f9377.md), Scient PR #1204.
Literal merge `ecaa83ff19f27714c2b86849e25e2c7179d71f87` has owned base
`068feda5959959392c291923731c37fefc6b5dab` and the frozen official target as parents, retaining
the 255 official commits after `589c443725b`. The range lets thread moves choose a destination
checkout, clarifies tool details and deletes subagent threads with their parent. Agent feedback
stays off. Release remains separate.

The previous committed alignment through
`589c443725be1e578a4aa10239708066e9fdbf82` is recorded in
[the 2026-11-30 589c443725b receipt](docs/internals/t3-upstream-sync-20261130-589c443725b.md), Scient PR #1201.
Literal merge `dd8567b355ce6975d335285b43bd5cc55aa4da3a` has owned base
`cd4a781fcb07c8dca21fb326c4dbb872529bd5a1` and the frozen official target as parents, retaining
the 199 official commits after `94d26165e46`. The range adds linked-machine thread handoff,
project and thread agent tools, and configurable thread cards. Scient keeps the existing
CLI update authority. Draft release downloads require their own decision.

The previous committed alignment through
`94d26165e46df191b75871de3eebca02709440b5` is recorded in
[the 2026-11-29 94d26165e46 receipt](docs/internals/t3-upstream-sync-20261129-94d26165e46.md), Scient PR #1190.
Literal merge `95ef4d9670f8e5cd3526cc33a1f7c576c1482894` has owned base
`4e6a0cf3a7659c0eb93839f34c43491e39b7ab40` and the frozen official target as parents, retaining
the 115 official commits after `ddeb226831`. The range improves preview refresh and selection,
worktree safety and provider recovery. T3's Chrome identity for the desktop browser replaces
Scient's per-site rule. Release remains separate.

The previous committed alignment through
`ddeb226831a3cbca8d6d07f362e9c55f82b41eab` is recorded in
[the 2026-11-28 ddeb226831 receipt](docs/internals/t3-upstream-sync-20261128-ddeb226831.md), Scient PR #1180.
Literal merge `5f69412114443ec2f701ccab819c2a41ad3b46ab` has owned base
`c8efa33bd9daa2cc4d84cbd20bedea899f4446ea` and the frozen official target as parents, retaining
the 237 official commits after `241d46c562`. The range adds per-agent usage access, machine-load
readings, image drawing, folder attachments, Markdown code-block previews, indefinite snooze and
many document-preview fixes. Release remains separate.

The previous committed alignment through
`241d46c562fa9a0e1bfc58de181a704dd43ac8f7` is recorded in
[the 2026-11-28 241d46c562 receipt](docs/internals/t3-upstream-sync-20261128-241d46c562.md), Scient PR #1169.
Literal merge `fee9d6734e041eb9d3838868a533b348f55d6f73` has owned base
`f78ade1dee02d9024562aabec9919accfcf0f727` and the frozen official target as parents, retaining
the 112 official commits after `d838e95660c`. The range adds working-copy image previews,
more faithful OpenDocument previews, and provider, search and worktree fixes. Existing
profiles get the updated search triggers. Release remains separate.

The previous committed alignment through
`d838e95660cb0d9f6784796385d636f4719cfabd` is recorded in
[the 2026-11-27 ca1680bec69 receipt](docs/internals/t3-upstream-sync-20261127-ca1680bec69.md),
Scient PR #1166. Literal merge `e5f7bd6168d0e6a570bb1978e3a95faf9aee96ae` has owned base
`39efbc951404481454862963e51cde55591b1da7` and the frozen official target as parents, retaining
the 248 official commits after `ca1680bec69`. The range adds file downloads,
protected Office and EPUB previews, Jira, and provider recovery fixes. Scient
keeps its file readers, workspace authorization, and provider ownership rules.
Release remains separate.

The previous committed alignment through
`ca1680bec6923c9488d8533570e5320b1ef1dba7` is recorded in
[the 2026-11-27 6d21ad2b25 receipt](docs/internals/t3-upstream-sync-20261127-6d21ad2b25.md),
Scient PR #1158. Literal merge `baa8265691b3153a4d7310dd898c6ac47999299c` has owned base
`95a98b8d6e7519aa91543c855cbdf3aaf07a447a` and the frozen official target as parents, retaining
the 303 official commits after `6d21ad2b25`. The alignment brings Markdown preview and clipboard
fixes, OpenCode stop and Antigravity health fixes, and mobile font choices. Scient keeps its
desktop draft compatibility, fresh turn checkpoints, and release controls. Release remains
separate.

The previous committed alignment through
`6d21ad2b25075b8246120aba5d478ba946a44fa8` is recorded in
[the 2026-11-26 31d95f850b receipt](docs/internals/t3-upstream-sync-20261126-31d95f850b.md),
Scient PR #1131. Literal merge `8a0c77466e9c7e93d4dc9061cd351efe3e2b2e33` has owned base
`d89b2ef401e4c5523de5bab396310b0ad9ef94e8` and the frozen official target as parents, retaining
the 251 official commits after `31d95f850b`. T3's deleted-thread purge keeps what Scient forks
and saved handoffs still read; T3's migrations 117-119 are Scient's 121-123; push-hook approval
recognises Scient's own MCP servers. Release remains separate.

An earlier committed alignment through
`31d95f850bd8f1dfb68676500606d44b923e4883` is recorded in
[the 2026-11-25 4c2e2b3734 receipt](docs/internals/t3-upstream-sync-20261125-4c2e2b3734.md),
Scient PR #1119. Literal merge `882e727c7fb9b6c362ea7481ba22edd0dc0a5c69` has owned base
`f626e3f8195d25e8b255e70df4971114939010f4` and the frozen official target as parents, retaining
the 118 official commits after `4c2e2b3734`. T3's fork-membership filter also covers Scient's
bounded fork read; worktree layout commands need a person's approval while Scient's teardown
guard still holds; Scient keeps naming user-configured models in analytics. Release remains
separate.

An earlier committed alignment through
`4c2e2b373433b729b4080f8bab42aa0754b63304` is recorded in
[the 2026-11-24 364ca47868 receipt](docs/internals/t3-upstream-sync-20261124-364ca47868.md),
Scient PR #1100. Literal merge `31ebaa3db55319006d59e0195d7c4fe1ab7b4f06` has owned base
`f992f3b3c12e4f7ae30f0b913d2a0f9b1fb53a1b` and the frozen official target as parents, retaining
the 177 official commits after `364ca47868`. T3's macOS port-scanner fix replaces Scient's; a
parent's Stop skips idle delegated children while Scient still settles what they left; a task
folder its project tears down stays out of automatic cleanup when commands may not run; a
failed server update restored after a relaunch is retried from Scient's update circle. T3's
visit watermark stays replaced by Scient's answer acknowledgement. Release remains separate.

An earlier committed alignment through
`364ca478682e25c6373c041dc5774d6b726b2c08` is recorded in
[the 2026-11-24 4ce9f8c1b8 receipt](docs/internals/t3-upstream-sync-20261124-4ce9f8c1b8.md).
Literal merge `910f988e85bd23633c7878551223be41512fde50` has owned base
`84e6a3ecb5a6f2c7840a50eb94eee9181a898408` and the frozen official target as parents, retaining
the 73 official commits after `4ce9f8c1b8`. T3's changed-files card is removed while replies keep
their file links; runs settle before their checkpoint capture, with Scient's last-attempt
settlement releasing the queue; preview pages run in their own JavaScript world, so Scient's
sign-in scripts run in the preload's world 999; Scient's large request bodies keep their own cap
under T3's 1 MiB API default. Release remains separate.

An earlier committed alignment through
`4ce9f8c1b87e3b70682a9e1a5737679340ebdfae` is recorded in
[the 2026-11-24 8ff66fc563 receipt](docs/internals/t3-upstream-sync-20261124-8ff66fc563.md).
Literal merge `90e38a8031645ba1fe37b86c280be23ec4d33709` has owned base
`3f2a2402ce4975dcdda3fc6a0fa3a40b07dcc039` and the frozen official target as parents, retaining
the 192 official commits after `8ff66fc563`. T3's Workflows page is taken behind its Labs switch,
off by default; agent feedback stays off. T3's numbered docs are adopted, with Scient's own content
in `scient-*` docs. T3's migration 111 is Scient's 115. Release remains separate.

An earlier committed alignment through
`8ff66fc563357110fdb79a0f7e3a64530b70fe29` is recorded in
[the 2026-11-23 25440f5bd5 receipt](docs/internals/t3-upstream-sync-20261123-25440f5bd5.md).
Literal merge `f1092cfee955108534019e0bf1a5c6ac42a301d7` has owned base
`b753d506f601e1a5f26a2e7287e0fa0cc4361726` and the frozen official target as parents, retaining
the 48 official commits after `25440f5bd5`. T3's durable workflows stay off as shipped and agent
feedback stays off in Scient; large files load in full in the file preview and a new thread opens
its draft at once. T3's migrations 108-110 are Scient's 112-114. Release remains separate.

An earlier committed alignment through
`25440f5bd5050e262bab4a01b21895f52476e3b7` is recorded in
[the 2026-11-22 15d945faef receipt](docs/internals/t3-upstream-sync-20261122-15d945faef.md).
Literal merge `d4b67d21b8e98b1965bb99f8b24b731fc6fbc6b2` has owned base
`c7bbc0469f37c421ed2fe86fd917a55c0f68341c` and the frozen official target as parents, retaining
the 96 official commits after `15d945faef`. Chat Markdown moves onto T3's Words renderer with
Scient's math, direction, image cards, diagrams and citations carried over; sends wait for
compressing images and survive a dropped connection; sidebar cards show the machine. T3's
migrations 106 and 107 are Scient's 110 and 111. The alignment is Scient PR #1074. Release
remains separate.

An earlier committed alignment through
`15d945faef4c14099ba3d82bcdb84e91b5a3c3cd` is recorded in
[the 2026-11-22 c1464d6774 receipt](docs/internals/t3-upstream-sync-20261122-c1464d6774.md).
Literal merge `c9d735b520b813fbdf3b8da35d8bcaae769a1649` has owned base
`f1bfa5622ea6f2d08c6b203cb04ca7304acab19a` and the frozen official target as parents, retaining
the 87 official commits after `c1464d6774`. The range is fixes and speed-ups: slash commands wait
during a turn, dictation after a thread switch reaches its thread, cleaner office text, fewer Git
reads, and one `T3CODE_FEATURE_FLAGS` list. Scient for GitHub stays the default app sign-in and
Secrets stays hidden. The alignment is Scient PR #1065. Release remains separate.

An earlier committed alignment through
`c1464d6774cf4c690aba3fb20b8094a35396d130` is recorded in
[the 2026-11-21 c5514042ad receipt](docs/internals/t3-upstream-sync-20261121-c5514042ad.md).
Literal merge `7682072b3125ea5850eb816349a405d801e8c0a8` has owned base
`2686e308b4dfd27b06bab7ea3ee7388f5e370939` and the frozen official target as parents, retaining
the 119 official commits after `c5514042ad`. The range lets a project cover several repositories,
links a machine through another environment, adds a TanStack Source forge behind a flag, Copy as
HTML for chat tables and Duplicate and Reload for browser tabs, and moves to Effect 4.1.5. Task
folders go through Scient's guarded cleanup and rewind; New thread keeps Scient's project picker.
The alignment is Scient PR #1051. Release remains separate.

An earlier committed alignment through
`c5514042adfb2cb2323c75b449ffd5e950c6a40b` is recorded in
[the 2026-11-21 f2d4df0367 receipt](docs/internals/t3-upstream-sync-20261121-f2d4df0367.md).
Literal merge `649f43e495936493337c6091b430a807ba01e7e1` has owned base
`f50f249d2b8015de70d23aa3d319a8c532239cb8` and the frozen official target as parents, retaining
the 112 official commits after `f2d4df0367`. The range adds a map of linked environments, reading
their threads, MCP sign-in from an agent's warning, multi-value secret cards, Cursor agents out of
process and typed turn results, plus many fixes. Scient keeps its WSL home, its cross-track update
offers and its watcher-driven HTML previews, and keeps T3's Apple Speech dictation dormant with
the rest of T3 voice. Release remains separate.

An earlier committed alignment through
`f2d4df0367451f1771e94619021dfbb9982b463f` is recorded in
[the 2026-11-20 f6d941fa4f receipt](docs/internals/t3-upstream-sync-20261120-f6d941fa4f.md).
Literal merge `7baaaf047c8c698fa9ea8c383184b73c1a5922a5` has owned base
`94197d30deac94197f89d566932d5a5f4f73c792` and the frozen official target as parents, retaining
the 35 official commits after `f6d941fa4f`. The range is mostly fixes to Antigravity sign-in,
rules and its managed CLI, credential scoping, delegation and chat, plus linking several
environments at once. Google-account Antigravity instances keep their own sign-in, so limits need
no keychain. The alignment is Scient PR #1038. Release remains separate.

An earlier committed alignment through
`f6d941fa4fa41741a881b8f646c6737d845ea91c` is recorded in
[the 2026-11-20 0317d4f4e5 receipt](docs/internals/t3-upstream-sync-20261120-0317d4f4e5.md).
Literal merge `c3ab5cc489c6598120ecbf6c571da9db1f7e2016` has owned base
`d46a10f5132d3739289f53ba2cddd8e55350f173` and the frozen official target as parents, retaining
the 161 official commits after `0317d4f4e5`. The range is mostly fixes to Antigravity, delegation
and subagents, remote environments and chat, plus side chats added to their main thread,
forwarding another environment's ports and a setting that turns off the preview tunnel. Scient
keeps its managed Antigravity 1.4.5 harness supported instead of T3's 1.5 floor. T3's migrations
100-102 are Scient's 104-106. The alignment is Scient PR #1035. Release remains separate.

An earlier committed alignment through
`0317d4f4e5d7d3b5aba37bed0d61c304fb24d7ae` is recorded in
[the 2026-11-19 0226239a41 receipt](docs/internals/t3-upstream-sync-20261119-0226239a41.md).
Literal merge `52bd8cf7bccbb78bde2af1e22937478e0f1695c0` has owned base
`10eee98aca9ed033f2ccb06055f765dff321551f` and the frozen official target as parents, retaining
the 121 official commits after `0226239a41`. The range lowers server memory use, keeps
Antigravity threads working while background commands and subagents run, keeps a steer Claude
had not read for Resume, gives agents pull request and CI tools, and makes setting up a Scient
Connect link need the `relay:configure` permission. T3's migration 99 is Scient's 103. The
alignment is Scient PR #1029. Release remains separate.

An earlier committed alignment through
`0226239a41e1fd0649fdd2562421d8950db7f39c` is recorded in
[the 2026-11-18 8cf97b5f06 receipt](docs/internals/t3-upstream-sync-20261118-8cf97b5f06.md),
whose 2026-11-19 extension adds the 41 official commits after `8cf97b5f06` in literal merge
`22d54223bd7e175755010fb3395658e34ce3c945`. They let side chats keep attachments and context,
offer fx backends per thread, tunnel another environment's localhost previews, and renew paired
devices' sessions. Literal merge `fd911abf341715fb283a62d37690c9ca853042a8` has owned base
`e1c4beb937cdcbf0abc69b3e58c8ebfe20b58334` and the frozen official target as parents, retaining
the 63 official commits after `42763ff8b1`. The range translates the whole app into T3's ten
languages, adding Swedish; Scient's wording inside T3's screens is translated with it, and
Scient's own modules stay English. Fixes include service-worker pages identifying as Chrome and
Run now keeping a paused one-time task. The alignment is Scient PR #1021. Release remains separate.

An earlier committed alignment through
`42763ff8b12bfb534363df4dd5f8f5f759f54990` is recorded in
[the 2026-11-18 42763ff8b1 receipt](docs/internals/t3-upstream-sync-20261118-42763ff8b1.md).
Literal merge `07c3ec51f70ae063b45fadadeccd7df07e45befd` has owned base
`e583aa41d560c43d07c22f359a23a4cbc68c1fd2` and the frozen official target as parents, retaining
the 174 official commits after `e9a1e8699e`. The range adds T3's Issues (GitHub, GitLab, Azure
DevOps, Forgejo and Linear trackers, issue links on threads and agent issue tools) beside
fixes: a running Claude thread forks natively, saved secrets reach only their destination, and
HTML previews swap revisions without a blank frame. T3's migrations 97-98 are Scient's 101-102.
Release remains separate.

An earlier committed alignment through
`e9a1e8699e0b8530a27372de4a22e57cf1ebbe70` is recorded in
[the 2026-11-17 e9a1e8699e receipt](docs/internals/t3-upstream-sync-20261117-e9a1e8699e.md).
Literal merge `d9ea28b9ebad988f15a57f22e1377c3dd7c4e364` has owned base
`f2b24cb2d03e3f1df87f43ef361412e3ac4b0f69` and the frozen official target as parents, retaining
the 105 official commits after `47f90ee2e9`. The range is fixes and small features: Claude
requests that never answer fail after 10 minutes, retried MCP and provider calls recheck their
limits, snapshots copy between composers, themes can carry a background image, and T3's phone
builds move to one shared local-build action. Release remains separate.

An earlier committed alignment through
`47f90ee2e94086c86b1121eb004adc44b60f5aa9` is recorded in
[the 2026-11-16 47f90ee2e9 receipt](docs/internals/t3-upstream-sync-20261116-47f90ee2e9.md).
Literal merge `706e3515efbee577d2987dfc86b49797c6aa5a91` has owned base
`301abac0beec5be6f037b6168a68faca83effde5` and the frozen official target as parents, retaining
the 28 official commits after `6b7027b1f4`. The range is fixes: checkpoints stop rehashing unchanged
untracked files, a busy thread's lock delays only its own reactions, Pi follows a session file an
extension moves to, and model choices survive catalog gaps. Release remains separate.

The previous committed alignment through
`6b7027b1f43eebc4c7edf5304236a0775b2d8928` is recorded in
[the 2026-11-16 6b7027b1f4 receipt](docs/internals/t3-upstream-sync-20261116-6b7027b1f4.md).
Literal merge `8bcb5e3cb27745baf2a9bda2a5883235ca7dde94` has owned base
`fd426be8f43870f1df67a3382959e62dff9b89d6` and the frozen official target as parents, retaining
the 53 official commits after `5070931521`. The range is fixes: work a dead provider process was
running ends instead of staying Running, one thread's lock no longer stalls other threads' wakes
and queued runs, file tabs keep their scroll position, and T3's migration 96 lands as Scient's 100. Release remains separate.

The previous committed alignment through
`507093152148c0d31c09bcd40e3ce4b5214a8557` is recorded in
[the 2026-11-15 5070931521 receipt](docs/internals/t3-upstream-sync-20261115-5070931521.md).
Literal merge `ef92b7b172029310fd364c57547fe2ae72dbafba` has owned base
`30c828080be1b4cfeb5366a50bb8a351b4c93610` and the frozen official target as parents, retaining
the 237 official commits after `7f6e403a88`; PR #949 carries it. The range is fixes and speed-ups:
long threads open faster, restarts keep unaccepted prompts, Resume refuses a queue behind failed
worktree setup, and T3's migration 95 lands as Scient's 99. Release remains separate.

The previous committed alignment through
`7f6e403a88815e5644efbdb6bc8625246f661095` is recorded in
[the 2026-11-15 7f6e403a88 receipt](docs/internals/t3-upstream-sync-20261115-7f6e403a88.md).
Literal merge `4f0837dd3bd1d732ded3fcf408eaa9bd62340d0a` has owned base
`220f377211ff71cc8ee76c8a04710bc208699ba0` and the frozen official target as parents, retaining
the 143 official commits after `2bee33eb19`; PR #937 carries it. Pi starts attached to its owned session file, failed
turn starts settle, delegated tasks stop reading the parent's history, checkpoints cover
submodules within Scient's capture deadline, and T3's migrations 92-94 land as Scient's 96-98.
OpenCode wake continuations confirm their permission rules like every turn. Release remains
separate.

The previous committed alignment through
`2bee33eb193a0430c9a0d8e24f8f684163f045a4` is recorded in
[the 2026-11-14 2bee33eb19 receipt](docs/internals/t3-upstream-sync-20261114-2bee33eb19.md).
Literal merge `1235ed4b9a21f02197748810dd2f1a3678a450df` has owned base
`253ef0edc14f8d6d7c20506fd97aaef57176ae4e` and the frozen official target as parents, retaining
the 104 official commits after `997b304dd6`; PR #929 carries it. Node moves to 26.13.1 with its
SQLite 3.54.1, renaming a thread renames the Claude session, and provider switches on portable
forks keep the inherited conversation. Scient keeps its lazy Files tree and pdf.js find. Release
remains separate.

The previous committed alignment through
`997b304dd65f8fee1e4912cbe656b459695aa8e9` is recorded in
[the 2026-11-14 997b304dd6 receipt](docs/internals/t3-upstream-sync-20261114-997b304dd6.md).
Literal merge `745632a426ff2bca9bec21a3d89e86f6aa3eb37c` has owned base
`4a01db6ca4fa116eac8e7f0456f7a67fdd522d4f` and the frozen official target as parents, retaining
the 150 official commits after `4d5d5f89d4`; PR #921 carries it. Stopped threads resume natively where the agent
supports it, a new thread's first message travels in its creation command with Scient's skill
selection, and Scient keeps its staging-repository checkpoint capture. A reply cut at the output
token limit keeps Scient's completed-with-notice outcome. Release remains separate.

The previous committed alignment through
`f313d0a6cb843551fb60e57a454a71e71a3a8c04` is recorded in
[the 2026-11-13 f313d0a6cb receipt](docs/internals/t3-upstream-sync-20261113-f313d0a6cb.md).
Literal merge `056b8ccc26884eb7c40f517fb3a302b595253bc0` has owned base
`5067dcfb198bcf94ac6cb78838a1dbbaa9c0fae5` and the frozen official target as parents, retaining
the 172 official commits after `f70e349eca`. Keep-awake now uses T3's server hold, deciding busy
from Scient's work definition, and Scient's desktop switch is removed. A message sent after a
stopped worktree setup waits for a worktree, as in T3. T3's three migrations are appended as 91
to 93. Release remains separate.

The previous committed alignment through
`f70e349ecaef6560aecb889f77d6f03b9251edc9` is recorded in
[the 2026-11-13 f70e349eca receipt](docs/internals/t3-upstream-sync-20261113-f70e349eca.md).
Literal merge `96fa5a81ff02e5b97172362a3f2722ca9fe10eb9` has owned base
`5d78d5d7fa5b7bf21db299b2c71897d779d2e62a` and the frozen official target as parents, retaining
the 589 official commits after `eceeab4d5c`. Scient's copies of its own fixes T3 merged (#34595,
#34575, #34252) and of the subagent tools-used note (#34821) give way to T3's code. T3's UI
languages arrive with Scient's names. T3's four migrations are appended as 87 to 90. Antigravity
keeps Scient's qualified ACP release while T3 moves to Google's native CLI. Release remains
separate.

An earlier committed alignment through
`eceeab4d5c5bb02b58906978ff9e50bbd595ec19` is recorded in
[the 2026-11-12 eceeab4d5c receipt](docs/internals/t3-upstream-sync-20261112-eceeab4d5c.md).
Literal merge `24bf8e8936698b61e604963c41cf9bd5f016140a` has owned base
`e95317fe8b7dff07b0b017599daa24e7bd4b296b` and the frozen official target as parents, retaining
the 243 official commits after `44ebb2fe57`. Scient's copies of its own fixes T3 merged (#34460,
#34461, #32040) give way to T3's code. "Continue threads after restarts" takes T3's default (on)
and is turned on once for everyone. Grok skips an effort it cannot apply, as in T3. T3's two
migrations are appended as 85 and 86. Release remains separate.

An earlier committed alignment through
`44ebb2fe57465d32f2bd07c5eb3d8e871bdf5ed5` is recorded in
[the 2026-11-11 44ebb2fe57 receipt](docs/internals/t3-upstream-sync-20261111-44ebb2fe57.md).
Literal merge `18697158fb3c076f62fbe0aee8c9c37c0314d022` has owned base
`b54217ce65ea261004b3222eec44de843db04f56` and the frozen official target as parents, retaining
the 61 official commits after `7171fdd771`. T3's timeline viewport rules land in Scient's reader
scrolling. A restart that Stop already reached is still refused, so nothing starts while a
provider shuts down. No migrations. Release remains separate.

An earlier committed alignment through
`7171fdd7716b05dc1b4be40c26ac78e8bb35f80c` is recorded in
[the 2026-11-10 7171fdd771 receipt](docs/internals/t3-upstream-sync-20261110-7171fdd771.md).
Literal merge `3bce08006815ca295d8e60f2402606ad4d666f0d` has owned base
`a3cc2496dac3b2356f69864b73468fe7fdba33e4` and the frozen official target as parents, retaining
the 80 official commits after `33db45effd`. Scient keeps its package install for the server
runtime. T3's agent sign-in approval runs through Scient Connect, which merged first.
`@pierre/diffs` moves to 1.7.0-beta.3 with Scient's editor additions. No migrations.
Release remains separate.

An earlier committed alignment through
`33db45effd176c01a27b3f2976192e77ad82b301` is recorded in
[the 2026-11-09 33db45effd receipt](docs/internals/t3-upstream-sync-20261109-33db45effd.md).
Literal merge `dce80a7807a0f16dd1a3acdec885d3c644e48d73` has owned base
`b7b639186a2365393d73f5b68b748c86b02312ec` and the frozen official target as parents, retaining
the 37 official commits after `402d0623d5`. T3's one-page Welcome replaces its wizard for hosted
builds; Scient keeps Getting started. T3's "use in another app (MCP)" wizard is aligned with
Scient names and stays dormant with T3 Connect. No migrations. Release remains separate.

An earlier committed alignment through
`402d0623d5f4160859607e9b7c11fc829fbe3e18` is recorded in
[the 2026-11-09 402d0623d5 receipt](docs/internals/t3-upstream-sync-20261109-402d0623d5.md).
Literal merge `4ced9d1208a9bdf0116ed3d7e60b72e53452d42c` has owned base
`8b328c6330bc95db3e011f49132e32bca862024e` and the frozen official target as parents, retaining
the 83 official commits after `6417151c09`. Plan mode, the composer context meter and the legacy
sidebar are removed as in T3. Model APIs can write titles and commit text, Claude and Codex can
suggest the next prompt (on by default in Scient), the `scient` command installs on a fresh first
launch, Pi offers speed tiers, and database space can be reclaimed from Settings. No migrations.
Release remains separate.

An earlier committed alignment through
`6417151c093e54dbba0e6c824c69d03983793b9a` is recorded in
[the 2026-11-08 6417151c09 receipt](docs/internals/t3-upstream-sync-20261108-6417151c09.md).
Literal merge `aaf3b2af5b767d8b3d3ac3524e3314db3f642445` has owned base
`fd01f549ad561c20c13994435dabb0effd67f91c` and the frozen official target as parents, retaining
the 28 official commits after `4c3a9d5818`. HTML tools take a file path, a scheduled task can move
to another thread, side chats start with the parent's reasoning level, and agent sessions pick up
Linked environments changes. A starting turn may reopen its own reserved session for that. No
migrations. Release remains separate.

An earlier committed alignment through
`4c3a9d58184f20bd76833bd599c3544d2c09e3eb` is recorded in
[the 2026-11-07 4c3a9d5818 receipt](docs/internals/t3-upstream-sync-20261107-4c3a9d5818.md).
Literal merge `23567dd575ff3e83b3276159f013e615430e7572` has owned base
`8d32bf8e12f9951e0f5b6f33d1a85c3a415f04fc` and the frozen official target as parents, retaining
the 61 official commits after `6577c6b618`. Archived threads can be deleted, a usage-limit
auto-resume survives a restart, Cursor usage reads only the signed-in account (no Keychain), and
ACP agents keep form questions and child tool output. T3's cloud dictation stays dormant with its
local voice engine. No migrations. Release remains separate.

An earlier committed alignment through
`6577c6b6185167c0e502fa01f9e8e8f2dee6ff25` is recorded in
[the 2026-11-06 6577c6b618 receipt](docs/internals/t3-upstream-sync-20261106-6577c6b618.md).
Literal merge `2a52792f87706bd55cee4aaced2c1bd1ad90719c` has owned base
`d733f61e1df59ceab8ccc4c340f6b588bf105272` and the frozen official target as parents, retaining
the 194 official commits after `4aab23cd72`. Provider writes are batched per transaction, secret
requests and provider credentials can use a secret provider, PR comments reach the chat, and
Ultracode works at any effort. T3's local voice engine is merged but dormant until the voice
decision; Scient's voice stays the one users see. No migrations. Release remains separate.

An earlier committed alignment through
`4aab23cd72d71ab3b58878482f3d22f93a088125` is recorded in
[the 2026-11-05 4aab23cd72 receipt](docs/internals/t3-upstream-sync-20261105-4aab23cd72.md).
Literal merge `eb043f39aaa91ab794aae028ea3cb6c75d26615d` has owned base
`e3e90a0f7437ff4d66dff2374d2dc52cae7c890d` and the frozen official target as parents, retaining
the 18 official commits after `67eebaca23`. A message can start a fresh session in the same thread
(`/clear`, and scheduled tasks that reuse one thread), side chats inherit the parent's permissions,
a thread with a pending question can be snoozed, and threads follow their worktree's branch. T3's
migration 80 lands at Scient's 084. Release remains separate.

An earlier committed alignment through
`67eebaca23f8f7bc46e8817434087fc9c5acf8e3` is recorded in
[the 2026-11-05 67eebaca23 receipt](docs/internals/t3-upstream-sync-20261105-67eebaca23.md).
Literal merge `db85f90ef1a339864f8b33da730b3fca03959fe0` has owned base
`adbdf535ee91f0db7c3105273b66af672e998432` and the frozen official target as parents, retaining
the 32 official commits after `a21d788752`. T3's stricter Effect rules now cover Scient's own code
(typed Schema errors, typed `Effect.try` failures, environment through `HostProcess.Environment`),
idle agent tabs free a slot at the server's tab limit, silent Antigravity prompts time out, and
clones can use host/owner/repo folders. No migrations. Release remains separate.

An earlier committed alignment through
`a21d788752695764028e6d26ba924f3963e05806` is recorded in
[the 2026-11-05 a21d788752 receipt](docs/internals/t3-upstream-sync-20261105-a21d788752.md).
Literal merge `de156f96e8b0e9a55a7231bd39f7e4cdf3d097aa` has owned base
`013cea61f19372e8e336ef80fad8e0ec73b23790` and the frozen official target as parents, retaining
the 156 official commits after `7c22e24e3f`. Packages now typecheck with `effect-tsgo tsrs`, asset
signing moves behind T3's `AssetSigner` with Scient's document and import URLs on the same key,
agents ask for secrets through the card, Claude tool calls can render MCP Apps outside Scient's own
server, and T3's merge of Scient's Pi stop-order fix retires Scient's copy. No migrations. Release
remains separate.

An earlier committed alignment through
`7c22e24e3fa1a3bb3a95f27aea000067f198fe7f` is recorded in
[the 2026-11-04 7c22e24e3f receipt](docs/internals/t3-upstream-sync-20261104-7c22e24e3f.md).
Literal merge `6d16ce63d44f32164b9157b43537d319c792e812` has owned base
`03ce72e8702d8b6b4bc2546da1d04df3ac0ecf8e` and the frozen official target as parents, retaining
the 58 official commits after `61c3794c32`. T3 now prunes event history the projections cover;
Scient keeps V1 import baselines and copies legacy handoff bodies so nothing it reads is lost.
Copy thread keeps Scient's in-app link behind one origin seam for shareable links, managed policy
gains Group Policy templates under Scient's key, and forks after an undo drop undone turns on
Scient's frozen path too. One migration (83) and one Scient-track migration (28). Release remains
separate.

An earlier committed alignment through
`61c3794c32b0eeebfac09add43e403618c65d2d7` is recorded in
[the 2026-11-03 61c3794c32 receipt](docs/internals/t3-upstream-sync-20261103-61c3794c32.md).
Literal merge `b5e8c858ddac7cb973dcbb58f46ff6d1e8110c9e` has owned base
`7ae844aad21c2700eaabaa863d6e8b334f283916` (#753, #748) and the frozen official target as parents,
retaining the 102 official commits after `30084f0018`. Effect moves to 4.1.2 with its split crypto
services, Kiro arrives off by default with Scient's instructions and tool names, forks from an
earlier turn no longer copy the whole session, and Scient code touched by the merge is realigned or
trimmed. One migration (82). Release remains separate.

An earlier committed alignment through
`30084f0018c5751a07291222e8d04e16d513700a` is recorded in
[the 2026-11-03 30084f0018 receipt](docs/internals/t3-upstream-sync-20261103-30084f0018.md).
Literal merge `6a48c5374b0002f54ff134789e14870a9ac00c58` has owned base
`a49a768f7215d2ed54da156fa565a244c856fa0f` (#747) and the frozen official target as parents,
retaining the 18 official commits after `c8a601c0df`. Claude skips its own thread naming, startup no
longer waits for Tailscale, PR watches survive host outages, removing provider settings asks first,
and agents start background work with `delegate_task`. No migrations. Release remains separate.

An earlier committed alignment through
`c8a601c0dfa5c7626e51e06d727076f6b840a005` is recorded in
[the 2026-11-02 c8a601c0df receipt](docs/internals/t3-upstream-sync-20261102-c8a601c0df.md).
Literal merge `21583b219b2c15541f038efa0addb5d2de3c1b8a` has owned base
`9adfeab5dce7dad6b3d70bca43fe37df6c45787b` (#737) and the frozen official target as parents,
retaining the 12 official commits after `30654b3e91`. Claude threads drop the launching Claude
session while still naming Scient, Cursor compacts with the SDK's summarize and receives Scient's
tools on each send, and completion alerts play at once. No migrations. Release remains separate.

An earlier committed alignment through
`30654b3e91a51937d1dba18fc83af19d8003f5ca` is recorded in
[the 2026-11-02 30654b3e91 receipt](docs/internals/t3-upstream-sync-20261102-30654b3e91.md).
Literal merge `139e5d022ca11bc89ea6467a6b8f3200b5618643` has owned base
`2b4a4d046df9780c45eaac97bff76613c03a876e` (#736's head) and the frozen official target as parents,
retaining the 26 official commits after `fa31b66bbb`. Codex's direct thread wait uses Scient's
server and tool names, Claude identifies itself as Scient, and the managed Antigravity runtime
moves to 1.4.5. T3's migration 77 lands as 81. Release remains separate.

An earlier committed alignment through
`fa31b66bbb2ae5234205a8628a78e038d917202f` is recorded in
[the 2026-11-02 fa31b66bbb receipt](docs/internals/t3-upstream-sync-20261102-fa31b66bbb.md).
Literal merge `7518e02f8c3e20d5460b8383179f7898bb59bd6d` has owned base
`859c922ef4dff940c01ac1a7a2c4b5f4d69ca499` (#734) and the frozen official target as parents,
retaining the 144 official commits after `3fd2b855c5`. Upstream's managed policy reads Scient's own
locations and reaches Scient's analytics and new-thread Permissions menu. No migrations. Release
remains separate.

An earlier committed alignment through
`3fd2b855c5c6b9169cdfe3733b34011c1c5ed4b7` is recorded in
[the 2026-11-01 3fd2b855c5 receipt](docs/internals/t3-upstream-sync-20261101-3fd2b855c5.md).
Literal merge `0d9cd9f9230386269d31f16a76e7e451f60e0ec8` has owned base
`d8074396a983fbb2637d4492877b572c7629e6b6` (#728) and the frozen official target as parents,
retaining the 19 official commits after `955e2bfbb5`. Upstream starts the app before the login
shell answers; Scient keeps that when cached paths exist and waits on a first launch, so provider
checks never run on a bare PATH. Child approvals join Scient's account approvals above the
composer. No migrations. Release remains separate.

An earlier committed alignment through
`955e2bfbb5c092c54ad795c8d379fec99702a6b5` is recorded in
[the 2026-11-01 955e2bfbb5 receipt](docs/internals/t3-upstream-sync-20261101-955e2bfbb5.md).
Literal merge `e4037122ba1a4eb3ed1b49205865e16324c505e7` has owned base
`b04ffa4e0e531d6c5b6d386d66136ad97a1a7818` (#696) and the frozen official target as parents,
retaining the 161 official commits after `79f1fadfc6`. Upstream's model picker and mixed defaults
join Scient's picker and saved-provider rule, and its right-to-left work joins Scient's direction
modules. No migrations. Release remains separate.

An earlier committed alignment through
`79f1fadfc6020b820d541ca4691d2feebb15dd1b` is recorded in
[the 2026-10-31 79f1fadfc6 receipt](docs/internals/t3-upstream-sync-20261031-79f1fadfc6.md).
Literal merge `5589000e86b47f1c227daa57521779cb8e93d5f9` has owned base
`f91025e88ce96d5f26bb4e7485af2db2f62d768c` (#718) and the frozen official target as parents,
retaining the 103 official commits after `59bb4e83bc`. Side chats are real threads on upstream's
lineage beside Scient's frozen forks, and a forked parent gives them its frozen history. Model
and effort share one control on Scient's picker. Upstream's migration 076 lands as Scient 080.
Release remains separate.

An earlier committed alignment through
`59bb4e83bcf753e6ebb99b63b5232f5f41251c8a` is recorded in
[the 2026-10-31 59bb4e83bc receipt](docs/internals/t3-upstream-sync-20261031-59bb4e83bc.md).
Literal merge `bcf7bf08725b71e805949d4d7e757947b8c4bffd` has owned base
`3a3dec7711ba5eb07e31eb5c8a2ab0fa6a911c48` (#713, with main's #715) and the frozen official
target as parents, retaining the 295 official commits after `97e35bcf23`. Every chat message
renders through upstream's faster renderer, and messages without math intent also take its
cache and last-block streaming; Scient's math, direction, image gallery and generated-image
display stay. Upstream's migrations 074 and 075 land as Scient 078 and 079. Release remains
separate.

An earlier committed alignment through
`97e35bcf23e4dcf34c2dcffadd37c08db0e01e52` is recorded in
[the 2026-10-30 97e35bcf23 receipt](docs/internals/t3-upstream-sync-20261030-97e35bcf23.md).
Literal merge `fa47084190dd8c156172c23678b2e84bbea8a4a6` has owned base
`5dc9c2c26725b92751c984263f5f9b70abdb21f3` (#710) and the frozen official target as
parents, retaining the 27 official commits after `dd14848153`. Stop always completes with
force stop on top of Scient's queue and admission rules; held agent, server and scheduled
messages continue after a later completed run, except those a Stop held. Provider environment
secrets arrive behind upstream's off secrets
flag. Release remains separate.

An earlier committed alignment through
`dd148481531a0a090780a2ade20588566db099a2` is recorded in
[the 2026-10-30 dd14848153 receipt](docs/internals/t3-upstream-sync-20261030-dd14848153.md).
Literal merge `e86962f1278340f6fdbdda071ebe1cc0a11aec22` has owned base
`51505395956e7dc959e00c868b10048a63f89946` (#707, which carries #694) and the frozen
official target as parents, retaining the 99 official commits after `6d450a4284`.
Upstream's server performance work is in; Scient keeps full SQLite durability, its
counts-free startup heartbeat, and its settings, sidebar-section and fork-history
additions on upstream's faster shapes. Upstream's migration 073 lands as Scient 077.
1Password secret providers stay behind upstream's off-by-default flag. Release remains
separate.

The previous committed alignment through
`6d450a4284852af137b2f3407fddd89eb76e7644` is recorded in
[the 2026-10-29 6d450a4284 receipt](docs/internals/t3-upstream-sync-20261029-6d450a4284.md),
stacked on #694. Literal merge `49d0d85dde06de7b398f4d117a098cd41fb862a7` has owned base
`abe2e529285a9b1b204e507d5673d2fd3dff5dbd` and the frozen official target as parents,
retaining the 44 official commits after `9826dbb990`. Scient keeps its Stable/Beta update
picker and adopts the updater's release floor and guarded downgrade; upstream's npm-based
fleet track switch is not adopted. Upstream's out-of-usage fallback, turning a thread
without a project into a project, local-first Git status and Electron 44.10.0 are in.
Immutable migrations (none added), cloud, telemetry, relay, mobile publication and
release controls remain. Release remains separate.

The previous committed alignment through
`9826dbb9904b2591bfbf60d1317486b59132f56b` is recorded in
[the 2026-10-28 8e76f945d2 receipt](docs/internals/t3-upstream-sync-20261028-8e76f945d2.md)
([Scient PR #694](https://github.com/ScientFactory/scient-desktop/pull/694)).
Literal merge `f3c25c6c49cf8cc3e76a61ddb71553ffb5029f2e` has owned base
`b3ea3c2fd48441e00f85247920decf96afcc1541` and the frozen official target as parents,
retaining the 102 official commits after `a56ecdafa7`; owned-main catch-up
`0f956df756f3c2a866b1d9df672ea4320728e3c7` includes `eaf4ccdd8e`; official extension
`05313ed5470d673fa4a51fcf394b59fe86267490` retains the next 53 through `9826dbb990`, with
upstream's grouped composer, the boring sidebar in place of the deleted legacy sidebar,
bounded history pages and Simlock as a Labs alpha. Update-time thread
continuation and thread-continuation gating are removed with upstream; thread links
use upstream's v2 format while older links still parse; upstream's peer links land
as migrations 074-076 with `scient_*` tool names; Labs keeps upstream's page.
Upstream's dead-code sweep also removes the Scient code that only it reached, and
every Scient React effect now states its reason. Native V2, immutable migrations,
storage identities and cloud, telemetry, relay, updater, mobile publication and
release controls remain. Release remains separate.

The previous committed alignment through
`a56ecdafa7c944286f3b45aa51486be4ffe079fd` is recorded in
[the 2026-10-27 a56ecdafa7 receipt](docs/internals/t3-upstream-sync-20261027-a56ecdafa7.md)
([Scient PR #684](https://github.com/ScientFactory/scient-desktop/pull/684)).
Literal merge `92002fb3417a5ccaaa5fbd1527578bb491a29464` has owned base
`d17d8f60cecccf6580a9f50c9672d0cd1e8ed3e9` and the frozen official target as parents,
retaining the 15 official commits after `e9236274a3`. A hung delegated-task stop
now times out so later runs can start; draft model reconciliation runs at app
start; the upload queue alone records finished draft uploads; Alchemy moves to
2.0.0-beta.84 while the relay deploy workflow stays disabled. Scient's release
runbook, Native V2, storage identities and cloud, telemetry, relay, updater,
mobile publication and release controls remain. Release remains separate.

The previous committed alignment through
`e9236274a3a6e0c731a7df4092db1e686f039068` is recorded in
[the 2026-10-27 4cb29a56f6 receipt](docs/internals/t3-upstream-sync-20261027-4cb29a56f6.md)
([Scient PR #678](https://github.com/ScientFactory/scient-desktop/pull/678)).
Literal merge `778edf4cf086b666c42964b409480ba0c2821982` retains the 92 official
commits after `dd5b5401e1`; official extensions `5331a9f1be`, `825bc88442`,
`cd1eeaa6e0`, `b229dcb1cf`, `a2fdbcf0b0`, `cde42c1b92` and `07694becc0` retain the next 7, 3, 8, 8, 1, 3 and 1.
Settings adopt upstream's single design with Scient rows placed in its groups; MCP
tools follow upstream's consolidated action tools; fx takes Scient's application
bridge; the web queue takes upstream's Send now action without reordering. Scient
keeps its file-save registry, reading-end policy, held-queue policy and tagged
mini-player content. Typecheck, lint, seam checks, affected suites, build and
desktop smoke pass; exact-head CI qualifies the PR. Owner visual acceptance and
release remain separate steps.

The previous committed alignment through
`dd5b5401e1f240f4314af29edf431369d182f386` is recorded in
[the 2026-10-26 receipt](docs/internals/t3-upstream-sync-20261026-10629afaac.md).
Literal merge `cd00c855fd6bc05f153e8390ee5dd9685e283186` retains the 192 official
commits after `5b35402623`; owned-main catch-ups `2f5ac15cf3` and `421f6276e2`
retain owned main through `b4966ac4eb916b183ca8c38a325e7ba5385d5fd1`; official
extensions `606c164fc9` (#672) and `c23258e6e7` retain the next 50 and 7
commits. Typecheck, lint, seam checks and affected suites pass; exact-head CI
qualified each PR. Its
[preceding receipt](docs/internals/t3-upstream-sync-20261025-5b35402623.md)
retains its own boundaries and evidence. Native V2, scientific capabilities,
immutable migrations, storage compatibility and cloud, telemetry, relay,
updater, mobile publication and release controls remain.

## Receiving T3 updates

Scient owns [contribution policy](CONTRIBUTING.md). Keep T3’s
`.agents/skills/contribution-triage/` out of the fork. It uses T3’s live rules
and exemptions to decide which pull requests to close.

The local alignment through `1ab2dfb5` is documented in the
[2026-09-17 review](docs/internals/2026-09-17-upstream-sync-dd9528a9.md). It adds the rich-text
composer default, multi-model thread creation in separate worktrees, automatic storage cleanup,
directory-safe file navigation, broader command-palette discovery, improved pull-request and chat
presentation, checkpoint and settlement reliability, Android Material surfaces, mobile worktree
handoff, dictation wake-lock behavior, mobile model favorites, and the preview-picker navigation
fix. Scient's owned update policy exposes Stable and Beta. Beta uses the isolated
`ScientFactory/scient-desktop-beta` artifact repository; Stable keeps its existing feed.
Legacy Nightly preferences return to Stable, and channel changes never enable downgrades.
Source, app identity and state roots remain canonical. Beta publishes automatically
when manually dispatched, without catalog notes, after CI, signing, updater and
artifact verification. Stable retains its production approval.
Scient's provider lifecycle, scientific surfaces,
identity, signed npm-pinned server runtime, durable server-authoritative queue, project-first
policy, state roots, and cloud/mobile publication holds remain.

Migration IDs are immutable local history, not an upstream synchronization counter. T3's multi-PR
migration is registered as Scient `53`, composer-context migration follows at `54`, and title-state
migration is appended at `55`. Retired development ID `50` is not reused. Never renumber recorded
steps to match T3. The receipt records compatibility tests and the remaining platform/manual gates.

The canonical procedure and stop conditions live in the
[T3 upstream alignment protocol](docs/internals/upstream-alignment-protocol.md). The short form is:

1. Refresh `origin`, the fetch-only `upstream`, open pull requests, branches,
   and worktrees before mutation.
2. Create a dedicated short-lived branch from the current owned `main`.
3. Merge one explicit official T3 range with its real Git history. Do not
   squash, replay, or manually rewrite ordinary upstream work.
   `pnpm alignment:start` merges the generated translation catalogs key by key
   for that merge only, then keeps T3 files Scient replaced (its PDF viewer)
   deleted. Extend a committed alignment with `pnpm alignment:extend`; an
   owned-main catch-up is an ordinary `git merge`.
4. Audit every protected divergence in the D4 bootstrap record: identity,
   state roots, protocols, preview partitions, telemetry/provider identity,
   OTLP, cloud/relay, service/updater/signing/publication, and workflow guards.
5. Resolve conflicts consciously, audit auto-merged overlaps, and document any
   changed Scient-owned seam. Keep feature work out of the merge.
   - Translation catalogs: review the keys both sides changed and the
     terminology warnings in the merge log (`git rev-parse --git-path
     scient-i18n-merge.log`). T3's wording wins unless Scient's uses a term in
     `scripts/i18n-scient-terms.json`. After the source is resolved,
     regenerate the catalogs (`vp run i18n:generate` in each app) and run
     `vp run i18n:check`.
   - Replaced T3 areas: check every incoming T3 commit that touches them
     (`pnpm alignment:plan` lists them) against Scient's implementation and
     record it as "Scient's reader already does this (test: …)" or
     "port: …".
6. Check every incoming T3 change under `docs/user/`, Scient's own public Help.
   If the behaviour it documents applies to Scient, update Scient's page in
   Scient's wording and terminology; never paste T3's wording or document a
   T3-only feature. Check whether the change reveals a Scient behaviour or Help
   gap, and record each decision in the alignment record.
7. Open a draft PR to start CI. Verify cross-client and persisted-state
   compatibility, check affected seams and test user-facing behavior in an
   isolated candidate app. Cover gaps in CI locally and get independent review.
8. Advance `integrationBase` only when the exact upstream ancestry is actually
   present in owned history and the resulting owned head has passed its gate.

The first 2026-08-07 refresh was one such bounded update. It required one small
Scient-owned adaptation because the upstream transfer-budget report exposed a
public `T3 Code` heading; the report now uses the `Scient` product label while
retaining T3 compatibility environment-variable names and repository
attribution. The upstream plan-to-chat, thread-pagination, orchestration,
connection, mobile, and CI changes remain ordinary T3 history.

The second 2026-08-07 refresh was conflict-free and required no Scient-owned
code adaptation. It received T3's plan-mode simplification, per-device provider
settings, and mobile connection visibility fix while preserving the candidate
safety envelope and visible Scient identity.

The 2026-08-09 refresh was also conflict-free and required no Scient-owned code
adaptation. It received the desktop preview-focus zoom fix, the mobile model
and thread settings sheet, the local provider-transcript usage page and its
pricing/chart correction, and persisted diff-panel display mode. The usage
surface reads local provider transcripts through the authenticated server
environment and sends only aggregated buckets and source diagnostics; it does
not authorize cloud publication or make scientific state canonical.

The later 2026-08-09 refresh received 20 more official commits. It preserved
both Scient's durable conversation-fork completion and T3's new archive/settle
session cleanup in the only product-code conflict. Scient deliberately did not
inherit two T3 contributor-trust entries, did not expose T3's live-data dev-DB
copy command, and kept the new hosted-web preview deployment disabled. A new
user-facing project-setting description was relabeled from `T3 Code` to
`Scient`; the compatible `t3.json` contract and official ancestry remain
unchanged.

The 2026-08-11 phase-one refresh received the stable `v0.0.33` line plus its
immediate release-preparation commit. It adopted the ordinary settings,
breadcrumb, confirmation, accessibility, theme, mobile, and security changes;
combined SVG sandboxing with Scient's range-capable asset/PDF seam; and kept
General Chat, local voice, and dropped-file bridges intact. Scient intentionally
did not activate T3's automatic mobile store/OTA workflow or its advisory
fingerprint-label workflow. At that checkpoint, the newer pull-request center
and later nightly commits remained a separate bounded phase.

The 2026-08-11 phase-two integration then received the pull-request center and
the rest of official T3 through `f5fce74169a5629f701aeb8c4535cab6f7bd3c92`.
It preserved General Chat file/PDF behavior, project-only PR/worktree guards,
Scient provider and release policy, and the shared General Chat sidebar row.
The merge reached owned `main` as `5fe83b7adddc6294ae733029d6a0ef2739171649`
and passed post-merge CI plus manual macOS UI acceptance.

The follow-up sync through `65b005f1` adds Shift-click creation in the current
project and Copy Thread ID. Of six upstream-touched paths, three overlapped
Scient changes, two merged automatically, and only `Sidebar.tsx` conflicted.
That conflict represented a real product distinction: one project is still a
multi-target choice when General Chat is available. The exception is isolated
in the Scient-owned General Chat module while T3's new helper remains
upstream-shaped.

The subsequent sync through `ac4780f4` receives T3's mobile composer and
interaction stabilization, hourly past-24-hour usage view, guarded App Store
version handling, and typography-reset correction. Seven of 58 upstream paths
overlapped Scient work; four merged automatically, including the General Chat
mobile mount. The three conflicts were existing release/dependency-policy seams:
Scient retained its disabled mobile-publication job and newer FFF search
dependency while adopting the rest of the upstream files. A focused upstream
typography test used the default value as its supposed changed value; Scient
corrected that characterization from 18 to 19 without altering product logic.

The follow-up sync through `2db08457f` receives theme-aware stage tokens and
OKLCH palettes, PR/Usage sidebar Back buttons, durable thread-error dismiss,
dropdown stacking above toasts, Windows drive-root and Azure DevOps SSH path
fixes, and clearer git action icons. Of 32 upstream paths, 12 overlapped
Scient work and five conflicted. Scient kept its minimal stage branding,
typography profile, and sidebar identity mounts while adopting the upstream
theme pipeline and footer navigation behavior.

The 2026-08-13 sync through `5015d7cf` receives 30 official commits, including
the maintained PR center, Open VSX theme discovery, assisted OAuth handoff
repairs, mobile title/list improvements, and composer/sidebar/diff stability.
Five textual conflicts retained Scient provider onboarding, identity, and
copy while adopting T3's layout and behavior. The merge also explicitly adapts
the new command subtitle for projectless General Chat and gives the Scient
Sources surface a launcher shortcut. T3's contributor-trust change remains in
ancestry without changing the Scient trust list.

The next 2026-08-13 sync advanced the literal T3 ancestry through `97db94c9`.
It adopts the bounded pull-request-panel viewport fix and its regression test
without changing any Scient-owned seam. Its record preserved the exact
remaining range that required conscious trust and instruction reconciliation.

The 2026-08-14 sync through `5304f3e9` receives that complete remainder plus
the following mobile and web improvements. It keeps T3's contributor and
process commits in literal ancestry while preserving Scient's trust list and
stricter rebase rule. T3's new mobile task-sheet architecture becomes the base
implementation, with General Chat restored only through its existing
projectless/environment contract. Scient's sidebar row remains shared between
project and projectless threads while adopting the new configurable
auto-settle-on-merge behavior. The approved Scient wordmark and stage artwork
remain authoritative at the identity conflicts.

The follow-up 2026-08-14 sync through `7e01d33f` receives T3's browser-ready
local-server discovery, Browser-panel favicons, quicker policy tooltips,
simpler desktop-update guidance, and smaller Windows asar packaging. Scient
keeps its approved relevant-versus-other server grouping on top of T3's deeper
server probe, preserves General Chat and Sources, and adds the existing PDF
canvas runtime to T3's new native external/unpack authority so packaged PDF
behavior is not lost.

The 2026-08-15 sync through `8c628f14` receives 22 official commits: mobile
composer, update, Live Activity, and active-turn reliability; desktop updater
and Windows server-tree improvements; remote-editor opening; terminal, git,
timestamp, pull-request, titlebar, tooltip, color, and input fixes. Scient
keeps its identity, projectless General Chat environment routing, provider and
PDF runtimes, publication gates, and owned release workflow. T3's AUR package
sources remain as inert ancestry, but Scient does not enable the AUR workflow
or advertise AUR distribution. The merge also supplies the Scient secret-store
composition required by T3's new agent-awareness path and preserves the PDF
canvas native external in the new Windows `server.asar` layout.

The follow-up 2026-08-15 sync through `6ae9662d8e` receives T3's dark-mode
theme-token specificity fix. Selected appearance themes again override the
generated root dark defaults. The merge was conflict-free; Scient typography,
stage artwork, and the rest of the inherited stylesheet remain unchanged. No
Scient-owned package under `apps/web/src/scient` changed.

The 2026-08-16 sync through `bab4b6f02b` receives 98 official commits covering
workspace-wide file drops, Markdown/file-link handling, command-palette and
sidebar refinements, preview and desktop interaction fixes, mobile themes,
provider and SQLite reliability, and resilient SSH startup. Twenty-seven
textual conflicts retained Scient identity/state/release safeguards, Quick Chat
and durable-fork routing, generated-image and static-analysis artifacts, and
disabled mobile publication while preserving the corresponding generic T3
behavior. A follow-up after that merge keeps Scient BiDi independent of T3's
`parseRawHtml` flag, restores Scient-owned contributor destinations, and tests
the Quick Chat projectless workspace sanitizer. The exact merge record
documents each protected boundary.

The 2026-08-17 sync through `c7e6d711d3` receives six official commits
covering the styled-tooltip lint migration, pull-request provider API budgets,
browser-access defaults and Integrations settings, context-meter alignment,
server-side agent-browser tool withholding, and legible pull-request review
verdicts. Four textual conflicts retained Scient's rich-chat instructions,
projectless Quick Chat, static scientific artifact preview, and multi-edge
preview resizing while composing the matching T3 behavior. Scient adopts T3's
tooltip primitive through one direction-aware portal seam and defaults agent
browser access to opt-in. The exact merge record also documents the post-merge
accessibility and deterministic-gate hardening.

The 2026-08-19 sync through `f2d5fc91e3` receives 30 official commits covering
desktop and preview lifecycle reliability, browser-tab audio, timestamped
pull-request settlement, opt-in provider probing, command-palette and mobile
polish, Clerk passkey fixes, coding-agent-assisted triage, and macOS launchd
service support. Eleven textual conflicts retain projectless Quick Chat,
Sources and scientific preview mounts, provider lifecycle controls, Scient
identity, and D4 service and release guards. The dormant service code uses
distinct Scient systemd and launchd identities, while service registration and
onboarding remain disabled. Orchestration V2 is absent from this official
range and remains excluded.

The 2026-08-20 sync through `beab6886f4` receives 19 official commits covering
composer state drawers, compact tool activity, workspace navigation,
pull-request and usage refinements, OpenCode skill discovery, stable Clerk
Electron dependencies, terminal-close confirmation, file refresh, and desktop
updater reliability. Seven textual conflicts retain Scient's projectless Quick
Chat, queue and steer flow, voice and provider-onboarding controls, Sources
actions, scientific preview anchors, BiDi and fork markers, sidebar identity,
and reading profile while using T3's new component structure. The D4 updater
guard remains effective within T3's new updater concurrency model.

The 2026-08-21 sync through `be7d35aaeb` receives 31 official commits covering
thread bootstrap retry, terminal clipboard and shifted-character fixes,
pinned-thread and reorder stability, per-environment sidebar provider icons,
stream-follow correction, preview rerender performance, UTF-8 HTML asset
serving, slash-command skill listing, Cursor provider default enablement,
HTTPS-default GitHub clones, editor deep-link tightening, and a CI
restructure. Five textual conflicts were composed: the CI workflow adopts T3's
parallelized suite, dedicated Rust job, gated macOS native analysis, and the
single `thread-transfer-results` artifact contract (which also repairs the
transfer-report publisher that Scient's shard-suffixed names had silently
broken) while keeping Scient's documentation fast path, brand check, runner
fleet, and release lanes; the server asset layer combines T3's charset header
with Scient's range-capable PDF/media seam; the sidebar keeps Scient's Quick
Chat seams on top of T3's jump-hint suppression and provider-icon resolution;
and the trust list took T3's superset before the owner reset it the same day
to the two deliberate entries described below. The merge also drops upstream's
removed `.plans/` planning docs per its new work-artifact policy; the content
remains recoverable from history.

The 2026-08-22 sync through `dedcd99a9d` receives 20 official commits covering
background thread creation on cmd+enter, follow-up push ordering, spaced
folder link clicks, wide ordered-list markers, external project icons,
client-origin thread analytics, oversized terminal-grapheme and search-query
crash fixes, SSH remote PATH restoration, and tailscale endpoint hardening.
Fifteen textual conflicts were composed: upstream's client-analytics plumbing
lands verbatim while Scient's fork completion gates stay in the dispatch
path; upstream's incoming migration renumbers to `042` because Scient's
shipped `041` is never reused; the composer assigns draft threads upstream's
background submission while server threads keep Scient steering; the markdown
link layer takes upstream's space-tolerant extraction with Scient's
decoded-key lookup and workspace-root resolution preserved; and the command
palette footer renders Scient's project actions through upstream's new footer
primitive. A pre-merge simulation under-predicted the conflict count; the
real merge's fifteen conflicts and all thirty-two auto-merged overlapping
files were audited against both parents with zero Scient seam losses. The
trust list remains the owner-set two-entry list; upstream's range touched no
governance files.

The 2026-08-23 sync through `b1670ac7d9` receives 16 official commits covering
workspace images, chat timeline and work-log recovery, appearance contrast,
Codex and Claude lifecycle fixes, provider-update recovery, remote default
branch discovery, explicit Codex feedback upload, settled pinned threads, and
faster release packaging. Eleven textual conflicts were composed. Scient keeps
its release authority, Quick Chat, fork serialization, browser-export RPC, and
rich relative-workspace image card while adopting T3's generic behavior around
those seams. The single semantic auto-merge conflict in `ChatMarkdown.tsx` was
collapsed to one renderer: T3 owns classification and generic loading, while
Scient's card remains only where its extra workspace actions apply. The exact
record distinguishes verified ancestry from the separately recorded upstream
review cursor.

The 2026-08-25 sync through `99960383d0` receives seven official commits
covering composer update-banner masking, same-release nightly version-skew
detection, usage-page loading alignment and token sorting, terminal-link hover
accuracy, Windows and spaced Markdown file links, and file-viewer-first agent
file links. The sole textual conflict keeps Scient's workspace-relative preview
route alongside T3's normalized Windows path lookup. A narrow compatibility
adaptation preserves the explicit workspace-HTML browser route while PDFs stay
on Scient's range-aware file surface. Scient identity, release commands, rich
Markdown, workspace images, scientific surfaces, provider lifecycle, cloud,
updater, and publication boundaries remain intact.

The follow-up 2026-08-25 sync through `1a4a7596c2` receives 11 official
commits covering server projection efficiency, lockfile stability, settled
thread shortcuts, batched macOS signing, linked pull requests, HEIC attachment
conversion, mobile device metadata, bounded Grok tool output, delayed shortcut
hints, disabled-Cursor probe avoidance, and migration-aware release acceptance.
Fifteen textual conflicts preserve Scient's immutable migration sequence,
workspace/fork projection contracts, rich Markdown and scientific surfaces,
shared sidebar row, release safeguards, and desktop identity while composing
the corresponding T3 behavior. The exact record documents two contract-level
omissions caught and corrected by the changed-test gate.

The next 2026-08-25 sync through `082e6ea521` receives eight official commits
covering macOS provider-CLI PATH inheritance, reconnect-safe runtime queries,
optional-provider upgrade recovery, label-triggered unsigned macOS previews,
dictation shortcut cleanup, grouped project renaming, system file-manager
reveal, and Claude compaction. Nine textual conflicts preserve Scient's service
identity, provider lifecycle, effective skills, rich Markdown and scientific
surfaces, queue and reconnection behavior, reading defaults, and release
authority. Scient extends the upgrade-recovery policy to its opt-in Droid
provider. Claude compaction was deliberately reversed in one traceable commit
until after the next release; the proposed 2026-09-01 alignment retires that
completed deferral without rewriting upstream ancestry.

The 2026-08-28 sync through `c8aba2587d` receives 25 official commits covering
provider model classification, Grok skills, reasoning, plans, usage and turn
reliability, Codex multi-agent and account-plan behavior, complete projection
replay, active-thread re-entry ordering, safer branch publication, a simpler
provider Settings editor, anonymous PR preview downloads, mobile refinements,
Clerk stability, and upstream test maintenance. Nineteen textual conflicts
preserve Scient's release authority, migration order, provider lifecycle,
passive-probe safety, account redaction, compact sidebar, awareness and voice
composition, and provider documentation. The exact record also documents the
three missing integration seams found and corrected by focused and complete
verification.

The 2026-08-29 sync through `660cddd3bc` receives 46 official commits covering
provider Settings stabilization, project model defaults, Codex sub-agent
models, OpenCode child lifecycle handling, WSL runtime caching, preview power
and OAuth fixes, environment-published themes, sidebar and keybinding polish,
retry and pull-request refresh reliability, mobile theme and Expo maintenance,
and composer spacing. Fifty-one textual conflicts preserve Scient identity,
state and migration compatibility, provider lifecycle, account redaction,
scientific and browser seams, analytics and trust policy, and manual stable
release authority. At that checkpoint, T3's generic file-attachment machinery
was held behind a compatibility gate. The owner subsequently clarified that
this was not an approved product restriction; the following alignment removes
it with tested consumer handling rather than waiting for identical mobile UI.
The complete gate found and corrected two semantic auto-merges in
desktop packaging and theme persistence, reinforcing the maintained alignment
protocol's requirement to audit overlapping files even when Git reports no
textual conflict.

The 2026-08-31 sync through `7880a6e58` receives ten official commits covering
nested Markdown images, video attachments, Grok model switching, preview/PiP
update efficiency, snooze choices, mobile runtime and tool presentation, and
dead-code cleanup. Ten textual conflicts retain Scient's rooted assets,
image actions, BiDi, Skills, and existing security and publication boundaries.
Desktop/web generic files are accepted without an extension allowlist; mobile
gets a named file-opening fallback without blocking on a generic picker.
Integrated inspection caught and fixed draft-thread inline image resolution
and authored centering. The receipt records the exact remaining queue/editable
fork limitations and manual/platform verification boundaries.

The additional 2026-08-31 sync through `e4f7b14fa` receives ten official commits
covering native mobile file picking/sharing and durable outbox ownership,
Codex file citations and template cards, inline image expansion, live workspace
panel refresh, repository-aware Git text, corrected Claude cache pricing, and
Windows PATH/setup handling. Ten textual conflicts preserve Scient image
layout and actions, rooted file access, Skills, and native watcher ownership.
Integrated desktop review verified image expansion and keyboard recovery,
append-only template actions, file citation opening, and automatic disk refresh.
Mobile publication remains disabled; native mobile and Windows runtime
qualification are not claimed by this desktop alignment.

The proposed 2026-09-01 sync through `0947c30e6` receives 43 official commits
covering unified composer/activity presentation, mobile voice/video/file
handling, native attachment viewers, richer image and GitHub-link rendering,
Settings and pull-request refinements, Electron/browser improvements, remote
cookie isolation, and server reliability and memory work. Twenty-nine textual
conflict/resolution paths preserve Scient voice, Skills, queue/steer, forks,
generic files, rich Markdown, rooted assets, provider lifecycle, identity, and
publication boundaries. A focused follow-up retires the completed release-only
Claude compaction deferral; another corrects an invalid compiled CSS fallback.
The exact receipt records the passed local gates and bounded desktop review.

The 2026-09-02 sync through `590a579f2` receives server-owned thread
settlement, bounded activity and usage processing, remote Claude model
discovery, preview and recording repairs, and focused desktop, web, and mobile
interaction improvements. Its exact receipt records the composition of
Scient's project, provider, state, and publication boundaries.

The proposed 2026-09-02 sync through `70cd258d8` receives 66 more official
commits covering host media and document preview, generic attachment
reliability, assistant citations, incremental projection and replay work,
provider and model correctness, shared cross-environment settings, remote
desktop update handoff, desktop activation, and broad chat, pull-request,
Files, mobile, and terminal polish. Eighty-three textual conflict paths keep
Scient's managed-provider lifecycle, rooted and host-file authority, lazy Files
tree, scientific surfaces, identity, storage roots, trust list, and manual
release workflow while adopting the compatible host mechanics. The exact
receipt documents the complete qualification and remaining platform/live-flow
non-claims.

The earlier 2026-08-12 record through `849bac894` remains preserved as the
partial checkpoint merged by PR #69. It covers the first 11 commits of this
same contiguous range; it is historical evidence, not the current cursor.

Synara is not a candidate remote. It remains a research donor and the
foundation of the separately supported continuity application. Valuable
Synara behavior must enter through a separately justified Scient-native lane,
never through a broad merge into this repository.

## Post-D4 Scient-owned feature seams

Scient's legacy-source reconciliation repairs stale V2 snapshots without replacing the live V2
database. Preserve its read-only original source, before-images, source identity boundary, separate
Scient migration ledger, and conflict versions. The `EventSink` transaction hook prepares recovery
events against current projections before appending them, so edits and interrupted retries remain
safe. Historical imports never acquire provider-session, queue, or checkpoint execution authority.
See [legacy migration and recovery](docs/internals/scient-legacy-orchestration-migration.md).

The agent-capability foundation keeps workspace authority under
`scient/projectScope`, not in T3's host project schema. Scient's existing
thread-queue migration remains 011; binding migrations occupy 012–013.
MCP uses the existing server with Scient-owned admission and request-local
`tools/list` filtering. Effect retains wire schemas and result encoding;
explicitly declared host tools keep their own policy. Preserve Browser snapshot
image responses and the transport-to-domain context projection. The Preview
error contract permits native caller identities without inventing provider IDs.
Provider adapters explicitly opt in only when their exact configured runtime can
attach Scient's thread-scoped MCP session. Omission fails closed: the service
does not mint a credential or advertise MCP-delivered Skills. Managed OpenCode
opts in; an externally managed OpenCode server does not.
See [workspace authority and agent capabilities](docs/internals/scient-workspace-binding.md).

Keep T3's PR linking, watch lifecycle and child handoff in
`packages/provider-core/src/server/runtimeInstructions.ts`. Scient prefers its
PR and CI tools and allows alternatives such as `gh` for ordinary work. When
waiting on a PR, including its CI, use the Desktop watch and end the turn.
This keeps monitoring visible and the thread free. An active watch survives a
wake. A standalone workflow has no PR to watch. Preserve this distinction in
the shared constant because some providers consume it directly. See
[Scient awareness](docs/internals/scient-providers.md#scient-awareness).

Scient's injected MCP connection is named `scient`, and the omitted-history
reader is `scient_thread_inspect` (upstream `t3_thread_read`). Scient's own
`scient_handoff_summary_read` pages saved handoff summaries that upstream's
reader omits. Tool descriptions, provider-qualified names,
generated handoff instructions and activity presentation use Scient identity.
Preserve this public boundary when adopting upstream toolkits. Historical
`t3-code`/`t3_` activity identities are normalized only for display; they are not
callable aliases. Credentials, capability grants, operation IDs, storage and
compatibility environment-variable names are unchanged.

Explicit Skill selections travel as optional `selectedScientSkillNames`
metadata through composer, turn commands/events, queue and provider preparation.
Do not infer them from augmented prompts, captured text or assistant plans.
Keep main's typed message context and legacy readers; queue support advertises
`threadQueueMessageContext` independently of immediate-turn support.
Preserve queue snapshot/journal migrations and attachment identity. Oversized
requests may omit optional Skill index entries, not selected user context.

The current native V2 projection supplies workspace authority and committed
revisions through `scient/projectScope/WorkspaceAuthorityProjection.ts`; missing
pre-cutover revision stamps fail closed. MCP projects authenticated context into
the shared domain admission boundary rather than reviving a V1 execution owner.
`scient_compute_inventory` is wired to the existing Compute gateway as bounded,
read-only discovery: it does not install, execute, select or attach a runtime or
project session, and a listed executable is not authority to launch it.
This adaptation does not merge the separate experimental Compute toolkit or
Analysis migration ledger, change scientific runtime/session/UI/history
ownership, or import unmerged V2 experiments.

Oh My Pi's external provider and Scient Agent share a Scient-owned RPC seam.
`packages/effect-omp-rpc` owns the wire client without Scient orchestration types.
`apps/server/src/provider/omp` owns process transport and session helpers;
`apps/server/src/provider/scient` owns Scient Agent's separate product target.
`apps/server/src/provider/Drivers/OmpDriver.ts` and `ScientAgentDriver.ts` create
`apps/server/src/orchestration-v2/Adapters/OmpAdapterV2.ts`, which adapts native
sessions and turns to V2. `apps/server/src/provider/OmpProvider.ts` owns
provider discovery and status; `apps/server/src/textGeneration/OmpTextGeneration.ts`
handles separate text-generation requests. `OmpManagedRuntimeActions.ts`,
`managedOmpRuntime.ts` and `ompManifest.ts` retain Oh My Pi's managed-runtime and
version-cap ownership. Sharing the RPC implementation does not merge the two
products' executable identities or state.

Native question publication stays in `orchestration-v2/scient-provider/NativeQuestionPublication.ts`:
the question item precedes its pending runtime request, and repeated notifications retain the
request's identity and response authority. `NativeSessionAdapterV2.ts` calls it through marked
seams; the MCP regression lives in `mcp/toolkits/thread/handlers.scient.integration.test.ts`.

Scient's native subagent observations and compact chat disclosure are gated by
`driverKind === "scient"` (and all-Scient groups in the renderer). Preserve the
separate assignment/label, observed-only progress/model/usage, sparse terminal
merging and stable native child artifacts. Optional aggregate wire fields belong
in the shared RPC decoder, not a second Scient transport. Do not broaden the
presentation cutover to Codex, Claude or external Oh My Pi during upstream merges.

`scient-omp-seams.json` inventories owned code and the anchored `upstreamMounts`
and shared `scientMounts`; shared integration points are not wholly OMP-owned.
The revision-7 analytics contract preserves `omp` and `scient` as separate bounded
categories instead of folding them into `other`. Its shared allowlist, conformance
generator and generated fixture are anchored `scientMounts`, not OMP-owned code.
Deploy the revision-7 gateway before releasing this producer; old `other` records
cannot be re-attributed. Analytics meanings and consent/content boundaries remain
in `docs/internals/scient-product-analytics.md`.
`scripts/scient-seam-check.mjs --base --head` checks this inventory with the
onboarding, skills, analysis and LaTeX seams in the upstream-provenance workflow.
Keep this RPC client separate from Pi's RPC client.

Single-child Stop eligibility is T3's `canStopNativeSubagent` in
`packages/contracts/src/orchestrationV2.ts`, shared by the lineage UI and server admission.
Scient adds Oh My Pi and Scient Agent to its `NATIVE_SUBAGENT_STOP_DRIVERS`; Claude workflow
stopping remains separate. The native adapter validates
the owning session and sends Oh My Pi's `cancel_subagent` with the task's protocol ID, leaving
the parent turn intact. Native lifecycle events own the resulting child state.

Scient also reads the Antigravity CLI's MCP configuration in
`apps/server/src/mcp/AgentMcpServers.ts` for explicit server import. Project
lookup failure in `ProviderSessionManager` skips connector delivery because a
project can exclude an otherwise shared account.

Scient Extensions owns `apps/server/src/scient/extensions` and
`apps/web/src/scient/extensions`. Connected services stay on the Scient server:
agents reach them only through the per-connector proxy route
`/mcp/connectors/<id>` with their existing thread-scoped MCP credential, and the
OAuth callback is `/oauth/connectors/callback`. Vendor credentials never enter
provider config, environment or transcripts. `ProviderSessionManager` adds the
granted connectors to the same MCP session preparation that delivers `scient`,
and each V2 adapter or provider package passes them in its own native form; ACP
sessions always use the stdio bridge. Provider plugin and MCP inventory is read
from the owning provider (Codex app-server, Claude session init) and mutated only
through that provider's own API. `scient-extensions-seams.json` inventories the
owned roots, the anchored `upstreamMounts` in upstream-owned files (RPC
contracts, authorization and instrumentation, HTTP and WebSocket routes, MCP
session registry, server secret store, provider registry, drivers, adapters and
provider packages, settings navigation and the chat header) and the shared
`scientMounts`; `scripts/scient-seam-check.mjs` checks it with the other
inventories. See [Scient Extensions](docs/internals/scient-extensions.md).

Overleaf's checkout barrier (`scient/workspace/CheckoutBarrier.ts`) wraps bulk
working-tree changes at marked `overleaf-checkout-barrier` seams: the Git driver's
method table in `GitVcsDriverCore.ts` (pull, branch switch and create-and-switch,
pull-request worktree refresh, worktree removal), `CheckpointServiceV2.restore`,
`GitManager`'s local pull-request checkout and storage cleanup's worktree removal.
When adopting upstream changes to those methods, keep each wrapper around the
method that changes files. See [Overleaf engine](docs/internals/scient-overleaf-engine.md).

Review previews preserve the source Git index timestamp when preparing a temporary
index for untracked files. A freshly timestamped copy can bypass Git's racy-clean
content checks and omit rapid same-size tracked edits. Keep the source index read-only,
retain split-index handling, and preserve the deterministic regression in
`GitVcsDriverCore.test.ts`; do not replace it with a timing delay or size-changing fixture.

`effect-codex-app-server`'s client runs the caller's `onTermination` hook and
then fails its own termination signal. Upstream's handler replaces the caller's
hook, so Scient's session cleanup never ran. The order matters: the signal can
retire the session and interrupt the hook. Retire the marked block when upstream
composes the two.

Unread-answer attention stays in Scient-owned `scient/answerAttention` modules.
Preserve the optional durable completion marker in shell/detail snapshots, its
shell-authoritative merge, and focus-aware read acknowledgement. The desktop app
icon badge counts the sidebar's unread threads through the sidebar's own predicates
and has one owner: `installUnreadAnswerBadge` replaces upstream's
`installNotificationBadge` in `DesktopIpcHandlers.ts`, answering upstream's
notification-badge channel without writing the app icon while keeping its
dismissal of pending notifications; upstream's favicon badge remains on the web. Queue/provider execution and the existing macOS
window lifecycle remain owned by their current systems. See
[answer attention](docs/internals/answer-attention.md).

Conversation forks are T3's `thread.fork` with Scient's `scient` boundary and workspace
options; the Orchestrator's one dispatch mount hands every fork that is not a side chat to
`scient-fork/ConversationForkDispatch.ts`, which uses T3's `ThreadForkService` to build the
thread. They keep server-owned boundary resolution, durable provisioning,
and provider-neutral context bootstrap. Preserve the shared
selection of submitted question-answer activities and independent file ownership;
T3's question submission path remains unchanged. Preserve the read-authorized
`orchestration.getForkOptions` and `orchestration.awaitFork` RPCs and the `threadForkOptions`
capability, receipt-less refusals of conversation forks, and the pre-send readiness gate.
Running local forks skip file capture; new-worktree captures retain exact attempt/ref/OID
ownership through rejection and restart. Checkpoint enumeration remains bounded and streamed,
and publication transfers only new staged objects while preserving connectivity and fsync.
Client retries retain one operation identity and draft across navigation and
transport failures. Thread routes must wait for authoritative detail rather
than infer deletion from an absent sidebar entry. See the
[fork maintenance contract](docs/internals/scient-fork-divergence.md) for
workspace fidelity, lineage links, provider selection, and recovery boundaries.

Handoff retention and delivery are separate Scient responsibilities. Keep frozen source
membership, copy-before-rewrite versions, user context presets, inert import/fork eligibility and
native delivery proof. Replace eager transcript copies and repeated body-bearing status records
with `scient-fork/ContextHistorySource.ts` and its bounded readers; preserve the independent
Scient migration ledger and old source bodies. Generic budget accounting, formatting and item
priority remain in provider-core. Source identity is private execution metadata. The decisive
behavior and resource contract is maintained in
[context handoffs](docs/internals/scient-context-handoffs.md), with actual default-composition,
legacy/rebuild, receiving-model and reservation-recovery witnesses beside the production owners.

For Antigravity, preserve the narrow input-limit check in `AntigravityTurnOutcome`
and the follow-up guard in `AntigravityContextRecovery`. A delivered rejection
with a measured full session can use the existing bounded recovery on a new
user message. Keep the pending-work guard and never replay the failed turn.

Scient layers two sidebar divergences beside T3's thread list: user-defined
sections with a Sections view, and a labelled New thread row below search that
replaces the header's New thread icon. Section membership is an optional
`sectionId` written by the Scient `thread.section.set` command (advertised by the
`threadSections` capability); like `thread.active.reorder`, it emits
`thread.meta-updated` with an unchanged `updatedAt`, so organizing never reads as
activity. Migration 058 adds `projection_threads.section_id`. Each environment's
server settings hold the catalog of its own sections, the built-in General group's
position and the opt-in empty-section cleanup; a thread's `sectionId` resolves only
against its own environment's catalog, so no client needs a primary environment to
show sections. Catalog writes carry the catalog they were based on, and
`updateSettings` applies them only while it still matches, so concurrent clients
never overwrite each other. Environment-local resolution lives entirely in
`apps/web/src/scient/sections` and added no upstream seams. The Sections view draws T3's thread groups through T3's own heading,
and a thread an agent starts begins in its launcher's section. Scient code lives under
`apps/web/src/scient/sections`, `apps/web/src/scient/sidebar` and
`apps/server/src/scient/threadSections`; upstream files carry `SCIENT-FORK`-marked
mounts. A few bindings change in place in `Sidebar.tsx`, along with the search field's class
list and the New thread icon's `hidden` attribute in `SidebarThreadHeader.tsx`, and
the undo-action union in `showThreadUndoNotice.ts`. New thread always opens the
"New thread in…" picker (`shouldOpenNewThreadTargetPicker` changes in place), which
keeps Add project above No project beneath the scrolling project list, so a project,
including the first, can be added from New thread; Shift+click and ⇧⌘N still start directly in the current project. The
Sections view reuses T3's rows, shelves and canonical manual order keys and never changes pin state.
The default Status sidebar and Sections view share the default-on **Keep active threads
near the top** preference. Placement is client-local, lives in `apps/web/src/scient/sections`
and `apps/web/src/scient/sidebar`, and never writes order keys on status transitions.
Manual drops update only the deliberate placement against canonical neighbours; Status
keeps the Working-section beta's own ordering while that beta is enabled. If T3 ships its own
grouping or collapsible shelves, reconcile against these seams instead of layering a
second grouping. Decisions, invariants and the full seam list are in
[sidebar sections](docs/internals/scient-sidebar-sections.md).

Antigravity's native runtime, profiles, callback handling, and auth controller remain
upstream-owned. Scient composes its qualified release source through
`scient/providerLifecycle/ScientAntigravityInstallation.ts` and its compact setup
through `AntigravityAcpLifecycleActions.ts`, retaining T3's installation service
identity and controller. Keep the bounded authorization-link handoff, safe failure
presentation/diagnostics, process teardown and publication guards. Scient plugin
projection lives under `scient/skills`; voice correction shares the existing guarded
generation runner. Retain these narrow mounts without forking the native engine.
Keep stream-json for explicit `agy` paths, unsupported targets and Intel Mac instances with
pre-migration sessions. Their continuation cursors cannot be used as ACP session IDs.
New instances follow T3's CLI targets. Preserve the profile link to `~/.gemini/config/rules`.
Scient qualifies the `antigravity` CLI through both installers, including native musl builds.
The old `antigravityAcp` entry is read-only for older clients. Prefer the verified feed CLI,
then the bundled CLI, then the bundled pair where no qualified CLI is listed
(`scient/providerLifecycle/antigravityAcpCatalog.ts`). T3's own CLI channel runs only where no
catalog is supplied. `startRelease` treats the CLI as newer than any paired release, and
`prepareAntigravityProfile` takes `nativePlugins` so a CLI launch skips Scient's projection.
T3 also removed harness support and rates Antigravity below 1.5 broken; Scient's manifest keeps
1.4.5 supported, and the driver, prompt and permission seams keep the harness path (its own
`yolo`/`auto_edit` modes, video linking, runtime-policy approvals when no native Auto is
offered). Google-account instances keep their sign-in in the instance profile (T3's
`SSH_CONNECTION` marker), and usage limits never read the agy CLI's shared OS keyring item, which
T3 offers only for Gemini Enterprise: on macOS the read waits on a Keychain prompt and holds a
file-system worker, which stalled the server's file operations.

Antigravity sign-in carries four marked seams into upstream-owned files. Three fix upstream bugs
worth proposing to T3:

- `linkAntigravityUserSkills` (`provider/antigravityAuthSupport.ts`) linked the private profile's
  `config/skills` and `antigravity-cli/skills` to `~/.gemini` even when those directories did not
  exist; on `session/new` the agent then fails every session with -32603. The seam calls
  `scient/skills/antigravityUserSkillLinks.ts`: link only an existing directory, remove a dangling
  link, and replace an empty directory the agent created once the target exists; a directory with
  content is never touched. One marked fixture line in `antigravityAuthSupport.test.ts` creates
  the CLI skill directory that upstream's test expected to be linked while missing.
- `prepareAntigravityProfile`'s browser-helper preflight ran on every launch, and its
  `timeoutOrElse` waited for the helper's teardown (`taskkill`, then an unbounded exit wait on
  Windows). The seam (`scient/providerLifecycle/antigravityBrowserHelperPreflight.ts`) keeps a
  success per helper executable and Node/Electron startup variables for the server process, and
  lets a timed-out teardown finish in the background, bounded by one forced kill of the helper,
  which a second marked line records as it starts. Creating the helper process is synchronous in
  Node on Windows and can still block the event loop once.
- `removeAntigravitySessionFiles` (`provider/acp/AntigravitySessionFiles.ts`) could not clean up
  after a failed `session/new`, which leaves `<session>.db-wal`/`-shm` and never reports the
  session id. The seam sweeps SQLite sidecars without their database
  (`scient/providerLifecycle/antigravityConversationSidecars.ts`).

Scient's native login also mounts stage deadlines, the saved-account handoff,
and fixed CLI problem categories from `scient/providerLifecycle/antigravitySignIn.ts`.
The renderer and server use the same response parser in
`packages/shared/src/scientAntigravityLogin.ts` so pasting a stale return URL
does not cost the one response the CLI accepts. The server rechecks every submission.
The lifecycle bridge reports the response deadline and confirmation separately.
A renderer can recover its own lost opening grant while the operation is current.
The disposable session publishes the model list first, then probes additional
thinking levels under the process owner. Keep Google's code flow on the native
CLI and the browser callback on the paired harness.

The fourth stays inside `AntigravityAuth.ts`'s existing marked failure block, which takes its
post-authentication message from `scient/providerLifecycle/antigravityAuthDiagnostics.ts` so the
lifecycle bridge can mark the failure `failedAfterSignIn`; the same module records the failed
ACP request in the local trace. Opening sign-in pages for the client that started them, and the
Settings row's one-click sign-in, live in Scient-owned web modules
(`scient/providerConnection/providerSignIn*.ts` and `oneClickSignIn.ts`), with one marked mount of
`ProviderSignInPageCoordinator` in each authenticated shell of `routes/__root.tsx`.
The server-side claim of a sign-in page adds one Scient RPC,
`server.claimProviderSignInPage`, declared in `contracts/src/scient/providerConnectionRpcs.ts` and
imported in its existing marked block of `contracts/src/rpc.ts`; its group entry, scope
(`server/src/auth/RpcAuthorization.ts`) and aggregate (`server/src/observability/RpcInstrumentation.ts`)
are each one marked line beside the existing provider-connection entries. Those existing
provider-connection entries in the three files are earlier unmarked Scient additions, to be marked in a follow-up.
The web defines its command in `scient/providerConnection/providerSignInCommands.ts`.
`components/settings/ProviderInstanceDetail.tsx` uses Scient's lifecycle hook to show
sign-in progress from the click and keep a failed setup visible after a healthy probe.
Its provider card gives the installation and account rows a shared header action slot.
The setup and authentication sections retain their own active prompts and cancellation.
The installer refreshes the managed runtime summary after changes made outside the
runtime manager so a catalog overlay cannot keep offering the installed update. See
[provider lifecycle](docs/internals/provider-lifecycle.md#opening-sign-in-pages).

One marked seam in `packages/provider-acp/src/server/AcpSessionRuntime.ts` keeps an agent that owns
its process tree attached on Windows: `ownDetachedProcessGroup` spawns detached only off Windows,
where `taskkill /T` already stops the tree. A detached agent has no console, so every console
program it starts opens a visible window; Antigravity's own inner process is one. This is an
upstream bug (T3's Grok uses the same path) worth proposing. In Scient's retained
`AntigravityInstallation.ts`, a runtime check that runs out of time reports that instead of the
install's catch-all disk-space advice.
The install check, model refresh (`AntigravityDriver.ts`) and sign-out (`AntigravityAuth.ts`)
allow 5 minutes instead of T3's 90 seconds, each in a marked line: the
official Windows agent unpacks about 7,300 files (320 MiB) into a fresh folder on every start, which
took about 35 s on a development machine and can exceed 90 s on slower disks.
The disposable Antigravity runtime passes its five-minute allowance to the
optional ACP `startupRequestTimeout` so the inner initialize and session RPCs
can use that time. Chat runtimes and other drivers keep the upstream default.

The regular primary desktop backend sets `SCIENT_DESKTOP_ANTIGRAVITY_BROWSER=1`.
Initial Google sign-in on this device can use the system browser with the
existing provider profile. Remote connections, named Chrome profiles and
reauthentication keep code entry. In development only an isolated fresh-user
app with `SCIENT_DEV_ANTIGRAVITY_BROWSER=1` opts in, using a separate
Antigravity profile. Stable agy 1.x
builds qualify for a probe from 1.6.4 on macOS and 1.6.5 on Windows. Recheck
file storage before widening that range. The actual ACP process must identify
itself as the matching CLI server and advertise agent-managed Google OAuth.
ACP has no separate automatic-return flag. If initialization fails, times out,
or disagrees with discovery, close the probe before starting code entry.
After handing off to the browser, only the user can restart with a code.
Catalog qualification checks the handshake and the CLI's advertised
`acp --login` fallback without requesting a Google account. This does not
prove a live callback. Only the interactive ACP process omits the synthetic
SSH marker and browser capture helper. The isolated Windows backend uses
worktree-local app data and the Windows system path.
The provider handles both Google return and code entry in its tab. No
callback URL or code is expected in Scient. Session verification still
starts a separate normal runtime with the same profile.

Antigravity reasoning presentation is a narrow client-side divergence. The shared
`packages/client-runtime/src/antigravityModelPresentation.ts` groups recognized
Google Gemini effort variants for the existing model and reasoning controls.
It does not replace T3's model catalog or ACP selection: choices, persistence,
and dispatch retain exact native IDs. Preserve this presentation seam in web
and mobile without moving grouping into the provider engine. If Google or T3
exposes native reasoning options, prefer those; models with native options
already bypass grouping. See [provider architecture](docs/internals/scient-providers.md).

Claude's health-check commands, `claude --version` and Scient's `claude auth status` gate, use a
20-second deadline instead of the shared 4-second probe deadline, in `SCIENT-FORK` regions of
`ClaudeProvider.ts`. The native CLI needs 2-4 seconds to answer on Windows. Drop the version-check
region once upstream gives that check an equivalent deadline. See
[Claude health check](docs/internals/scient-providers.md#claude-health-check).

Desktop/web also reconciles historical Antigravity family selections in unstarted
drafts against the instance's live native variants. Preserve its draft-store write,
reasoning and visibility checks, and started-session guard; a render-only alias can
resurrect the old ID after sending. No provider catalog or legacy cursor is rewritten.

Scient retired its projectless Quick Chat experiment. Every newly created
thread now requires a real owning project; the product surfaces, capability,
relocation command, and seam verifier were removed together. A migration
deletes threads that remain projectless at upgrade time and retries their
attachment cleanup after the transactional database step.

The repository contains literal history from the then-open T3 projectless-
thread PR `pingdotgg/t3code#5822`, but that commit is provenance for adopted
code, not a runtime or update dependency. Scient does not refresh from open PR
heads. Only an official T3 `main` merge enters through the bounded upstream
process. Immutable event decoders retain only the nullability required to
replay a historical thread that was moved into a real project before the
retirement. New thread commands continue to require a real owning project.

The exact #5822 snapshot and import merge are frozen as a historical exception
in `upstream-state.json` with `followUpdates: false`. The dedicated provenance
workflow rejects new non-official merge parents. Historical sync reports remain
the provenance record; there is no longer a live Quick Chat seam inventory.

T3 added a different scratch design on its official `main` as
`pingdotgg/t3code#13612`, integrated through `5cc99e1c23`. The owner approved it
in alignment PR #428: `SCIENT_DESKTOP_IDENTITY.projectlessThreadsEnabled` is true.
Unlike the retired Quick Chat experiment, every scratch thread has a real owning
project, the internal "No project" project, and its own plain subfolder under
`<data dir>/scratch`, stored in `worktreePath`. No null-project creation or old
relocation command is restored.

Scient's existing sidebar New thread row opens the shared "New thread in…"
picker with **Add project** above **No project**, both fixed below its scrolling
projects. The shared palette renderer keeps these actions in the same keyboard
navigation list. A separate dashed chat button on the left of the sidebar row
starts without a project through the same `useScratchProject` flow and current-
environment capability check. Shift+click still starts in the current project. The draft project picker can switch destinations before sending;
Scient omits the redundant "or start without a project" composer prompt. Shared
workspace admission accepts only a registered direct canonical child of this
server's scratch project, with verified non-Git evidence. It rejects the shared
parent, nested descendants, and symlink escapes, while retaining ordinary Git
worktree lineage and existing authority-generation/publication checks.

The upstream managed-folder service owns scratch advertisement, project creation and thread
allocation for RPC, MCP and launch. It withholds the capability when the configured root has
Git ancestry or inspection fails. Missing Git alone does not disable scratch: both unavailable-
executable and spawn-NotFound errors use canonical filesystem evidence limited to host-owned
scratch folders. Other Git failures remain closed, and failed admission is retried on the next
request. Clients gate on the advertised root, including remote/mobile entry points. The dev runner selects persistent scratch storage outside the
checkout without moving its existing profile; that selected parent must also be
outside Git.
Thread deletion retains scratch files. **Move to project** changes the
conversation's workspace and leaves files in place. **Turn into project**
with a destination moves the Scratch folder, its conversations and their
scheduled tasks into a new Scient project. Preserve the workspace lease,
Compute and terminal checks, recovery paths and session detachment on
upstream updates. Older clients without a destination keep in-place promotion.

Scient enables `createProjectFromNameEnabled` and advertises
`scientProjectsRoot` and `scientProjectTransfers`. Desktop and agent calls
use the same [project setup](docs/internals/scient-project-initialization.md).
Keep the user's visible name, default to `~/Scient Projects` and run the
Scient initializer. The upstream Git scaffold from `pingdotgg/t3code#14527`
still has its own contract and stays off for Scient projects.

Scient's first-run Getting Started flow is isolated under
`apps/web/src/scient/onboarding`. It reuses canonical provider, project, and
permission state and owns only local presentation and optional
preference records. The mounts include the empty chat, draft composer, project palette,
settings and route entries. Preserve those
mounts through upstream reconciliation;
`scient-onboarding-seams.json` is the machine-readable inventory. See
[Scient getting started](docs/internals/scient-onboarding.md).

Scient owns desktop dictation in the composer, comment and annotation fields and the Transcription
settings surface. `useTextFieldSpeech` and `PreviewAnnotationSpeech` keep T3's dictation for web
and select Scient's on desktop. The default `composer.dictation` chord is `mod+shift+space`, since
`mod+shift+d` is Scient's Duplicate tab. These use T3's environment speech service and native worker.
Electron owns microphone permission and old model file cleanup. ChatGPT
dictation uses the Scient adapter in the Codex driver. Preserve these mounts
during upstream reconciliation. See [Transcription](docs/internals/transcription.md).

Scient's comfortable-reading defaults reuse T3's appearance settings and font
application pipeline. Shared reading sizes and fixed-pixel/shadow-root exceptions
are routed through `apps/web/src/scient/typography/profile.css`; do not spread those
overrides across inherited components during upstream conflict resolution. See
[Scient typography profile](docs/internals/scient-typography.md).

Scient's bordered form controls indicate focus with a single border, retaining
upstream focus and validation colors. The owned override lives in
`apps/web/src/scient/presentation/scient-form-focus.css`, imported by
`scient-utilities.css` through its existing `SCIENT-FORK` mount in `index.css`.
Comboboxes reuse the input override; ghost selects and unrelated controls retain
their focus rings. Preserve this mount during alignment rather than deleting
ring classes from inherited components.

Composer collapse is opt-in in Scient: `composerCollapseOnScroll` defaults to
`false`. Upstream removed blur-triggered collapse; do not restore that obsolete
setting. Preserve saved scroll-collapse choices and the shared focus-scope marker
on Scient's provider onboarding popup. Keep the default in the shared settings schema.

Scient retains explicitly expandable Settings section navigation. Upstream's
flat navigation remains the base; `useScientSettingsNavigation` under
`apps/web/src/scient/settings` owns subsection definitions, expansion state,
visibility observation, and section jumps. It also decides which pages show: Voice only
in the desktop app, Accounts only where the server has it, and Secrets only where Accounts
does not hold it. `settingsNavigationIcons.tsx` there holds the icons of Scient's own pages.
`SettingsSidebarNav` only mounts them: the icon spread, the page and search filters, the
Accounts waiting mark and the outline slot. Preserve those mounts rather than restoring the
mechanics throughout the host component. The Settings route retains
`data-settings-page-layout` as the observer's root. Page changes do not automatically
open a submenu. Settings search, page routing, and shared sidebar primitives remain
upstream-owned.

Scient retains native Codex browser/device sign-in and its existing managed-runtime
lifecycle. Upstream `setupMode: managed` means ChatGPT subscription sharing; it
is separate from Scient installing a CLI. That capability remains dormant:
settings activation, driver creation, installer operations, remote handoff/profile
RPCs, and desktop callbacks reject before credential, browser or process work.
Its setup/coordinator UI has no active mount, and the dormant installer does not
probe PATH at startup. Persisted unsupported modes remain decodable and unavailable;
users can recover by switching to native/existing mode. Preserve these guards until
a separately qualified activation explicitly replaces them. Shared policy lives in
`packages/shared/src/scientCodexPolicy.ts`; backend guards live in
`apps/server/src/scient/providerLifecycle/codexSubscriptionSharingPolicy.ts`.

The shared provider detail view shows the signed-in email by default and lets the user
hide or reveal it. `ProviderInstanceDetail.scient.browser.test.tsx` covers the toggle
and connection setup for supported drivers. Keep T3's version label and launch settings
with Scient's managed runtime and assisted sign-in controls.

Pi's mark is Pi's own colour
mark in both web `Icons.tsx` (`PiIcon`) and mobile `ProviderIcon.tsx`, replacing
T3's monochrome glyph. When T3 changes these spots, keep its surrounding layout and
reapply only the marked lines.

Scient's model picker gives assisted provider setup an intrinsic, scrollable body independent
of T3's model-row content sizing. Preserve that branch when integrating picker sizing changes:
providers with no models still need install and sign-in actions. Setup eligibility is shared by
mouse and keyboard navigation, and returning to models reattaches list measurement. Provider
views keep their own lifecycle policy; Scient Agent reuses its existing account view in the
composer connection dialog. See [provider lifecycle architecture](docs/internals/provider-lifecycle.md).

Scient keeps ordinary browser interaction visually quiet: `PreviewView` shows
the control badge only during agent control. Preserve the underlying human-input
interruption and cursor behavior. The desktop preview editing-shortcut gate also
accepts non-Latin physical-key equivalents and both macOS shifted-paste chords;
native page handling and focused-guest checks remain authoritative.

LaTeX compilation is isolated under `apps/server/src/scient/latex` and
`apps/web/src/scient/latex`, with `packages/contracts/src/scientLatex.ts` and
`packages/client-runtime/src/state/scientLatexHttp.ts` as owned contracts and
transport. The pure source-preserving visual projection lives in
`packages/shared/src/latexVisual.ts`. Settings and installation helpers, file-editor
bindings, preview and glyph generators, and standalone selection qualification
are also Scient-owned files, enumerated in `scient-latex-seams.json`. The inherited-host seams are limited to file-preview
recognition, the file-panel surface mount, server config and service wiring, and
the contract and client export points. Future T3 merges should preserve those
narrow mounts rather than moving build coordination or toolchain discovery into
inherited T3 components. See [Scient LaTeX build](docs/internals/scient-latex.md).
Visual mode reuses the existing controlled file editor and save coordinator;
preserve the controlled-editor export and optional save debounce rather than
forking persistence. Its interaction host stays in the source-neutral PDF reader.

The workspace pins and patches `prosemirror-view@1.42.3`. Visual creates
thousands of block decorations on long papers. The patch skips repeated
inline scans on sets without inline decorations and reuses the child index
for ordered validation on large immutable parents. It affects Markdown and
other ProseMirror views too. When upgrading, check both JS entry points,
backwards lookups, mixed inline and block decorations, table navigation,
and the Visual typing benchmark. Remove the patch when upstream handles
both scans within the same interaction budget.

The same patch keeps a caret that a key moved when an update lands before the
browser's `selectionchange` for it. Upstream only covers a mouse drag in this
case, so a paging or preview pass that kept the document and the selection put
back the caret the key replaced. The next character then went to the old
place. For a visible text selection, the patched update reads that unread
selection in document positions before redrawing, writes it back after, and
has the observer read it in a microtask once the update is done: the event may
have fired while the observer was stopped, and waiting longer lets the next
redraw or the focus timer put the old selection back. An update that changes
the document or the selection still writes its own.

Page Up, Page Down, Home, End and arrow keys handled by the browser end
ProseMirror's focus repair. Otherwise its delayed callback can put the old
caret back even before the update, or its observer can mistake a move to the
start of the document for a focus reset. A new focus starts repair again.
`latexUnreadCaret.browser.test.ts` covers a caret, an extended selection, text
typed right after, a key right after focusing, and text redrawn around them.
Drop this part when upstream keeps unread keyboard selection changes.

Browser HTML-to-PDF export prints the selected live tab through its physical owner:
`apps/desktop/src/scient/documentExport` for native desktop tabs, or the environment's
`ServerBrowser` for streamed server tabs. Publication remains under
`apps/server/src/scient/documentArtifacts`, and browser actions and reader adapters
remain under `apps/web/src/scient`. Preserve the exact tab, navigation and environment
identity rather than reconstructing a URL in a different browser.

Agent-authored HTML builds use a separate authenticated document rail to reach the
hidden desktop renderer and generated-PDF surface. Its server owner is
`apps/server/src/scient/documents/DocumentHostBroker.ts`; its mounted client consumer is
`apps/web/src/scient/documentExport/documentHost.tsx`. The four typed document operations
use `documents.hostConnect` and `documents.hostRespond`, with independent host assignment,
pending requests and connection generations. Browser stickiness does not select a
document host. Requests are consumed directly from the subscription, so React batching
cannot drop requests before rendering.

Inherited-host seams remain limited to live-tab capture/navigation delegation,
browser-chrome actions, typed IPC/preload and RPC/authorization registration,
source binding after an inherited file-open succeeds, one global lifecycle-host
mount, one generated-PDF right-panel mount, and contract export points.
Printing, readiness, controlled-request policy, exact-file observation, update
coordination, validation, publication, Save Copy, and receipt behavior must
remain outside inherited T3 components. See
[Scient browser HTML to PDF export](docs/internals/scient-browser-pdf-export.md).

Document PDF export (project Markdown now, conversations with conversation
export) keeps capture and publication under `apps/server/src/scient/documentExport`,
the printable document page under `apps/web/src/scient/documentPage` with its own
`scient-document.html` entry, and the hidden renderer under
`apps/desktop/src/scient/documentExport`. Inherited-host seams are limited to the
second Vite build input, two RPC and authorization registrations and their
`ws.ts` delegations, the separate document-host rail, one optional desktop-bridge
method with its IPC channel, handler, and preload entry,
and contract export points. Rendering, readiness, request policy, capture,
validation, and publication must stay outside inherited T3 files. See
[Scient document PDF export](docs/internals/scient-document-pdf-export.md).

Files keeps the project boundary for workspace mutations. Preserve Scient's
viewer-only external text saves in `ws.ts` and `WorkspaceFileSystem.ts`, the
explicit host admission in `FilePreviewPanel.tsx`, and Markdown quoting on
both writable and read-only files. The connection and path rules live in
`docs/internals/scient-universal-file-opening.md`.

The rich Markdown editor is isolated under `packages/scient-markdown`,
`packages/scient-document` (its format-neutral session and persistence coordinator),
`apps/web/src/scient/markdownEditor`, `apps/web/src/scient/presentation`, and
`apps/server/src/scient/markdown`, with `packages/contracts/src/scientMarkdown.ts`
and `packages/client-runtime/src/state/scientMarkdownHttp.ts` as the owned files
outside those roots. The inherited-host seams are limited to the paired view mount, eye switch
and Source editor bindings in `FilePreviewPanel.tsx`, the Files bar's New menu and a
folder's New document in `FileBrowserPanel.tsx` (see "Side panel and Files bar"),
a generic current-file control slot in
`FileBreadcrumbNavigator.tsx`, the pending-departure calls in `ChatView.tsx`,
typed workspace operations in `WorkspaceFileSystem.ts`, RPC, and contracts,
the `dir` prop on T3's `chat/MarkdownCodeBlock.tsx`, mounted in
`ChatMarkdown.tsx` and read-only Mermaid error fallbacks, optional
positioner props on `ui/menu.tsx` and `ui/popover.tsx`, `useMediaActionUrl` in
`MediaActions.tsx`, and in `index.css` an additive trailing block and two Markdown
code-block tokens beside `--code-background`, plus marked
in-place changes to inherited chat-Markdown rules: the reading-size token block,
four `font-size` values (footnotes, footnote reference, inline code, table), the
heading sizes and the collapsed-table truncation (#393). Each is inside a
`SCIENT-FORK` region. Source projection, the save queue, command policy, nested-node
behavior, and Markdown transport must remain outside inherited T3 components. See
[Scient rich Markdown editor](docs/internals/scient-rich-markdown-editor.md).

The browser test project in `apps/web/vite.config.ts` forwards the strict
Markdown benchmark flag to Chromium. Without it, the CI command silently uses
the local timing limits. The alias in the same file gives the page and Markdown worker
the same DOM-free `decode-named-character-reference` implementation.
The browser export touches `document` at module initialization. Keep the
worker test for named entities and verify the production worker when
updating Vite or the Markdown parser.

The existing micromark patches also keep large inline and table edits scalable.
Merge adjacent data tokens in a single pass. Index table edits by position
so adding a cell does not rescan the earlier edits. Track the current row and
index its literal ranges so math inside code or a link destination stays literal.
Check `ledgerParse.test.ts` against the installed dependencies on updates.

The `@pierre/diffs` patch adds an opt-in `externalHistory` editor option.
Paired Markdown Source uses the document's undo history. Preserve exact-text,
version and composition checks when applying outside edits. Other editors
still use Pierre's native history.

Pierre retains the logical caret when a virtualized row is offscreen.
The browser selection may point elsewhere until that row is mounted. T3
#39681 protects a drag whose anchor disappears while the window shifts.
A quick click can finish before the browser reports the new selection.
In that case the previous caret must never suppress the new click.
Keep each press separate, let browser navigation take over from a pending
focus request and ignore a delayed notification of the editor's own caret
write if the keyboard has already moved the selection. A native selection can
change before its notification arrives. After a plain or Shift click or a
browser navigation key, read it before handling an editor command, starting
a composition, typing, cutting or pasting. For a late touch or pen click,
accept the browser selection only inside the tapped editor row. A cancelled
touch or a pen lifted without selecting must leave the offscreen caret protected.
Run `pierre-editor-offscreen-caret.browser.test.tsx` and the window-shift
drag tests in `FilePreviewPanel.browser.test.tsx` together on upgrades.
On a dependency update run `pierre-editor-external-history.browser.test.ts`
against the installed package, including keyed session reuse in both modes.

LaTeX Source saving shares the Scient-owned document session and
`apps/web/src/scient/markdownEditor/persistence/markdownPersistenceRegistry.ts`.
The registry selects conflict-only reconciliation for LaTeX and keeps one saver
per file; it is also classified in `scient-latex-seams.json`. Preserve this shared
ownership rather than adding a second LaTeX saver in the inherited file panel.

Markdown file quotes deliberately extend the inherited assistant Cite flow.
Preserve the concrete `FileCitation` variant and `composerCitations` helpers,
the shared composer node/comment and selection toolbar, and the small source
capture/reveal mounts in `ChatView`, `FilePreviewPanel`, and the right-panel
store. Source mapping and editor interaction remain in `scient/markdownEditor`;
assistant v1 links and timeline navigation keep their original semantics.
Provider expansion, prompt previews, and mobile fallback must handle both quote
types. Do not reinstate an assistant-only parser in these shared entry points
or turn file citations into file-read operations. The rich editor remains lazy.

Mermaid syntax recovery stays inside the Scient-owned diagram runtime, shared
by chat and file previews. Preserve its original-first, single-candidate render
gate and original source/error fallback. Recovery never rewrites messages or
files; syntax-aware family rules preserve opaque content and refuse semantic
guesses. Explicit recovered-source copy is separate from canonical source and
citations. See [chat diagrams](docs/internals/scient-chat-diagrams.md).

No upstream update authorizes public release, live cloud, mobile publication,
production credentials, or user-data conversion. Those remain separate Scient
gates even when inherited T3 code contains the capability.

## Scient-owned release seam

The stable release graph is separate from inherited T3 publication. Scient
does not enable T3's tag/nightly workflow, npm publication, relay deployment,
hosted-web aliases, or release bot. The owned manual workflow packages the
exact promoted Scient tree, embeds the owned updater repository, and
distributes the exact server runtime as a GitHub release asset.

The inherited marketing workspace runs Astro directly for development and builds.
Its upstream installer-staging hook and T3 `install.sh`/`install.ps1` launchers
remain absent; Scient's release assets and pinned server launchers own distribution.

Scient exposes Stable and Beta desktop update tracks. Stable retains its owned
feed; Beta uses the isolated `ScientFactory/scient-desktop-beta` artifact
repository and separate publication gates. Preserve the explicit saved
preference, empty-Beta handling, integrity checks and non-downgrade policy.
Legacy Nightly preferences migrate to Stable without enrolling users in Beta;
non-Beta builds default to Stable. Keep T3's internal channel contracts where
the owned implementation consumes them, without exposing a Nightly choice or
forking Electron discovery, download and installation.

The downloaded-update notification links to the exact version using
`scientReleaseRepository` in `packages/shared/src/scientRelease.ts`: Stable
versions use the owned desktop repository and Beta versions use its isolated
Beta artifact repository. It must not combine a Scient version with T3's
release repository. The brand
guard rejects upstream release links on active product surfaces; source
attribution and donor-only surfaces remain allowed. This presentation seam
does not change update-feed configuration, download, or installation behavior.

The owned release seam also verifies a complete cross-platform updater asset
set, manifest sizes and SHA-512 hashes, final native signing evidence, and an
exact source-commit handoff before publication. Signing credentials are scoped
to their operating-system jobs, and release-owned actions are commit-pinned;
these guards must survive future T3 workflow refreshes.

Production identity is a conscious Scient divergence: the package uses the
canonical Scient bundle ID and protocol while retaining the established
`scient-next` user-data location for compatibility. Future upstream merges must
not restore T3 publication authority or a dependency on `t3@<Scient version>`.
The server archive ships a `scient` command beside the retained `t3` one, and
user instructions name `scient`. SSH launches run only the pinned Scient server
release through that command (`packages/ssh/src/tunnel.ts`); they must not fall
back to `t3@latest`, `t3@nightly`, or a `t3` already on the remote PATH.
SSH launches also use Scient's remote home `~/.scient-next`, never T3's
`~/.t3`: the launcher adopts only a server whose runtime record is in that
home, and pairing, stop, log and archive-runtime paths live there too. A launch
that finds no `~/.scient-next` but a `~/.t3` database stops before creating
anything; the desktop then runs a separate SSH step with its own budget that
copies an earlier Scient home's `userdata` out of `~/.t3` once
(`packages/ssh/src/scientRemoteHome.ts`), and launches again. It copies only
when the migration ledger records a Scient-only migration, after stopping the
server this launcher started there (once its process identity is confirmed),
while holding that home's ownership lock, through SQLite's backup API, and
never through symbolic links. A host's preparation runs as a job the SSH
environment manager owns (`packages/ssh/src/scientSshPreparation.ts`); saved
connections pass the `boundedWait` ensure option so a retry waits for a running
preparation only up to a bound below the renderer's attempt deadline, while
adding a host still waits for the whole preparation. The steps after that wait
(readiness, pairing) are not bounded by it.
Worktrees, projects and scratch folders stay in place because the database and
Git refer to them by absolute path; the data in `~/.t3` is left in place. Upstream
merges must not restore `~/.t3` paths in these scripts. The
Codex desktop handoff and its return addresses use Scient's registered
`scient://` schemes, never `t3code://` or T3's hosted origin.

T3's mobile workflows (`.github/workflows/mobile-*.yml`) keep their structure but
run only when the owner sets repository variable `SCIENT_MOBILE_RELEASE=true`;
the fork-preview and APK-mirror workflows need their own variables as well. They
use GitHub-hosted runners with the Actions cache instead of Blacksmith sticky disks,
take Scient's Expo project from `T3CODE_EAS_OWNER` and `T3CODE_EAS_PROJECT_ID`,
and keep a development client as a run artifact because Scient has no shared
native-client cache. Upstream refreshes must not restore the `pingdotgg/t3code`
guards or Blacksmith labels. The hosted web build writes the phone app's
`.well-known` link files (`infra/scient-web/well-known.mjs`): only `com.scientfactory.*`
identifiers, with Android fingerprints from build-time variables. See
[Mobile release](docs/operations/mobile-release.md).

Native helpers ship as `scient-resource-monitor` (`.exe` on Windows),
`scient-kde-snap-shot`, `scient-hyprland-snap-shot` and `scient-browser-secret`,
because process lists such as Windows Task Manager show those names.
Upstream files spell the names in place, like other user-visible renames. The Rust
crates keep T3's package names and `Cargo.lock` entries; a marked `[[bin]]` in
each manifest sets the file name, so T3 dependency updates still merge cleanly.
`scripts/scient-release-machinery.test.ts` checks each lookup, build, release and
packaging site, and fails on a `t3-*` helper name outside marked migration code,
so an alignment that brings a new helper path must use the Scient name. Capture setup reports a helper installed under T3's name
as needing an update, and deletes it on reinstall or removal. Development
checkouts look only for the Scient names, so rebuild older local helper builds.
The Wayland layer namespace `t3-snap-shot` and the portal shortcut id
`t3-snap-shot-<hash>` keep T3's names: renaming them would drop users'
compositor rules and approved shortcuts.

The Overleaf engine owns `apps/server/src/scient/overleaf` and its
retained mutation implementation in `apps/server/src/scient/workspace`. Its
`WorkspaceFileSystem` methods share physical-file publication ownership with
editor saves. Desktop resources carry `scient-file-publication` for retained
publication and Overleaf volume probes. Keep it outside ASAR and resolve it
only from the server host. Preserve
journaled recovery across app updates, including review of ambiguous publication
boundaries. Its routes (`scientOverleaf`, `/api/scient/overleaf/v1/*`) are a
Scient group in `packages/contracts/src/scient/environmentHttpGroups.ts`, with
contracts in `scientOverleaf.ts`; the only edits to shared files are the marked
group registration in `environmentHttp.ts` and the export in `index.ts`. See
[Overleaf engine](docs/internals/scient-overleaf-engine.md).

## File-tree bidirectional labels

The locked `@pierre/trees` dependency carries a narrow rendering patch at
`patches/@pierre__trees@1.0.0-beta.6.patch`. Its normal middle truncation splits
a name into separately laid-out halves, which changes the reading order of
Hebrew and mixed-direction names even without overflow. Tree labels containing
Hebrew, Arabic and the supported RTL Unicode ranges instead keep one isolated
text run with automatic base direction and native ellipsis. The tree's icons,
indentation, row actions and raw paths retain their existing layout and identity;
LTR names retain extension-preserving middle truncation. Flattened directory
segments use the same label policy.

Preserve this correction for Files and the diff tree when updating the library,
or remove the patch only after its replacement keeps the same geometry,
truncation and selection in a real browser. Reversing filenames or
setting the whole tree RTL is not a substitute for preserving each name's bidi
paragraph.

## Selection action placement

Word and PDF use T3's placement below the selection or above it when space
is tight. The release point sets the horizontal position after a drag.

For a selection without a release point, `resolveSelectionToolbarPosition` keeps
the source's left edge and prefers below. This keeps the actions clear of the
Markdown formatting bar above the selection. Near a viewport edge both bars can
still land on the same side.

Rendered Markdown gives each selection bar a persistent container under the window's
popup root. Keep the optional `container` on `SelectionCitationToolbar` when syncing T3.
Removing a bar directly from the body on the first keystroke forced Chromium to
recalculate styles across long documents. Other callers keep their usual portal.

## Finding words across PDF lines

Scient keeps PDF.js Find for native and OCR text. The legacy viewer patch calls
`ScientPdfFindController.prepareFindText` once per page before PDF.js removes
line ends. A soft hyphen stands for a wrapped word's hyphen, so either spelling
matches while the text layer keeps the original offsets. A zero-width space
lets Latin text and numbers wrap into Japanese or Chinese with either query
spacing. Explicit blank lines stop a match. PDF.js sometimes emits only one
line end for a visual gap, which Find treats as an ordinary wrap. Keep these
rules when updating PDF.js. Check `pdfFindController.browser.test.ts`,
`pdfRuntime.find.browser.test.ts` and `pdfOcrFind.browser.test.ts` against the
installed viewer.

## Typing beside an open PDF

The web client's PDF.js 6.4.299 carries `patches/pdfjs-dist@6.4.299.patch`.
It also guards a DOM update in the legacy viewer that Scient imports. On every `keyup` and
`selectionchange` in the app, TextLayerBuilder re-appended each text layer's
`endOfContent`. PDF.js's DrawLayer observes that move and reads
`Selection.isCollapsed`, which forces a full layout, so typing in chat beside a long
PDF paid for a document layout on every key. The patch skips the move when the
node is already last. PDF.js main still has the unconditional append. Keep the
patch until an upgrade includes an equivalent fix.

## Side panel and Files bar

Scient's side panel replaces T3's tab bar look, its empty state and its file
toolbar. The behaviour lives in `apps/web/src/scient/rightPanel`, `scient/files`,
`scient/browser` and `scient/presentation`; T3 files keep short marked calls,
guarded by `scient-side-panel-seams.json`. Without `onAddNewTab`,
`RightPanelTabs` keeps T3's "+" menu, empty state and scroll arrows; Scient's tab
look applies either way.

| Piece                    | Owned in                                                                                                           | Mounted in T3 at                                                                                                    | Removed from T3's version                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Tab strip                | `rightPanel/tabStrip.ts` (`SCIENT_PANEL_TAB_CLASS`, `useScientTabStrip`), `presentation/scient-panel-tabstrip.css` | `RightPanelTabs.tsx`: tab classes after T3's own (later classes win), `data-scient-tabstrip`, `data-scient-surface` | Scroll arrows give way to the all-tabs menu (`AllTabsMenu`)                                 |
| New tab page             | `rightPanel/SurfaceLauncher.tsx`, `ScientNewTabButton`, `useScientRightPanelOpeners`                               | `RightPanelTabs.tsx` (launcher instead of `RightPanelEmptyState`, "+" outside the scrolling list), `ChatView.tsx`   | The "+" menu; an open, empty panel always shows a New tab                                   |
| Tab shortcuts, duplicate | `rightPanel/usePanelTabShortcuts.ts`, `panelTabCommands.ts`, `panelTabDuplication.ts`                              | `ChatView.tsx` (`...panelTabs.shortcuts`, `onDuplicateSurface`), `RightPanelTabs.tsx` tab menu "Duplicate"          | —                                                                                           |
| File list beside a tab   | `rightPanel/PanelFilesColumn.tsx` (`PanelFilesLayout`, `PanelFilesToggle`, `usePanelFilesOpen`)                    | `ChatView.tsx` around the panel content, `RightPanelTabs.tsx` Files button                                          | `FilePreviewPanel.tsx`'s own file-list toggle and its storage key                           |
| Files bar                | `files/useScientFolderActions.tsx`, `files/FileBrowserToolbarActions.tsx`, `WorkspaceFilesMenu`                    | `FileBrowserPanel.tsx` toolbar and folder right-click menu                                                          | `RefreshFilesButton`, the expand-all button (both in the Files menu), the old create button |
| Tab Back and Forward     | `rightPanel/tabHistory.tsx`                                                                                        | `ChatView.tsx` (`useRightPanelTabHistory`, renames carry history), `FilePreviewPanel.tsx` toolbar                   | —                                                                                           |
| Browser control chip     | `browser/BrowserControlChip.tsx`                                                                                   | `ServerBrowserSurface.tsx`; `otherViewers` in `ServerBrowser.ts` and `serverBrowserStream.ts`                       | T3's control status row (`previewStreamControlLabel`)                                       |
| Browser history link     | `browser/useBrowserHistoryProjectLink.ts`                                                                          | `ChatView.tsx`                                                                                                      | —                                                                                           |
| Tooltip timing           | `presentation/AppTooltipTiming.tsx`                                                                                | `main.tsx`, around `<AppRoot>`                                                                                      | —                                                                                           |
| Icon weight              | `presentation/scient-icon-weight.css`                                                                              | stylesheet only; `PanelLayoutControls.tsx` sets its maximize glyph's stroke                                         | —                                                                                           |

When aligning, check:

- **App-wide effects.** Tooltips open after 0.1s, and at once while moving between
  controls, everywhere; a place that sets its own timing keeps it. Lucide icons
  drawn 16–18.5px wide take a 1.75 stroke; an icon with its own stroke class or
  width, or marked `data-preserve-icon-weight` (on the icon or its parent), keeps its weight.
- **Shortcuts T3 may also claim.** Scient adds `rightPanel.nextTab` (Ctrl+Tab),
  `rightPanel.previousTab` (Ctrl+Shift+Tab), `rightPanel.duplicateTab` (⌘⇧D),
  `rightPanel.toggleFiles` (⌘⌥⇧E, beside T3's maximize on ⌘⌥E), and ⌘T (`rightPanel.new`)
  for a closed panel; the server's keybindings migrations give existing configs the
  closed-panel rule and move unchanged Files and maximize rules to these keys. ⌘[ and
  ⌘] (T3's `navigation.back`/`forward`) belong to a file tab's own history while the
  keyboard is in it. If T3 binds any of these, decide which command keeps the key.
- **`otherViewers`.** The server browser now tells each window how many others watch
  the page, so the one in control sees that another waits. Keep the field if T3
  reshapes the control payload.
- **A T3 bug fix to retire.** `useBrowserHistoryProjectLink` restores the call T3's
  orchestrator rewrite (upstream `de34391427`) dropped, which filed browser visits
  under the thread's project. Remove it and its mount once T3 makes that call again.
- **New tab page letters.** `composerFocusRedirect.ts` leaves `[data-scient-launcher]`
  out of the composer's typing redirect, so the page's letter shortcuts reach it.
- **User docs.** `docs/user/keybindings.md` (these shortcuts) and `docs/user/devices.md`
  (Device under More on the New tab page) carry no markers, like the rest of
  Scient's lines there.

## Add project paste

The Add project box starts with the home folder (`~/` until the environment resolves it) or the
configured base folder. Upstream's input only ever joins pasted text to that, so pasting
`/Users/dana/thesis` gives `/Users/dana//Users/dana/thesis`, a missing folder inside home that
Add project creates empty. The marked `onPaste` seam in
`CommandPalette.tsx` replaces the box when `resolvePastedBrowsePath` sees a full path, and leaves
every other paste and all typing alone. Drop the seam if upstream fixes this in their picker.

## Browser downloads and composer focus

Scient attributes a download to the last person or agent to act in that tab. An agent's
navigation or press can start a slow export. Reading a page does not claim its downloads.
The main-frame preload cannot see a press inside an embedded viewer. The browser host also
listens for native mouse presses, touch starts and activation keys. The same guard filters out
the agent's own input.
Only the person's downloads go to ~/Downloads. Keep the guest's input reports asynchronous
and test the native PDF viewer separately, since the guest preload does not run inside its
out-of-process frame.

The person's downloads are listed in the browser toolbar ([Help](docs/user/browser-downloads.md)).
T3 shows each one in Finder instead. `apps/desktop/src/scient/browser/downloadList.ts` owns the
rows, the saving and the history; marked blocks in upstream files connect it:

- **A person's file never arrives in Playwright's folder.** Playwright deletes that folder when the
  tab's connection ends, while Chromium keeps downloading and still reports success, so the file
  was lost without a word. `DesktopBrowserHost.placeDownload` takes a `stagedPath` in the desktop's
  own state folder and then hands Playwright a link or copy, for an agent waiting on the same file.
  An agent's own download still goes straight to Playwright's folder.
- `Manager.ts` passes each partition to `BrowserDownloads.follow`. A row belongs to its partition,
  so a cleared profile starts an empty list and undoing that brings the old one back.
- `DownloadCopy.ts` shortens names a disk would refuse and creates a missing Downloads folder.
- `PreviewChromeRow.tsx` and `PreviewView.tsx` place the arrow and the **Downloads** item in More.
- `BrowserDownloads.tsx` asks for a verified local path only on an explicit preview. `PreviewView`
  opens a kept file tab for the local environment. A remote project never receives a local path.
  Files and Downloads share the native app lookup and launcher in `packages/shared/src/hostOpenWith.ts`.
- `downloadOpenPolicy.ts` uses the viewer's `filePreviewKind` for dedicated previews. It excludes
  active content and restricts the generic text fallback to known text and data formats. The list
  of types that can launch another app stays separate, even when Scient adds a viewer.
  Electron 44 sets no quarantine mark on macOS, so a downloaded program would run without
  Gatekeeper asking.

`apps/desktop/scripts/browser-download-smoke.mjs` runs this in real Electron on all three systems.

Two marked focus seams keep the caret where the person is typing:

- `ChatView.tsx`, the thread-open effect: a new thread, or closing the terminal, focuses the
  composer as in T3. The same thread re-resolving (a reconnect) focuses it only when
  `shouldRefocusComposerOnWindowFocus` allows, so a browser page, field or editor keeps the caret.
- `ChatComposer.tsx` `insertVoiceTranscript`: a transcript lands seconds after recording, and it
  takes the caret only if focus is still in the composer or nowhere in particular.

## Google sign-in in Scient's browser

Google refuses sign-in inside Electron, so Scient stops its sign-in pages and explains them
([Accounts internals](docs/internals/scient-accounts.md#google-sign-in-in-scients-browser)).
The logic lives in `apps/desktop/src/scient/browser/googleSignIn*.ts`; marked blocks in upstream
files only connect it:

- `preview/BrowserSession.ts`: each preview partition installs `guardGoogleSignIn` (it owns the
  session's `onBeforeRequest`; Electron allows one listener per event).
- `preview/Manager.ts`: the tab's failed load gets an agent-readable description and emits
  `DesktopPreviewSignInBlockedEvent`; popups are watched; in-page navigations check for Google's
  refusal; `subscribeSignInBlocked`.
- `ipc/channels.ts`, `ipc/methods/preview.ts`, `preload.ts`, contracts `ipc.ts`: the event's
  channel and `onSignInBlocked`.
- web `ElectronBrowserHost.tsx` records it once per hosting window; `PreviewView.tsx` shows the
  recovery instead of the generic unreachable page.

## Browser import: cookies left behind

Marked blocks say why an import copied less than it read, chiefly Windows' app-bound (`v20`)
Chromium cookies, which Scient doesn't try to bypass
([browser import](docs/user/browser-import.md#when-some-cookies-cant-be-copied)):

- contracts `browserImport.ts`: the `appBoundEncryption` unavailable reason, the `writeFailed`
  failure, and `skippedByReason`/`importedGoogle` on the result.
- desktop `preview/BrowserImport/*`: Windows Chromium sources listed but unavailable; skipped rows
  counted by cause.
- web `browserImportWizard.logic.ts`, `BrowserImportWizard.tsx`: the protected-cookie notice, and
  an import into Main counted in sign-ins, partial when it kept one of Main's own.

## Git maintenance, untracked scans and owned processes

Checkpoints are captured on T3's path (a private object directory under the repository's
`objects`, linked in before `update-ref`), which never runs Git's automatic maintenance. Scient's
server-owned upkeep runs it instead (`ScientCheckpointUpkeep.ts`, provided once in `server.ts`,
requested from `GitVcsDriver.ts` after each capture), with one pack thread and a 256 MiB delta
window. Detached maintenance escaped the app's process group, and on Git without the detached-lock
fix (Git 6e95b07e5f, e.g. Apple Git 2.54) several ran on one repository at once.
`ScientCheckpointCapture.ts` keeps Scient's changed-file size limit, the 90-second whole-capture
deadline shared with submodules, and the fork's commit witness, each a marked block in
`GitVcsDriver.ts`.
The server keeps a minute-by-minute memory record that outlives a crash
(`scient/observability/ResourceRecord.ts`, `logs/resource-record.ndjson`, provided in `server.ts`
beside the upkeep).

Marked blocks in T3-owned files, to offer upstream and then drop:

- `GitVcsDriverCore.ts` and `GitVcsDriver.ts`: the worktree base fetch passes `--no-auto-gc`
  (T3 does this for its status fetch and, since #38174, the storage cleanup's tracking-branch
  fetch). Tested in `GitVcsDriverCore.scient.test.ts`. Asked on pingdotgg/t3code#34042.
- `GitVcsDriverCore.ts`: T3's backoff for a failed untracked-file listing (pingdotgg/t3code#34460,
  from Scient) is upstream code now. Scient's marked blocks keep only its follow-up: overlapping
  status reads share one running listing, and the error keeps the listing's `GitCommandError` as
  `cause`. Tested in `GitVcsDriverCore.scient.test.ts`; offered as pingdotgg/t3code#34574.
- `ClaudeAdapterV2.ts` (`spawnClaudeProcessGroup`): if the server dies, the fd-3 watcher lists the
  CLI's live descendants in other process groups (its detached Bash tool shells and helpers)
  before its group kill. While the server runs, T3's shared descendant poll stops them after the
  CLI exits, so Scient's own sampling was removed. Only the agent's own tree, never terminals.
  Tested in `ClaudeProcessGroup.scient.test.ts`. Reported as pingdotgg/t3code#34459.
- `ClaudeAdapterV2.ts` (`makeClaudeDescendantPoll`): a failed exit read is retried twice and an unverified cleanup is logged. The CLI's pid is a root only as the process (pid and start time) first seen there, and a refresh that waited behind the CLI's exit records nothing, so a reused pid's processes are never stopped. Tested in `ClaudeAgentSdkQueryRunner.scient.test.ts`.
- `storageCleanup.ts` (`removeLeftover`): only a missing `gitdir` back-pointer frees leftover metadata; an unreadable one is kept and reported. A leftover record holds its admin directory's file identity and back-pointer; the directory is deleted only while it is still that one, after being moved aside and checked again, so a worktree Git creates under the reused name is kept and the record dropped. Tested in `storageCleanup.test.ts`.
- `storageCleanup.ts` (`readActiveSessions` and its path check), `CheckpointRestoreSafety.ts` and `ProviderSessionManager.ts` (`getClosingSessionFolders`): a provider session whose close timed out is recorded stopped, and a deleted thread's binding is gone, while its process can still write to its folder. The manager lists each closing session's folder and attached threads; cleanup keeps a worktree that equals or contains such a folder, and restore refuses when such a folder and the restored folders contain one another, unless the session belongs only to the restoring thread. Cleanup keeps T3's indexed read of unstopped sessions but decodes only live ones, since rows a crash left unstopped are never marked stopped. Tested in `storageCleanup.scient.test.ts`, `CheckpointRestoreSafety.scient.test.ts` and `ProviderSessionManager.scient.test.ts`. T3's manager forgets a session before its close begins, so T3 has the same gap; a patch is prepared but not offered.
- `storageCleanup.ts` (`occupies`) and `CheckpointRestoreSafety.ts` (`resolve`), with `scient/storage/onDiskPath.ts`: Node's JS realpath keeps the spelling it was given, so on macOS and Windows a session naming a worktree with another letter case did not protect it. Both compare paths by the OS realpath's on-disk spelling as well. Tested in `storageCleanup.scient.test.ts` and `CheckpointRestoreSafety.scient.test.ts`.
- `McpProviderSessions.ts` and `McpHttpServer.ts` (`withToolResultCapture`): tool-result generations are unique tokens deleted on clear, not per-thread counters kept forever. A generation is issued, and a write naming a provider session accepted, only while that session is the thread's open one, so a call admitted before teardown cannot recreate a closed thread's results. Tested in `McpProviderSessions.scient.test.ts`.
- `ProviderRegistry.ts` (`mergeProviderSnapshot`, with `scientClaudeModelsFromOtherGateway` in `ScientProviderModelMerge.ts`): a Claude refresh marked `modelsIncomplete` keeps earlier models only when a ready check with the same sign-in type and endpoint listed them, so an instance moved to another gateway with an empty gateway cache does not offer the old gateway's models. Tested in `ProviderRegistry.scient.test.ts`.

When T3 takes an equal change, use its version and delete the block and its `.scient` test.

## Multiple app windows

Scient Desktop can run several full app windows in one Electron process
([Multiple app windows](docs/internals/multi-window.md)). The behavior lives in
`apps/desktop/src/scient/multiWindow` and `apps/web/src/scient/multiWindow`; T3
files keep marked seams only. Paths below are relative to `apps/desktop/src`, or
to `apps/web/src` after `web/`.

| Area                      | T3 files with marked seams                                                                                                                                                                                           | What the seam does                                                                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Window registry           | `electron/ElectronWindow.ts`                                                                                                                                                                                         | Keeps app windows in focus order; the head is the main window (`appWindows`)                                                                                                                         |
| Window creation           | `window/DesktopWindow.ts`, `window/DesktopApplicationMenu.ts`, `electron/ElectronMenu.ts`, `ipc/channels.ts`, `preload.ts`, `ipc/DesktopIpcHandlers.ts`                                                              | `createWindow({ route, cascadeFrom, atCursor })`, `openNewWindow`, New Window in File and Dock menus, per-window bounds, focus; registers `scient/multiWindow/ipc.ts` and spreads its preload bridge |
| Sender checks             | `ipc/DesktopIpc.ts` (T3 answers only the main window; Scient also answers its other app windows), `ipc/methods/{window,snapShot,appActivation,webLinks}.ts`, `app/DesktopAppActivation.ts`, `app/DesktopWebLinks.ts` | Accept any app window's renderer and act on its window; deliver to a ready renderer                                                                                                                  |
| Shared settings           | `ipc/methods/{clientSettings,connectionCatalog}.ts`, `web/hooks/useSettings.ts`, `web/connection/storage.ts`                                                                                                         | Change notices to other windows; Web Lock around writes                                                                                                                                              |
| Preview hosting           | `preview/Manager.ts`, `web/browser/ElectronBrowserHost.tsx`, `web/browser/desktopTabLifetime.ts`                                                                                                                     | Guests from any app window; one window mounts each tab's webview; another window's close waits                                                                                                       |
| Persisted renderer stores | `web/composerDraftStore.ts`, `web/promptStashStore.ts`, `web/uiStateStore.ts`, `web/rightPanelStore.ts`                                                                                                              | Merge on save with what other windows or web client tabs stored (the stash adopts it before each change); adopt their saves from `storage` events                                                    |
| Notifications             | `web/components/ThreadNotificationCoordinator.tsx`                                                                                                                                                                   | Only the presenter window plays sounds and shows system notifications                                                                                                                                |
| Open in new window        | `web/components/Sidebar.tsx`, `web/components/threadActionMenu.logic.ts`, `web/hooks/useThreadActionMenu.ts`                                                                                                         | Thread and draft menu item, shown only when the desktop bridge can open windows                                                                                                                      |
| Side panel tab windows    | `web/components/RightPanelTabs.tsx`, `web/components/ChatView.tsx`, `web/appInit.tsx`                                                                                                                                | Tab menu item, dragging a tab out of the strip, the shown page's opener, and the new window's request to show that tab                                                                               |
| Page menus                | `web/components/preview/PreviewView.tsx`, `web/components/device/DeviceControlsRail.tsx`, `web/components/pullRequest/PullRequestActionsMenu.tsx`                                                                    | Open in new window in the browser, device and pull request menus: an import and one `PanelTabNewWindowItem` element each                                                                             |

Desktop test files that build `ElectronWindow`, `DesktopWindow` or `ElectronMenu`
fakes carry marked `appWindows`, `openNewWindow` and `setDockMenu` members;
Scient cases live in
`.scient.` siblings and `scient/multiWindow` tests.

When aligning, check:

- **Single-window assumptions.** A new T3 call to `electronWindow.main` or a
  comparison of an IPC sender with the main window's renderer usually means
  "the window that asked". Route it through `appWindowForSender` unless it really
  concerns the most recently used window.
- **Window construction.** T3 changes to `createWindow` (options, load, DevTools,
  bounds persistence) apply to every app window. Keep the route and cascade
  options. Only the first foreground development window opens DevTools. Preserve
  quiet candidate startup and explicit activation.
- **Persisted stores.** A T3 change to a merged store's persisted shape or
  version must keep its sync module's fields in step: `uiStateSync.ts` lists UI
  state fields, `rightPanelSync.ts` reads `byThreadKey` and
  `threadPanelVisibilityByThreadKey`, and `composerDraftSync.ts` lists draft
  sections. A new field in a thread's side panel entry is shared with the tabs
  by default; one that belongs to each window's view goes in `rightPanelSync.ts`'s
  `splitView` and `withOwnView`. A new T3 store that persists shared state needs the same treatment or a reason
  it does not.
- **Preview manager.** T3 code that reads a single main window in
  `preview/Manager.ts` must use the tab's host window (`PreviewHostWindows` in
  `scient/multiWindow/previewHostWindows.ts`) or all `appWindows`.
- **Shortcuts.** File > New Window uses `CmdOrCtrl+Alt+Shift+N`. If T3 binds it,
  decide which command keeps the key and update `docs/user/multiple-windows.md`.

## Office preview limits

T3's `apps/web/src/components/files/officeArchive.ts` bounds a Word file before its engine opens it.
Its limits are the ones Scient measured against the `@betteroffice/docx` engine, which runs in its
own worker. They reached T3 as pingdotgg/t3code#32040. Scient resolves RTL body paragraph
alignment in the bounded preview copy before BetterOffice opens it. Recheck `wordAlignment.test.ts`
against the renderer when upgrading BetterOffice and remove the conversion once the engine
handles Word's direction-relative alignment itself. Scient's
`WordDocument.tsx` adds one thing: once layout passes 1,000 pages it shows the first 1,000 with the
"Preview limited" notice instead of replacing them with an error.

## Office reader

Word and PowerPoint files read with the PDF reader's controls: page number, zoom (buttons, keys
and pinch), a sidebar of pages and find. The reader is `apps/web/src/scient/office`; T3's viewer
still draws the pages, and its files keep marked seams:

| T3 file                                              | Seam                                                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `office/OfficePages.tsx`                             | `zoom` and `onWidth`; zooming keeps the middle of the view; wide pages scroll sideways; 2^25-pixel canvases; `onPlace` reports the page and point at the top                                           |
| `office/WordDocument.tsx`, `Presentation.tsx`        | `ScientOfficeReader` instead of `OfficePages`; thumbnail paints and find; Word says when layout is complete. Presentation drops T3's previous/next slide bar, which the reader's page controls replace |
| `office/document.worker.ts`, `word-protocol.ts`      | `find` through the engine's `searchText`, placed on pages by document position; thumbnail paints do not release the pages built around the view                                                        |
| `office/presentation.worker.ts`, `slide-protocol.ts` | `text` (a slide's text layer, word by word from its laid-out glyphs) and `find`                                                                                                                        |

Selected text on a page or slide quotes into chat as an Office quote (`OfficeCitation`, with the
other quote kinds in `packages/contracts/src/fileCitations.ts`). `FilePreviewPanel.tsx` gives the
reader its file and conversation (`OfficeFileContext`), and `AssistantCitationChip.tsx` names,
links and reopens the quote in its existing Scient blocks.

A file opened again returns to its page, point on it and zoom (`officeReaderPlace.ts`, kept for
the window's session), unless a quote opens it at its own page.

T3 remounts a workspace document preview whenever anything in the project may have changed: the
key of `FilePreviewPanel.tsx`'s document branch carried the thread's workspace mutation id, which
moves after every command, edit or tool call. An open Word file loaded again and went back to its
first page while an agent worked. Scient keys that branch by the file alone and wraps it in
`ScientFileRevisionBoundary` (`scient/fileSurfaces`), which checks the file's revision on each
possible change and remounts only for a new one (a reload the reader asks for, from the header
or the Files pane, still always remounts it); `AssetAccess.ts` reports the revision for every
exact workspace file, not only PDFs. The boundary is offered to T3 as pingdotgg/t3code#32670 (issue #32669,
`FileRevisionBoundary`); if it merges, take T3's and drop `ScientFileRevisionBoundary` and the
marked key in `FilePreviewPanel.tsx`.

### Kept documents

Switching to another file and back reopened a document from scratch: the PDF was downloaded and
parsed again, and a Word file fetched, prepared and laid out again. `scient/documentCache` keeps
the opened document (a pdf.js document; a prepared Office file with its engine session) for the
last two files a reader left, within 64 MB per GB of the computer's memory (128 to 512 MB, each
kind estimating what it holds), and drops it when its file's revision changes. The drawn pages
are not kept. Seams:

- `OpenXmlOfficeViewer.tsx` prepares through `acquireOfficeDocument`, keyed by
  `DocumentIdentityContext`, which `ScientFileRevisionBoundary` provides once the file's revision
  is known (it now opens the preview only after that first check).
- `WordDocument.tsx` and `Presentation.tsx` open their engine in a session (`openWordSession`,
  `openPresentationSession`: T3's effect bodies, moved) and the viewer subscribes to it; a
  `session` slot keeps it with the cached document. Without a slot the viewer owns it, as in T3.
- `pdfRuntime.ts`: `destroy()` leaves the document open; `useScientPdfReader.ts` leases it through
  `acquirePdfDocument` and shows a kept PDF at once, without waiting for its pages to paint.
- `DataFileTable` checks the file's revision before reading its rows again, instead of on every
  workspace mutation.
- `FilePreviewPanel.tsx`: the preview body is `ScientDocumentShelf` (was a `div` with the same
  props), and the PDF and Office branches are `ShelfItem`s. The shelf keeps the last left views
  mounted but hidden while their reader parks its lease (`lease.park`): kept views and kept
  documents share one budget, which counts a hidden view's canvases. A hidden PDF pauses pdf.js's
  rendering queue and drops pages out of view (`pdfRuntime.ts` `park`); `OfficePages.tsx` draws
  only pages in view while hidden (`useShelfHidden`). A reload counts for the file shown when it
  was asked (`useChangesWhileShown`), so it does not remount another file's hidden view.

When T3 changes those viewers' open or layout code, carry it into the session functions.

When aligning, check that T3's `OfficePages` props, the paint keys (`paint:`, `slide:`) and the
worker method maps still meet these seams. A T3 text layer for slides, or find of its own, should
replace Scient's rather than run beside it.

## Subagent thread fields

T3's `makeSubagentChildThread` (`packages/provider-core/src/server/subagentProjection.ts`) builds a
subagent from a copy of its parent thread. Delegated tasks and Claude's and Codex's native
subagents all use it. A copy carried Scient's own thread state into every subagent: a subagent of a
forked conversation claimed to be that fork, so `delegate_task` from a fork failed and fork, import,
rollback and usage-limit readers misjudged the subagent. `SCIENT_DERIVED_THREAD_RESETS`
(`scientDerivedThread.ts`) is spread after the copy inside the `derived-thread-fields` seam. It also
resets the parent's opens, list position and snooze wake, as T3's own fork does. T3 now drops
`delegatedFrom` itself. The field table in `scient-fork/DelegatedTaskFromFork.test.ts`
decides every thread field for subagents, so an alignment that adds one fails typecheck until it
is classified.

## Thread shell

T3 builds the thread shell in `apps/server/src/orchestration-v2/ProjectionStore.ts`:
`threadShellFromProjection` from a projection and `shellFromState` from the shell query. Both must
give the same shell. Scient keeps T3's builders and their helpers as T3 writes them, so take T3's
changes there as they come. Each builder spreads `scientThreadShellFields`
(`scient-fork/ScientThreadShell.ts`) last for room people, section, conversation import, fork
lineage and the latest completed answer, and adds room guests' waiting messages to
`pendingGuestMessageCount` at a marked line. A new Scient shell field goes in that module, which
both builders call. The shell query computes the completed answer; `latestCompletedAnswerFromProjection`
in `packages/shared/src/scientCompletedAnswer.ts` mirrors it in memory and holds the unread-answer
rules the web and client runtime read. The direct-link fallback shell in `ChatView.logic.ts` keeps
T3's inline code but orders provider history oldest first, as the server does. Tests:
`ProjectionStore.scient.test.ts` (memory and database parity of Scient's fields) and
`scientCompletedAnswer.test.ts`.

## Copied guest links

Forks made before #914 copied their source's `guestShare`, so an invite to the source could open
the fork. A thread is always created without a share of its own, so a share already in its
`thread.created` event was copied (`scient/guest/ownGuestShare.ts`). The `copied-guest-share`
seams in T3's `ProjectionStore.findGuestShareThreadId` and `GuestShareService.authorize` refuse
such a share, for invites and for sessions already redeemed. They protect forks already in users'
databases, whose events still carry the copy, and need `thread.created` events to stay unpruned,
as T3's maintenance keeps them. T3 has no copy path, so it needs no such check.

## Agent tool recovery

T3's background wait and `delegate_task` refuse calls an agent cannot repair, so Scient carries
`background-wait recovery`, `delegate target recovery` and `ID recovery` seams until T3 takes the
same behaviour (the upstream issue draft is in the analytics-failures review folder).

- **Background wait.** As in T3, adapters that declare `supportsBackgroundWait` get the grant in
  `ProviderSessionManager.prepareMcpSession`, and `shownWithBackgroundWait` hides
  `scient_background_wait` from every other provider. Scient once used its own flag, which left out
  Cursor and Antigravity. The Claude and OpenCode v2 adapters remember finished task ids
  (`scientBackgroundWait.ts`, 64 per session) and return them as `settled`, and a registration
  that matches nothing lists up to 5 running, unawaited ids through
  `ThreadManagementBackgroundWaitError.running`. The tool, Claude note and OpenCode instruction say
  to pass `taskIds: [id]` in a later response. The OpenCode tests' `settled` expectations sit in
  the same seams.
- **Delegation.** `resolveTarget` accepts the one advertised model whose slug, or last `/` segment,
  matches the request ignoring case, and sends that slug; two matches are refused with both.
  Refusals name the closest models or the usable instances (`DelegateTargetRecovery.ts`). The
  capabilities description no longer promises that any catalog model works. `t3_thread_launch`
  keeps T3's exact-model check and message.
- **IDs.** `task_status` and `task_cancel` misses name the owning thread and its child, from
  `orchestration_v2_projection_subagents`, in any project (`DelegatedTaskOwner.ts`). The task and thread inputs say which ID they take.

When T3 ships any of these, take its version and delete the matching seam, helper and test.

## Thread route deletion

`ThreadRouteView` takes T3's rule: a thread the sidebar shell lists is deleted only when the shell
says so (`deletedAt`), and its detail status is consulted only while the shell does not list it
(T3's `unlistedThreadDetail`, #19724). Scient no longer carries its `deleted thread status` seam,
which also treated a listed thread as deleted when its detail status read `deleted`. That seam
predates T3's unlisted-detail path and was written when a 404 was final. Since T3's #27722 and
#25919, a 404 also means "not created yet" and is retried, so the seam sent a just-sent new thread,
and clicks on it, to the start page until the next retry. Scient keeps one divergence here:
`resolveThreadRouteRenderState` admits an archived unlisted thread, so archived originals stay
readable through fork lineage.

## Repositories with nothing to branch from

T3 refuses a new worktree only for a folder that is not a Git repository. A repository with no
commit, no local branch and no remote passes its base check, then fails every worktree launch,
and a scheduled task saved there with a worktree failed each run. Scient treats such a repository
as a plain folder (`scient-fork/EmptyRepositoryWorkspace.ts`) unless the requested base resolves:
the marked `isNonGitProject` entry and `resolveClientWorkspaceStrategy` block in
`ThreadLaunchService` make task saves store a root strategy (since T3's #56075 that resolver
decides whether a folder with no repository at its root holds repositories), and the marked
`launch` normalization runs tasks already saved with a worktree at the root, as T3 does for
Scratch. Only Git's "no remote configured" refusal counts as no remote.

A message sent into a thread whose worktree setup failed waits behind T3's `worktreeSetupPending`
hold until someone retries setup, and T3's scheduled-task wait gave up only after a day. The
marked wait in `ScheduledTaskService.recordRunOutcome` calls
`scient/orchestration/WorktreeSetupHoldReport.ts`, which records that run as failed once it is
stuck, including when the setup ahead of it fails later. The scheduler keeps watching that
message. Once it runs, the setup warning clears and the actual outcome counts. A completed
one-time task is removed as usual. `Orchestrator.ts` only re-exports the
predicate. Tested in `ThreadLaunchService.scient.test.ts` and `EmptyRepositoryWorkspace.test.ts`.
T3 main has the same launch, save and wait code, so this is offered upstream; when T3 takes an
equal change, use its version and delete the blocks, modules and tests.

## MCP sign-in from a chat notice

T3's #39921 signs an agent's MCP server in from its notice and finishes only with a pasted callback
address. Scient makes `ProviderMcpSignInCompleteInput.callbackUrl` optional: without it, Codex's
`complete` waits up to five minutes for `mcpServer/oauthLogin/completed`, Claude's succeeds only
when the server is already connected, and `McpSignInAction` starts that wait when it opens the
page. `McpSignIn` refreshes the provider instance after a sign-in so Extensions updates. All edits
carry SCIENT-FORK markers; tests are `CodexAdapterV2.mcpSignIn.scient.test.ts`
and `McpSignInAction.scient.browser.test.tsx`. The same change suits T3
and can be offered upstream; when T3 finishes local sign-ins itself, take its version and delete
the blocks and tests.

Antigravity plugin sign-in reuses that notice slot with a Scient `pluginSignIn` field on
`system_notice`, Scient's `scient.pluginSignIn.open` RPC, the ACP flavor hooks `scientToolNotice`
and `scientPluginSignIn`, and `ProviderAdapterV2SessionRuntime.scientPluginSignIn`; see the Antigravity
section of `docs/internals/scient-extensions.md`.

## URL-mode MCP elicitations

T3 cancels every URL-mode MCP elicitation, from Claude and Codex alike, without showing it.
Scient shows one whose link is https, or http on a host that reaches the environment's localhost,
with no credentials or control characters (`@t3tools/shared/mcpElicitationUrl`), on the approval
card with its host, full link and an Open link button that opens through the thread's environment.
The validator and the opener (`loopbackWebPort`, `browserTargetResolver`) share one host test,
`listensOnLoopback`, so an accepted loopback alias such as `127.0.0.2` never opens on the viewer's
machine. A route that keeps only the port (a desktop forward or the environment's private address)
reports such an alias unavailable rather than send it to another address; those opener lines are
marked. Approve answers `accept`, once: Full access never accepts a link, Claude's session grants
never answer or remember one, and Codex's persisting answers cancel. Any other link is cancelled without a card. The decision lives in
`toMcpElicitationResponse`; both adapters mount it in marked blocks, with the card's `url` on
`approval_request`. Tests: `mcpElicitationUrl.test.ts`, `browserTargetResolver.scient.test.ts`,
`CodexMcpElicitation.scient.test.ts`, `CodexAdapterV2.elicitation.scient.test.ts`, the marked MCP
elicitation cases in `ClaudeAdapterV2.test.ts` and `McpElicitationUrlDetails.browser.test.tsx`.
When T3 shows URL elicitations itself, take its version and delete the blocks and tests.

## Codex requests that Codex ends itself

Codex settles an open request itself when its turn ends, or when the MCP call an elicitation came
from ends, often without `serverRequest/resolved`. T3 leaves those cards waiting. In Scient, each
of the seven request handlers in `CodexAdapterV2.ts` keeps T3's card, publication and response
code and adds two marked lines: `enrollRuntimeRequest` before the card is shown, and
`cancelOnInterrupt` on its wait. The MCP elicitation handler, which Codex can resolve while its
card is being published, also masks interruption from enrollment until that wait. Before
`turn.terminal`, a turn's elicitations and user-input requests are ended, and so are its
approvals when the turn was interrupted or failed; approvals after a completed turn stay
answerable as in T3. An elicitation also ends when the last same-server MCP call that was running
before its card was prepared completes, and shows no card if they all completed first. Ending a request claims its answer Deferred, so its handler stops
without replying, cancels its card, and a late answer is refused. Tests:
`CodexAdapterV2.elicitation.scient.test.ts`. When T3 settles these cards itself, take its version
and delete the blocks and tests.

## Usage access on by default

T3's #43948 reads an agent's usage history and sign-in only after the user allows it, and asks
on the Usage page until they answer. Scient treats an unanswered `usageAccess` as allowed; only
`"denied"` stops the reads. The SCIENT-FORK lines are in `ProviderInstanceRegistry.ts` (the driver
gate), `UsageService.ts` (`grantOf`, so `accessRequests` stays empty and no client asks),
`ProviderInstanceDetail.tsx` (the switch shows on) and `WelcomePage.tsx` (an unchecked usage box
saves `"denied"`). T3's question UI stays in place and unused. When T3 changes the grant, keep
unanswered as allowed. Tests: the usage-access cases in `UsageService.test.ts` and
`ProviderInstanceRegistry.test.ts`.

## Agent access

Agents get at least T3's access; the rule is principle 9 of the alignment protocol. On 2026-12-02 the
owner had Scient's stricter limits removed: the cap on a running turn, the own-project limits on
threads, scheduled tasks, issues and pull requests, and the launch limit. T3 had removed or
loosened its own project and launch limits in #15219 and #16335, but Scient kept them.

Do not bring them back when resolving conflicts. `McpToolAccess.ts`, `threadAccess.ts` and the issue
tools should differ from T3 only in names and wording. Scient's handoff-summary reader reads any
project and withholds webhook tokens, as T3's thread reads do.

On 2026-12-07 the owner had Scient's extra thread-move limits removed. Thread moves cover projects
with several repositories and projects inside a larger checkout, as in T3. A move never deletes source
files, and what does not move stays. `HandoffGit.ts` keeps only the unborn and unreadable-checkout
refusals T3 also has, the non-Git destination message, and the clean check on tracked repositories
before a conversation-only move. Do not bring back `requireSingleCheckout` or the nested-checkout
refusals.

An explicit **Move conversation only** (`conversationOnly` on `threadHandoff.options` and
`threadHandoff.start`, kept on the move's state for retries and Try again) packs no checkout and
sends no Git bundle or subagent branch, so it skips that clean check and the missing-checkout
refusal. A move without it keeps both. Clients send the flag only to a server whose options reply
echoes it, because an older server would drop it and move the code.

On the same day the owner had Accounts, connectors and WhatsApp turned on for full-access links. A
link paired with full access gets the `whatsapp` grant (`McpOAuth.ts`), and WhatsApp tools forward
over links with `environmentId`, as long as the caller also holds `whatsapp` on its own machine.
Threads any link starts already get Accounts, connectors and WhatsApp the way local threads do.
Accounts and connector tools act as the calling thread, so a link reaches them through a thread it
starts there.

On 2026-12-24 the owner decided when Scient may close an agent's Compute session: only an idle one,
and only when another session needs its slot. There is no idle timer, and saving and restoring session
variables is not being built for now. Another agent may take the slot of a session unused for 10
minutes; see "Room on the host" in `docs/internals/scient-compute.md`.

Known limits still to remove, each after its check:

- **Browser tabs without a profile:** first protect tabs where a connector waits for the user to
  sign in.
- **Plugin MCP servers turned off for a plugin key:** test Claude and Codex live.
- **Queue and message sizes:** edit drafts and captured text rely on them. Before changing the
  attachment ownership check, make sure cleanup keeps queued attachments.
- **OpenCode 1.x permission read-back, Pi-started work, and stopping Claude or its workflows:** keep
  the checks for the right session, process or run.
- **Undeclared local servers missing from the list:** still send no request to them.

Waiting for the owner's decision. Report these and don't change them; only the owner adds to this
list:

- modes saved with queued messages;
- mode changes while Pi works by itself;
- queued work after its provider is turned off;
- university and OpenAthens pages;
- ChatGPT subscription sharing;
- using the Library before the web for literature work;
- Accounts, connectors and WhatsApp for outside clients that are not linked machines;
- the 15-minute wait between password fills; and
- agents adding GitHub and other connectors they can't add now.

Other Scient-only limits and differences may remain; each alignment checks what it touches.

These stricter checks in code T3 also has stay for now, each for a concrete reason:

- **Browser profiles and tabs:** a profile the user turned off or limited is the user's choice. A tab
  where the user is signing in, or one filled with a sign-in the agent may not use, could show a
  password.
- **Reserved `scient-account:` request IDs:** an ordinary secret request must not be treated as an
  Accounts card.
- **A browser profile that will not close:** reopening it could corrupt it or bring back cleared
  sign-ins.
- **Compute's private ports:** HTTP requests can disrupt them, so local server discovery skips them.

`SessionAuthority.withProviderWorkAdmission` is not an agent limit. It keeps work that a provider
starts by itself out of the wrong session.

## Connector system and the MCP gateway (Decision A)

The owner decided on 2026-12-07 that Scient's connector system is the product feature, always on
and not in Labs, and `ConnectorRuntime` stays Scient's one relay and OAuth broker. On 2026-12-24 he
confirmed it after T3's gateway left Labs (#64068), and asked for T3's to be fully off, never partly on.

**T3's MCP gateway (#47943, #64068) is not mounted.** `server.ts` and `server.testkit.ts` leave out
`McpGateway`, `McpClientOAuth`, `CommandRelay` and the `/mcp/up` route (`McpGatewayHttp`). Provider
sessions, the Claude adapter and `McpSignIn` look these services up with `Effect.serviceOption`, so
without them no session is routed, no sign-in is started, refreshed or sent, and no command server is
started by T3. Nothing depends on a setting or a managed policy. When aligning:

- Take T3's changes to the gateway's own files and tests as they come; they build and run, unmounted.
- Never restore those layers in `server.ts` or its testkit. `server.mcpGateway.scient.test.ts` fails
  if the route returns, and its type check fails if `server.ts` provides one of the services. Run the
  server type check to see that one. `McpSignIn.scient.test.ts` covers sign-out without the gateway.
- Check that a new T3 consumer also takes the services as optional and does nothing without them.
- `ScientMcpGatewayGate.ts` tells the code that runs either way that the gateway is off: the session
  manager, and the live settings service that `McpSignIn` asks. See `serverSettings.scient.test.ts`.
- Keep Tools out of settings navigation and search on web and both mobile apps.
- Keep `canSetMcpStartup` (`client-runtime/toolsSettings.ts`) `false`. Without the gateway every
  command server starts with every session, so there is no choice to offer. Extensions also opens
  that form.

T3's own Settings → Tools servers (#47948) stay supported, and agents reach them directly. T3's
gateway includes a destination guard, instance binding, and settings re-checks, and starts command
servers on first use. It lacks Scient's address egress policy, per-agent grants, delivery receipts,
empty-server fallback, and support for Muse, Pi, and Scient Agent. Pure
upstream trust helpers may be reused; never instantiate a second token store or OAuth broker.
`ConnectorOAuth` checks the callback's RFC 9207 `iss`, which upstream does not.

The Settings notice "N MCP servers need attention" counts servers, where T3 counts a server once
for each project whose thread reported it. An agent's own server counts once per agent, a project's
once per project, and a settings server once. The rule is `mcpFailureServerCount` in
`apps/web/src/scient/settings/`; `SettingsSidebarNav.tsx` only calls it. The Tools page keeps
T3's rows, one per project, because each has its own sign-in.

## Agent device access on by default

The owner decided on 2026-12-07 that agents get device tools by default. T3 defaults
`enableAgentDeviceAccess` to `false` and turns it off whenever the device hub is switched off;
Scient defaults it to `true` and leaves it alone when the hub is switched off. The SCIENT-FORK lines
are in `packages/contracts/src/settings.ts` (the default), `IntegrationsSettings.tsx` and
`DeviceSetup.tsx` (the hub switch). `enableDeviceSupport`, the Device panel itself, stays off by
default, and `ProviderSessionManager` still grants device tools only when both are on, so turning on
device support is the one switch a user needs. The settings writer omits values equal to the
default, so a global Off that an older version never stored now reads as on; an explicit stored
`false`, a project Off and a managed `false` keep their effect. When T3 changes these settings, keep
the default on and the hub switch independent. Tests: the device default cases in
`serverSettings.scient.test.ts` and `ProviderSessionManager.scient.test.ts`.

## Security policy

`.github/SECURITY.md` is Scient's: reports go to Scient's address or a private advisory on
`ScientFactory/scient-desktop`, not to T3's security address or policy page. Upstream edits to that
file do not replace it; review them and keep Scient's contact.

## Right-to-left interface

Scient lays the whole interface out right to left for a right-to-left language (Hebrew first).
T3's own app-wide right-to-left work (#43108) was still open when this landed; Scient did not port
it. When T3 merges right-to-left support, Scient's side wins at these points, and T3's version of
each is reviewed against them rather than taken:

- One direction rule: `localeDirection` in `packages/shared/src/localeDirection.ts`, used by
  `interfaceDirection.ts` and the catalog script. `I18nProvider.tsx` writes `<html dir>` after GT
  and feeds Base UI's `DirectionProvider`; a failed catalog load keeps the current language.
- Logical classes (`ms-`/`me-`, `ps-`/`pe-`, `start-`/`end-`, `text-start`) replace physical ones
  across about 280 T3-owned web files, enforced by the oxlint rule
  `no-physical-direction-classes`. Upstream code that reintroduces physical classes is converted
  on merge, not exempted.
- macOS title bar: `titleBarOverlay: true` in `DesktopWindow.ts` drives the window-controls inset
  through the Window Controls Overlay (`windowControlsOverlay.ts`, `data-window-controls-side`), so
  T3's fullscreen IPC bridge (`getWindowFullscreenState`, `onWindowFullscreenStateChange`, both
  channels in `ipc/channels.ts`, the preload methods and the `packages/contracts/src/ipc.ts`
  fields) is removed. T3's `wco:` reserves became `window-controls-end:` (`index.css`), which
  follows the side the buttons are on in either direction. Do not restore the bridge alongside it.
- Content keeps its own direction. Code, terminals, diffs and editors stay left to right through
  one scoped rule in `scient/bidi/scient-interface-direction.css`
  (`:root[dir="rtl"] :is(pre, code, …):not([dir], body [dir] *)`); #43108's global `pre, code`
  rule is rejected because it overrides content that sets its own direction. The data grid stays
  left to right; the LaTeX and Compute surfaces stay in English, left to right.
- Arrow keys that move along a line go through `readingArrowKey`; catalog variables in
  right-to-left languages carry first-strong isolates written by `scripts/lib/i18n-isolate.ts`.

Tests: `apps/web/src/scient/bidi/`, `apps/web/src/i18n/runtime.scient.test.ts`,
`scripts/lib/i18n-isolate.test.ts` and the rule's tests in `oxlint-plugin-t3code`.

## Labs without T3's warning

T3 #54902 asks first-time Labs visitors to accept that its features are unstable. The owner
decided on 2026-12-13 that Scient opens Labs without that warning. `labsWarningAccepted` decodes
to `true` in `packages/contracts/src/settings.ts`, and the mobile Labs screen shows the warning
only for a stored `false`, which Scient never writes. T3's warning code stays in place.

## Stale scheduled-task edits

A scheduled-task form opened before the task was paused or edited elsewhere used to save its
old values back, turning a paused task on again. Scient's server names each task's settings
with a `revision` (`apps/server/src/scient/scheduledTasks/ScheduledTaskRevision.ts`); runs,
their history and a first run's thread binding leave it unchanged. Web, mobile and Nitro edits
send it back as `expectedRevision`, and the server refuses a save whose task changed since
(`ScheduledTaskError.reason` `changed_elsewhere`), checking again inside the write so a change
that lands mid-save still refuses it. A save that read a since-deleted task is not found, never
recreated. Saves without a revision, from older clients and agents, are not checked. Web and
mobile then show the task as it is now with the user's changes kept and ask for another save;
Nitro already merges live updates into an open form.

T3 #21791 and #21792 address the same race with field patches and are not merged. When T3
lands its version, compare it with these seams instead of keeping both: the marked
`decodeTask`, `withStoredRevision`, `upsertNow` and `setEnabled` regions of
`ScheduledTaskService.ts`; `revision`, `expectedRevision` and `reason` in `scheduledTask.ts`;
and the marked save paths of `ScheduledTasksSettings.tsx`,
`SettingsScheduledTasksRouteScreen.tsx` and Nitro's `ScheduledTasksScreen.tsx`.

Tests: `ScheduledTaskService.revision.scient.test.ts`,
`packages/contracts/src/scient/scheduledTaskRevision.test.ts`,
`packages/client-runtime/src/scientScheduledTaskEdits.test.ts`,
`ScheduledTasksSettings.revision.scient.browser.test.tsx`,
`SettingsScheduledTasksRouteScreen.revision.scient.test.tsx` and Nitro's
`scheduledTaskDraft.revision.scient.test.ts`.

## Stop holds a steer that missed its turn

Since T3 #54053 every late steer follow-up names its source run, and T3 drops it once Stop reached
that run. Scient keeps it: a steer sent before Stop, declined or arriving after the turn ended,
waits held in its place ahead of later queued messages until Send or Resume. It never starts a run
on a stopped thread. The seam is the `steerFollowUpOfRunId` branch of `Orchestrator.ts`.

## Background activity power switches

T3's Background Activity dialog offers "Pause on host low power" and "Pause on client low power",
and its profile copy promises pauses for low power mode and for a client on battery. Nothing
reports those signals: no web, desktop or mobile client sends `lowPowerMode` in its activity
report, which has no battery field, and the desktop app reports the host's `lowPowerMode` as
`unknown` (Electron exposes none). Only the desktop app reports the host's lock and battery state;
a server started without it reports neither. The `background-activity power signals` seam in
`apps/web/src/components/settings/BackgroundActivitySettings.tsx` shows only the host lock and
host battery switches and describes only those pauses. The low-power settings, their presets and
`BackgroundPolicy`'s handling stay, so stored choices round-trip and a client or host that starts
reporting low power is honored at once; give the switch back then. Tests:
`BackgroundActivitySettings.scient.test.ts`, the low-power cases in
`SettingsPanels.logic.scient.test.ts` and
`apps/server/src/background/BackgroundPolicy.scient.test.ts`. When T3 changes these switches or
this copy, compare, then take its version and drop the seam.

## Files panel saves and T3's save mirror

Scient's revision-checked Files panel saves live in `apps/web/src/scient/files/`:
`workspaceFileSaveCoordinator.ts` (one save session's writes, journal and recovery),
`workspaceFileSessionRegistry.ts` (one session per file, shared by every view) and
`useFileSaveCoordinator.ts` (the hook `FilePreviewPanel.tsx` mounts through one import in its
first marked region). See [file saving](docs/internals/scient-file-saving.md#plain-text-and-code).

T3's `apps/web/src/components/files/fileSaveCoordinator.ts`, `fileSaveSessions.ts` and their
tests stay byte-identical to upstream as a mirror that nothing in the app imports. They compile
and their tests run, so a T3 save fix merges cleanly and shows up as a diff against them. Only
`confirmProjectFileQueryData`'s `revision` is optional for this; Scient's saves call
`scient/files/confirmSavedProjectFile.ts`, which requires it. When T3 changes those files,
read the change, port what applies to Scient's coordinator or registry (with a test), and take
T3's files as they are. Not ported yet: #56115, a save that failed while disconnected goes again
once write access settles. A retry widens the window in which a choice is made while a save is
out, and Scient's sessions still apply such a choice after the reply; it waits for the
session-owned model in #1516. Not ported: #58094, because a view switch keeps the shared
session in Scient rather than flushing it, and an explicit flush there includes edits typed while
it runs.

## Wrapped

T3's Wrapped ranks the reader on T3 Code's published percentile table
(`packages/shared/src/wrappedEveryone.ts`, kept identical to upstream). Scient keeps the table,
because its own users are too few to rank against, and names no product: the comparison sentences
in `apps/web/src/components/wrapped/slides.tsx` say "agent users" where T3 says "t3.codes users".
The agents slide says "Your most-used agent changed N times" where T3 says "You switched N times",
because it counts changes of the month's leader. Take T3's new sentences with the same two changes,
then regenerate the catalogs and the phone bundle (`scripts/generate-mobile-wrapped.ts`).

Scient forks have stored copies of the conversation they were made from (all history imported
from v1, and history without runs since), so T3's prompt query returns such a prompt once per fork.
T3's query also knows only its own imports by thread id. Three more reach ordinary threads: a
session the legacy importer brought (message ids starting `import:`), a native session's history
(`importedHistory.ts`: run-less, message id = thread id, `:`, six digits; T3's own code, which its
query misses) and the history a conversation import brings (never later than its thread, and equal
to it when the sender's clock ran ahead). `apps/server/src/wrapped/scientSentPrompts.ts` keeps one row per
prompt (same instant, length and first character), in the oldest thread, then drops imported ones;
`WrappedService.ts` selects the three extra columns and mounts it in three marked places. Test:
`scientSentPrompts.test.ts`.
