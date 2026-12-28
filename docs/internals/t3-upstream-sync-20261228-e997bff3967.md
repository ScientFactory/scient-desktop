# T3 alignment through e997bff3967 · 2026-12-28

## Boundary

- Owned base: `48f87c53c3eda37dbf1f8942ec82f18bf7519358`.
- Previous official boundary: `f803310c407e20ef08ce90a3bec1f71f7edeadb9`.
- Frozen official target: `e997bff3967abd43c18c7dc85274932c00d932f2`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 236 official commits, 603 incoming paths, 298 same-path overlaps with Scient, 69 initially unmerged paths.
- Literal integration merge: `7e63bb38ac62bc5e48f93c13335d3113fdaffd0d`, tree `75d9cdf39d93afa974269bf68014a9597ce2752c`; parents are the owned base and the frozen official target.
- Branch `codex/t3-sync-e997bff3967-20261228`, Scient PR #1695. The push URL for
  `upstream` is `DISABLED`. No owned-main catch-up at this boundary.

## What people get

- Send now can release one held message. Steers that miss a turn keep their
  place. An interrupted compaction can retry after restart. A peer checking a
  finished task does not wake the parent unless the user joins the work.
- Agents can follow a thread they launched across a restart. Stopping a
  late-starting turn still reaches it after a refusal. Claude tracks commands
  a steer moved to the background. Codex uses supported reasoning effort
  from the selected instance. OpenCode reports lost background work.
- Attachments keep selection order as they load. Spreadsheet selections copy as
  rows and columns. Find can reach a chat PDF from its header. Model choices,
  fallback explanations, navigation, preview panels and mobile reconnects
  follow T3. Mobile model pickers identify the account.
- Desktop updates report install failures and verify package ownership on Linux.
  Connect keeps approvals with their approving account and reduces database
  work on pending and offline connections.

## Composition and fork footprint

- **Queue and Stop.** Adopt T3's position gaps, promotion and release ordering,
  ownership retry, late-turn interruption and delegated delivery. A selected
  run that fails to start keeps its promoted position. In Scient a Stop can
  still own an attempt until the native receipt arrives. Retain that owner,
  the durable retry and held input. Recognize the new promotion receipt in
  `TerminalQueueHold`. If the ownership read fails, a confirmed interrupt for
  that Stop wins without overwriting a native terminal. Exercise refusal,
  ownership loss and the peer follow-up after the durable retry.
- **Sessions and history.** Use T3's stored provider-thread comparison with
  missing defaults filled in. Keep Scient's canonical turn items and subagents,
  attempt checks, fork snapshots, retained context, handoff budgets and explicit
  skills. Pass automated prompt metadata through Scient's history sources.
  Share T3's Claude compaction calculation and latest usage with Scient Agent.
  Keep launch ownership for Codex and connector registration on OpenCode's
  serialized writes. Keep the project and account choices for mobile.
- **Database and tools.** Preserve every shipped migration. T3's shared session
  indexes and launch notices occupy 200 and 201 here. Persist the caller run
  for WhatsApp reply routing. Use T3's durable launch notices, including linked
  threads. Keep Scient tool names, grants, thread context on edits, browser
  ownership and private sign-in. Browser dialogs use T3's dialog identity.
  Keep Scient's CLI identity, command authorities and server logging. Measure
  the tool list and prompts against Scient's own budget.
- **Web.** Use T3's lazy panels, terminal state, navigation and file handling.
  Keep the document shelf, Office and notebook readers, RTL, linked sessions
  and multi-window drafts. Respect encoded image order when the stored draft
  is unchanged, and recover missing image bytes on the merge path. Size the
  CSV test viewport explicitly. Keep Scient's project defaults and model
  availability rules. Preserve Git workflow links, tracked repositories and
  usage accounting across provider sessions.
- **Desktop, CI and release.** Keep T3's tray and updater fixes with Scient's
  settings, save checks, feed and outcome reporting. Use the staged Linux
  package `scient-next` and executable `scient` in the dpkg lookup. Keep
  AppImage publication, existing signing checks, queue routing and six server
  shards. Retired T3 installers and release workflow stay deleted. Regenerate
  the lockfile with both sides' patches. Keep the external MCP gateway off
  under Decision A. No new access restriction or temporary gate.
- **Connect.** Take the relay code, autovacuum settings and partial approver
  index with its lock timeout. Keep Scient's deployment region and configured
  40-connection pool. T3's larger database is a different capacity decision.
  The existing relay deployment follows main. No manual deploy, desktop release,
  mobile publication or account change here.

Follow up by giving the remaining pre-receipt Stop and retry policy a smaller
Scient-owned interface in the orchestrator. Keep immutable migration numbering
and product identity. Keep the separate PDF reader while it provides OCR,
annotations and document retention. Check upstream convergence before moving
more host code. No new upstream deprecation requires a compatibility layer.

## Catalogs

The key-by-key merge log recorded zero disputed keys and no terminology warnings.
Regenerated web, desktop and mobile catalogs from the composed sources, including
Hebrew. The catalog check passed.

## Replaced T3 areas

- `997c3428a71` — Port Find from the attachment dialog or panel header to
  Scient's PDF shortcut host. Exclude the file tree. Covered by
  `ScientPdfReader.keyboard.browser.test.tsx` › “finds from the chat PDF header
  and hides stale matches while the next query loads” and
  `pdfFindController.browser.test.ts` › “distinguishes wraps and accents as a query moves between pages”.
- `5e3d95f452c` — Port the loading indicator and suppress stale counts and navigation
  until results arrive. The same keyboard test checks pending results. Scient
  retains PDF.js per document and has no T3 page-text cache to reopen.
  `ocr/pdfOcrFind.browser.test.ts` › “keeps an active query and avoids double-counting
  when the viewer re-applies the same document” covers reuse.

## Help

- `945ab375e3c` — `providers-claude.md` explains the wait after a steer.
- `8a95560467d` — `composer.md` and `thread-sidebar.md` explain model selection
  without a saved default and point to project settings.
- `9bc296024ae` — `providers-codex.md` explains supported effort from the
  target configuration and retains Scient's service tier policy.
- `0aac38f4dc0` — `composer.md` covers compaction and queued messages after restart.

## Verification

The integration merge passed local and hosted provenance and hosted documentation.
The protected checks passed for eight areas and test placement. The frozen
install, branding, knip, catalog check and affected typechecks covered the
desktop, web, mobile, server, relay, client runtime and provider changes.
Changed TypeScript lint reported three upstream warnings and no errors.

- Server rerun at the integration tree passed 3,320 tests with 10 skips. The
  incoming Windows watch test timed out on this Mac. A standalone native
  watch reported rename even on update. The worker runs only on Windows.
  Leave that test intact for hosted coverage.
- Web passed 1,282 tests. Desktop passed 104 with two skips. Mobile passed
  1,373 and Nitro 10. Changed provider, shared, client and source control tests
  passed. Client lifecycle and relay story runs each passed 37. Relay units
  passed four with two live skips.
- First CI corrections at `b7e5b3d8284` isolate two tests using process-wide
  spies or globals, shorten Scient copy, exercise the packaged Linux updater
  and assert the selected queue position after failure. The focused reruns
  passed 58 desktop tests with two skips, 115 server recovery tests with one
  skip, 220 provider and tool tests, 76 PDF tests and 24 web tests.
  The two Codex input tests passed at `4378952572e`. A refused prompt keeps
  its original sort key unless the user has explicitly moved it. Another
  118 tests passed after checking the dialog id and using T3’s free, purgeable
  and file-backed page counts in the macOS memory fixtures. These
  runs overlap. Paid model evals, real sign-ins, native Windows and Linux
  installations and live mobile devices were not exercised locally.

Review restored the launch and handoff instructions. Removed an unused
webhook wording replacement after T3 shortened the source text.
Scient’s saved-summary tool now explains pagination once in the offset field.
The tool list measures 178,097 bytes, below the prior 178,113. The queue contract
now distinguishes steering one held message from releasing the whole queue.
The existing linked workflow tool name mismatch is a separate repair.

See PR #1695 for final checks, independent review, visual evidence and acceptance.
