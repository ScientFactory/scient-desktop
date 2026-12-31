# T3 alignment through fef5e73d540, 2026-12-31

Scient PR #1768 improves draft and queue recovery, repository selection, document rendering,
desktop capture and mobile settings. Release and deployment remain separate.

## Boundary

- Owned base: `39f360105c7c31575eab5cdb04ababdad7078abd`.
- Previous official boundary: `b5bd152def9492fca495f3869467b7ff9db4fca1`.
- Frozen official target: `fef5e73d5402b74b3132d34131c6020e51ccf5ad`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 257 official commits, 868 incoming paths, 466 same-path overlaps with Scient, 180 initially unmerged paths.
- Literal integration merge: `fa4e15b09bfe7d5978ecbb707b2cdff61f553f40`, tree `b597d188567dce51c25d295e643d8f1604ed68cf`; parents are the owned base and the frozen official target.
- Branch `codex/t3-sync-fef5e73d540-20261231` on `origin`. The official `upstream` push URL is `DISABLED`.
- The replacement rule kept the T3 PDF viewer deleted, leaving 179 paths for manual resolution.

## Integration and fork footprint

- **Composer and sidebar.** Use T3's selection cache, per-thread queue state, inline image quota and clone destination snapshot. Removed the second cursor cache and busy flag. Retained voice input, recovery of held work, machine identity, RTL layout, window election and coordinated file saves. Scheduled checks still carry revisions and held work does not count as a user send.
- **Settings.** Take shortcut aliases and diagnostics, overlay focus rules, Labs warning heading and mobile nested navigation. Keep Scient's settings structure, first-open warning, account and connector routes, theme names and app version. Mobile's SVG and selection changes require compatible native code.
- **Files and previews.** Reuse T3's Git Bash path conversion in Compute and its Office type table with the additional macro-enabled formats. Keep dual rooted file references, spaces in linked paths, citations, rename handling and retained Office sessions. Adopt editor identity, selection, scroll handoff and comment refresh. Apply the appearance change to Compute too. Move retained document lifecycle code behind Scient's own viewer interface separately.
- **Desktop and browser.** Take T3's active-window SnapShot routing, native macOS modifier helper, SSH reveal, update retry, Wayland recovery and hidden-tab improvements. Keep Scient's window ownership, download attribution and private sign-in handling. Full-tree selection still finds focused and queried records after the prefix. Keep T3's Playwright patch unchanged to keep the dependency graph aligned. Scient does not request its optional prefix limit. Window ownership and selection are candidates for separate Scient adapters.
- **Providers and tools.** Use T3's ACP batching, JSON-RPC errors, question follow-ups, delegation recovery and Claude background waits. Moved the one extra wait assertion into upstream coverage and removed the redundant suite and its manifest entries. Keep query ownership, credentials, connectors, nested skills, quota and Pi model identity, tool names, fork history and failure attribution. Refresh fixtures with the actual wait state, hub stream and remote delegation services.
- **Orchestration.** Take checkpoint recovery, streaming, usage-limit handling, workflows and SQLite changes. Preserve checkout protection, workspace binding, queue guarantees and command receipts. T3 cleanup events preserve the active provider and thread activity time. Apply that flag to late reports from an earlier session and to Stop clearing another provider's roster. Remove Scient's corrective second event and its row refresh. T3 migration 192 runs unchanged in slot 203 after Scient's shipped ledger through 202.
- **Build and documentation.** Keep the official SVG and Nitro patches and mobile fingerprint exclusion. Keep Scient's contributor trust, PR template, isolated test profiles, branding, analytics consent and release controls. Use T3's shorter internal guides with Scient-specific sections, including the isolated pairing base directory. Consider moving repeated testing and release sections to Scient-owned guides.
- **Boundaries.** No new restrictions on agent operations. No change to account or telemetry activation. The relay change is documentation only. No relay migration, service activation, signing, release, publication or hosted deployment is authorized by this alignment.

## Replaced T3 viewer

- `3380463082c` port to Scient's reader. PDF.js uses the owner window's pixel ratio for page and detail rendering and repaints on a scale change. See `pdfRuntime.find.browser.test.ts` › “renders PDF pages at the owner window scale and repaints when it changes”.
- `9ce5f62316e` Scient's reader already keeps zoom controls fixed. Added `ScientPdfReader.keyboard.browser.test.tsx` › “keeps both PDF zoom buttons in place as the percentage changes width”.

## Help decisions

- `d97297c5f14` appearance — updated appearance with creating, importing, editing and removing mobile themes.
- `e5b9b580efe` keybindings — updated keybindings with invalid shortcut diagnostics and recovery.
- `2cd613357e5` thread-sidebar — updated thread-sidebar with delegated usage limits and retry behavior.

T3's guide consolidation changed where its topics live. Scient publishes its own guide with separate navigation. The behavior changes above apply independently.

- `7cf36fb1260` README — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` activity-log — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` appearance — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` background-service — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` browser-import — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` browser — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` composer — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` cursor — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` custom-frontends — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` default-browser — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` diagnostics — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` diffs — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` faq — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` guest-links — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` install — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` keybindings — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` keyboard-focus — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` mobile-notifications — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` open-source-licenses — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` outside-agents — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` permission-modes — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` portable-handoffs — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` project-settings — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-acp — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-antigravity — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-claude — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-codex — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-copilot — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-grok — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-opencode — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` providers-pi — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` question-attachments — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` remote-access — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` secrets-1password-connect — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` secrets-1password-service-account — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` secrets — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` source-control — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` subagents — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` t3-connect-troubleshooting — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` telemetry — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` text-generation — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` thread-migration — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` thread-sidebar — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` tools — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` triage — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` updating — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` usage — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` voice-input — not applicable. Keep the existing Scient Help page.
- `7cf36fb1260` welcome-page — not applicable. Scient has no separate page for this topic.
- `7cf36fb1260` workflows — not applicable. Keep the existing Scient Help page.

## Translation decisions

No disputed keys or new terminology warnings in the merge log. Regenerated web, mobile and desktop catalogs and Wrapped resources. Updated Hebrew wording and retained localized Scient names. The terminology scan still reports 18 existing Polish web values with `odrocz` under the prior policy.

## Qualification

- The literal merge passed hosted provenance and documentation checks. Local verification covered frozen dependency installation, all 67 typecheck tasks, nine changed-path seam and placement checks, formatting, unused code, links, branding, translations and whitespace.
- Lint passed with 135 warnings. The diagnostics cover error causes (79), Promise.all (16), exit handlers (15), nested generators (11), loops (8), unbounded retry (4) and schema types (2). Revisit when changing those paths or before promoting these checks to errors.
- The first hosted run caught the obsolete provider reselection and test assumptions about an analytics device read, voice connection state and CSS from test-only class names. A direct paired socket must connect without reading analytics identity. The four Stop and recovery suites passed 102 tests locally after the change, including both cases while a provider launches. The client and browser fixture rechecks passed 46 tests.
- In the wrapped diff test the DOM reached line 1,000 before the viewer received the scroll event for it. Wait for event delivery before unmount. Both 20 px checks remain. The original missed by 1,140 px in two of three stress runs. After the change all 15 stress runs restored the line and a forced 40 px error still failed.
- Focused suites covered provider adapters, server orchestration, migrations, checkpoints, CLI and MCP, desktop, packaging, shared paths, Compute, queue and draft behavior, Hebrew layout, mobile, PDF and Office. The desktop and preview groups each skipped two cases. The Chromium density test simulates the display change.
- See [PR #1768](https://github.com/ScientFactory/scient-desktop/pull/1768) for the candidate review, isolated app evidence and hosted checks. Physical multi-display movement, live providers, signed builds, physical mobile devices, Windows and Linux GUI sessions remain unverified locally.
