# T3 alignment through b5bd152def9, 2026-12-30

Scient PR #1740 brings project grouping into General, updates provider sessions and restores search and media controls. The merge keeps the Scient readers, accounts, consent settings and publication controls.

## Boundary

- Owned base: `ba88ffb05744fecadec2b3aaab3248c9816d1955`.
- Previous official boundary: `e90402d94a61df5e6acc55b696880f258803380a`.
- Frozen official target: `b5bd152def9492fca495f3869467b7ff9db4fca1`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 322 official commits, 1184 incoming paths, 442 same-path overlaps with Scient, 143 initially unmerged paths.
- Literal integration merge: `cec4a404d76e32018cfd75c059c143af11d1b90d`, tree `da9b65c5fe2ea72942be1f4d823c0a8e50491cbe`; parents are the owned base and the frozen official target.
- Branch `codex/t3-sync-b5bd152def9-20261230` on `origin`. Official `upstream` push URL is `DISABLED`. No owned-main catch-up at qualification.
- The replacement rules kept three PDF paths deleted. That left 140 paths to resolve. The 442 overlaps include files Git merged on its own.

## Integration and fork footprint

- **Settings and sidebar.** Take T3's General grouping, pinned ordering, advanced Worktrees option and Labs search phrase. Remove duplicate group tint and color checks. Keep Scient's icon rail, right-to-left layout and scheduled task revisions. The rail and Scient settings rows are candidates for separate components.
- **Chat and files.** Use T3's selection, picker, lazy file tree, Markdown cache and scroll restoration. Drop the previous selection bookkeeping and obsolete helpers. Keep citations, queued voice input, Overleaf, source renames and file identity. Include the source and rendered text of Scient's KaTeX nodes in lazy Markdown search. Move the math adapter out of shared rendering code if the hook gets wider.
- **Browser.** Use T3's desktop history replay and snapshot formats. Restore private document and history flags when an invited sign-in tab reconnects. The next real main-frame navigation ends the private document. This protects another person's private input under the existing privacy exception. Keep Scient's export checks and private account handoff.
- **Providers.** Take T3's ACP Stop handling, process sharing and Codex server refresh. Bind connectors to the same thread-scoped objects passed to Antigravity and test that identity at the new extension seam. Keep the 1.4.2–1.4.5 workflow exception for old installations to protect workspace skills. Retain account cancellation and delivery guards. Prefer moving those checks into provider-owned hooks in a separate change.
- **Orchestration and storage.** Use the listener owner, PR settlement choice, task acknowledgements after reply, and T3's scoped vacuum. Preserve worktree release on slow forks, frozen handoff evidence, guest expiry in the transaction and bounded space reclamation. Apply official migration 191 as Scient 202 to preserve the deployed ledger. Keep Scient links, legacy URIs, DOI and PMID recognition and macro-enabled presentations.
- **Desktop and mobile.** Use T3's executable entry point, native notification handoff and mobile settings flow. Keep Scient icon assets, desktop identity, Connect routing and existing activation gates. The relay diff is Vite configuration only. This alignment grants no deployment, publication, signing, telemetry activation or release authority.
- **Build and CI.** Regenerate the lockfile from the owned lock and verify a frozen install. Account for shared Vite inputs in packaging and qualification, five Ghostty targets and mandatory fork archive verification even on queue reuse. Keep the fork's delivery gates. Move input lists to a common Scient classifier in a separate change if they keep drifting.

## Replaced T3 viewer

- `3cb16d1e2a8` port to Scient's PDF reader in `pdfFindController.ts`. Match soft hyphens and combining marks, and return no hits when normalization erases the query. Covered by `pdfFindController.browser.test.ts`.
- `9ba48c54ea8` port to the Scient PDF header and shared document Find bar using T3's key helper and search landmark. Covered by `ScientPdfReader.keyboard.browser.test.tsx` and `ScientMarkdownControls.browser.test.tsx`.

## Help decisions

- `7da2a9a46dc` keybindings — updated keybindings.
- `0d192b7397b` subagents — updated providers-codex.
- `8c8c59609e3` devices — updated devices.
- `6925883324e` source-control — updated source-control.
- `b02efac6729` composer — updated composer.
- `f0a60e0f54c` providers-opencode — updated providers-opencode.
- `f0a60e0f54c` remote-access — updated remote-access.
- `f0a60e0f54c` t3-connect-troubleshooting — updated remote-access.
- `f0a60e0f54c` updating — updated updating.
- `56a41b0c684` guest-links — updated thread-rooms.
- `6507e7e9e61` composer — updated composer.
- `6507e7e9e61` tools — updated tools.
- `6253b6a6795` outside-agents — updated outside-agents.
- `d162d2b47b5` remote-access — updated remote-access.
- `af9d744d9f9` project-settings — updated project-settings.
- `af9d744d9f9` subagents — updated composer.
- `af9d744d9f9` thread-sidebar — updated thread-sidebar.
- `af9d744d9f9` workflows — updated workflows.
- `cb4b6dac9ed` providers-antigravity — updated providers-antigravity.
- `3dd4e409113` thread-sidebar — updated thread-sidebar.
- `813231d37cb` keybindings — updated keybindings.

## Translation decisions

Regenerated web, mobile and desktop catalogs. Kept incoming wording on all 24 disputed entries below, with product naming and Hebrew directionality handled in the final catalogs. No new terminology warning. The 18 existing Polish web matches for `odrocz` remain under the prior terminology policy.

- apps/web/zh.json — `69a884e0636c4ba8`.
- apps/web/sv.json — `693ea2b78c273b2a`, `0b0f57c90ecf9e63`, `f5416717675d12c3`.
- apps/web/ru.json — `2b2a670d42a82cb0`, `f5416717675d12c3`, `69a884e0636c4ba8`.
- apps/web/pt-BR.json — `693ea2b78c273b2a`.
- apps/web/pl.json — `693ea2b78c273b2a`, `0b0f57c90ecf9e63`.
- apps/web/ko.json — `0b0f57c90ecf9e63`.
- apps/web/ja.json — `0b0f57c90ecf9e63`, `69a884e0636c4ba8`.
- apps/web/es.json — `693ea2b78c273b2a`.
- apps/web/de.json — `0b0f57c90ecf9e63`.
- apps/mobile/zh.json — `99dc2bc33b72657d`.
- apps/mobile/sv.json — `99dc2bc33b72657d`.
- apps/mobile/ru.json — `99dc2bc33b72657d`.
- apps/mobile/pt-BR.json — `99dc2bc33b72657d`.
- apps/mobile/ko.json — `99dc2bc33b72657d`.
- apps/mobile/ja.json — `99dc2bc33b72657d`.
- apps/mobile/fr.json — `99dc2bc33b72657d`.
- apps/mobile/es.json — `99dc2bc33b72657d`.
- apps/mobile/de.json — `99dc2bc33b72657d`.

## Verification and limits

- Node 26.15.1 and pnpm 12.26. On `68bdb427364`, typecheck passed all 66 targets. Lint, formatting, Knip, branding, i18n, changed-path seams, provenance and diff whitespace passed. Provenance also passed on the new pin. Comparing against each revision's own T3 base, 2,642 shared files differ, up 23. Shared additions rose by 10,494 and removals by 10,221, including baseline movement. One more T3 file is absent.
- Lint reported 133 warnings. There were 77 missing error causes, 16 Promise.all calls in Effect, 15 failure-only exit callbacks, 11 nested generators, eight accumulator loops, four unbounded retries and two schema type suggestions. Address remaining warnings by domain before the rules become errors.
- Focused runs included 2,046 server provider tests and 305 package tests, 234 desktop tests, 199 mobile and 85 Nitro tests, settings and chat Chromium suites, migrations, guest handling, handoff, and real desktop launch. Counts describe individual runs and may overlap.
- First hosted run on `cec4a404d76` exposed stale browser mocks, server branding and peer tool names, a missing response callback in the task delivery harness, Claude fork files and Muse replay expectations, Hebrew punctuation, math search and CI simulation gaps. Repeat runs passed 132 server, 91 rollback and replay, 83 Muse, 179 web, 109 document Chromium, four Hebrew, 69 workflow, 236 gate and 23 workflow credential tests. Browser and runtime tests passed 150 with one skipped. Preserve the exact measured Scient agent budget, up 30 bytes per prompt and 79 bytes in the tool list for the changed instructions and tool schemas.
- Independent Claude Opus 5.6 review identified the sign-in reconnect and empty normalized PDF query cases. Both have regression coverage. Recheck restricted the restored private flags to actual desktop reattachment so a newly blank page can report a crash. The browser suites passed 147 cases with one skipped. The Droid and Pi publication guards now include the shared Vite config, with 12 passing guard cases. The live test also caught chat handling the reverse shortcut in the PDF header. Word and transcript shortcuts and handoff measurement are separate work.
- Compared a fresh macOS Scient dev app at the owned base with the candidate using synthetic files. Checked light and dark settings, narrow layouts, grouping, Labs persistence, Worktrees, paused video menu, scroll restoration and forward and reverse PDF search. PR #1740 carries the captures and the owner's acceptance of agent visual review.
- The four hosted Office jobs stopped at the upstream archive's HTTP 500 before running document cases. All four real-engine cases passed locally with the installed pinned LibreOffice build on Apple Silicon. The original archive digest was not verified locally. No download or digest control changed. No live provider login, hosted service rollout, native mobile interaction or Windows or Linux desktop session was performed locally. See the PR for final hosted and visual evidence.
