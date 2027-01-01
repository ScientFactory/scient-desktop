# T3 alignment through 26d5ea2a22f, 2027-01-01

[Scient PR #1780](https://github.com/ScientFactory/scient-desktop/pull/1780) brings T3's draft, queue,
workflow, linked machine, preview, provider and mobile changes into Scient.

## Boundary

- Owned base: `f7711ac1a5ecca5377d644388278b01f6a4fdc96`.
- Previous official boundary: `fef5e73d5402b74b3132d34131c6020e51ccf5ad`.
- Frozen official target: `26d5ea2a22f85bd075277026674b160f214838b5`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 304 official commits, 788 incoming paths, 405 same-path overlaps with Scient, 111 initially unmerged paths.
- Literal integration merge: `70e8b866aa8951de3a2d88ac819277ebc1348271`, tree `723b46ae63f61259f672256f84035168579a773a`. Its parents are the owned base and the frozen official target.
- Branch `codex/t3-sync-26d5ea2a22f-20270101`. Only origin receives pushes. The upstream push URL is `DISABLED`.

## Composition and fork footprint

- **Chat and reading.** Use T3's queue busy state, draft warnings, diff scroll timing and Markdown append boundaries, including saved voice drafts. After the merge, reuse its end-button debounce and retain only the bounded-reading condition. Find, pop-outs, explicit return to the end, window-specific state, targeted retries and manual file and Office refresh still matter to Scient. Keep Scient's document viewers. No incoming commit touched a replaced T3 area.
- **Commands and links.** Take T3's palette copying and version navigation, with Scient release destinations and copy-only development versions. Combine decimal searches and abbreviated private addresses with DOI lookup, punctuation in filenames and line ranges. Use Scient's repository for the mobile commit link. Typechecking caught a silently dropped saved image identifier on the way to the mobile gallery. Pass it through with the file reference.
- **Desktop.** Adopt primary-instance startup and the shared local input handler. Remove obsolete actor tracking, the redundant relay cleanup and the constant primary flag. Retain download attribution, operation window cleanup, the annotation paint timeout, quit handling for workbooks, Scient browser relay ownership, user data locations and multiwindow identity. Keep packaged Node for WSL with upstream PATH ordering. Consider isolating download attribution and held input if the host keeps colliding.
- **Orchestration.** Adopt T3's batched SQLite publication and child cleanup. Drop the duplicate permit, parallel cleanup logic and unused provider test fields. Reject publication inside an existing transaction. Keep frozen forks, workspace validation, portable history, deferred batches, retry attachments and skill-aware budgeting. Carry the explicit skill restart reason through Stop and held work. Keep first and latest handoff context in upstream order.
- **Tools and transfers.** Combine link requests and issue grants with the existing Sources and WhatsApp tools. Preserve internal-only link parameters, socket client kind, one activity identity per connection and consent-based analytics. Map Scient CLI and thread inspection names to upstream activity categories. Use upstream missing-folder and side-chat recovery with one lock. Negotiate compressed handoffs before upload and retain the plain format for older peers.
- **Storage and services.** Keep Windows service matching, block-size-aware free space, reservation and busy errors and compatibility with existing cache records. Use T3's temporary cleanup and concurrent submodule reuse with Scient's overall deadline and cleanup. Preserve existing migration history, local secret ownership and decoding checks before pruning release settings.
- **Providers.** Combine registry cancellation handling and inventory generations. Use upstream Antigravity release cleanup and command discovery for paired and local paths. Preserve supported installations, account checks, sign-in diagnostics and suppression of empty quota rows. Keep deferred Codex behavior, Droid leases during ACP approvals and completed OpenCode shell owners for late registrations, which differ from provisional exits.
- **Repository and publication.** Retain Scient's owner instructions, merge queue and release tooling. T3's squash attribution check and release generator do not apply. The relay can filter activity by environment when requested. Existing clients retain their default. Follow normal Connect deployment checks on main. No new service, account, telemetry, mobile activation, signing or release. No additional agent access limit identified under principle 9.

## Help and translations

- `7826a9fbf79` updated [keybindings](../user/keybindings.md) for the command palette.
- `fc97dbf7880` updated [Antigravity](../user/providers-antigravity.md) for the default per-process environment and opt-in behavior.
- `ed3d308cad8` is inapplicable to Scient. The removed upstream FAQ contains personal provider recommendations and T3 setup guidance. Keep Scient's existing provider pages.
- The catalog merge reported no disputed keys or new terminology warnings. Regenerated all three catalogs, translated the new Hebrew keys and preserved localized Scient names. The term scan still flags 18 existing Polish web values containing `odrocz`.

## Qualification

- [Hosted provenance](https://github.com/ScientFactory/scient-desktop/actions/runs/53077638517/job/164359678893) passed on the literal merge before advancing the pointers. Frozen install, formatting, typecheck, unused code, brand, catalogs, whitespace and nine seam and test placement checks passed locally.
- Lint passed with 135 warnings. The existing counts are 79 error causes, 16 Promise.all, 15 exit handlers, 11 nested generators, eight loops, four unbounded retries and two schema types. Revisit on touching those paths or before enforcement.
- Local suites covered orchestration, transfers, provider adapters, tools, desktop, previews, queue and timeline behavior. Desktop passed 1,680 tests with 36 skipped. The isolated preview rerun passed 274 with one skipped after supplying the browser cache. The CLI fixture now describes the current harness. Rechecked abbreviated loopback addresses. Both Find cases and the 100 reading and timeline tests passed after the debounce cleanup.
- Hosted lint caught T3's new commit spy in `RemoteDelegatedTask.test.ts`. Reproduced the shared-process guard failure and moved that file into the isolated pool. All five delegation tests passed. The CI scripts passed 335 tests with three skips.
- T3's dynamic draft-warning import spread the toast renderer into startup chunks shared with the EPUB entry. Moved the existing buffered notification managers out of the renderer. The web build returned from 26 startup chunks to 24 with the limit unchanged. The desktop build and preload check passed, as did 73 draft and notification tests.
- Gave the new wheel and Find fixtures explicit dimensions because Scient excludes test-only Tailwind classes. The two Find cases and all 16 tooltip tests passed. Supplied the empty outgoing draft state in the side-chat mock and targeted Scient's “Ask in chat” action in the touch selection test. All seven tab-close and 46 ChatView tests passed.
- T3 now tells the model to check the running app through its tools first. The Claude and Codex instructions each grow by five bytes after Scient name substitution. The advertised tool list shrinks by 402 bytes. Kept the upstream wording and measured the resulting text. Updated the grants fixture for issues and the socket mock for client removal. Nine suites passed 80 tests with one skip. No paid model evals ran.
- T3's atomic writes bypassed a test-only projection mock. Abort the real SQLite projection write and verify the event sequence, run, outbox and attachment. All 60 tests in the three rollback and publication suites passed.
- T3 now scopes tool identities to a turn. A running Antigravity daemon needs the original owner after that turn completes, but a fresh call can reuse its identifier. Registered running daemons with the detached owner and verified both outcomes in 240 ACP and Antigravity tests.
- A wider local run across 131 changed test files passed 3,321 tests with 18 skips. Parsed the changed Swift source with the local compiler. The first hosted Claude stopped-agent failure reproduced on the previous adapter as well. Keep that investigation separate from the alignment.
- See the PR for independent review, live evidence and final CI. Live provider accounts, physical mobile hardware, Windows and Linux GUI sessions and signed builds were outside local qualification.

## After independent review

- Reused T3's native process checks for managed agent releases. An unrelated Node process could otherwise prevent cleanup on every run. Kept the stricter check for Scient server scripts. Simulated process tests passed with 108 tests and one platform skip. No live releases were removed.
- Kept the provider wake checks and restricted full history reads to runs still owed attachments. The regression reproduced first. All 178 tests passed after the change.
- Kept incomplete DOI searches working alongside T3's support for local addresses. All 30 address tests passed. Shared the storage failure response, removed redundant video refresh defaults and restored the settings explanation and client marker.
- Folded the CLI alias, Windows and shim assertions into T3's installation fixture. The provider run passed 87 tests with one skip. T3's separate mise quota test invokes a CLI under a different home. Scient reads the account's quota over HTTP and never launches that command. Its quota tests cover stored sign-in and both endpoints.
- Applied the agent context increase label for the measured five bytes per provider after independent review. Project write priority and the pre-existing Claude resume issue belong to separate fixes.
