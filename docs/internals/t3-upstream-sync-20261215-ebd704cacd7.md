# T3 alignment through ebd704cacd7 on 2026-12-15

## Boundary

- Owned base: `b9155cfbca6a3f852a010cc75f8faacb82015840`.
- Previous official boundary: `5fd5923c17174c512015a176ae418831e3bfdbc3`.
- Frozen official target: `ebd704cacd718e79e4d211eab29fa52c63daa8ce`, no tag at the target (nearest reachable: `android-beta-863`).
- Range: 59 official commits, 989 incoming paths, 446 same-path overlaps with Scient, 128 initially unmerged paths.
- Literal integration merge: `0d1c9ff27a9f0fc4da0ab71ac1a36548298aa2e2`, tree `fefe96a303905d918fc4f50985925ee587e2bb1d`; parents are the owned base and the frozen official target.
- Owned-main catch-up: merge `9ea09227635f7731f07b867976bbe2a69f6b14a0` of owned main `3881d6c9d01c9568ebda6dd1a336613e518e4cd9`.

[Scient PR #1414](https://github.com/ScientFactory/scient-desktop/pull/1414) uses
`codex/t3-sync-ebd704cacd7-20261215`. Only `origin` receives pushes. The official
`pingdotgg/t3code` upstream push URL is `DISABLED`. The owned base was the previous
alignment's head, which merged as #1408 before this branch was published; the catch-up brings
in that merge and the project Inbox (#1409). Only `useScientFolderActions.tsx` conflicted.

## What users get

- HTML previews keep their place across chat switches; plan previews lose a stray code box.
- Open files follow the checked-out commit. `~/` file links open under the real home folder,
  also after an agent runs `cd ~`.
- Diff comments survive the stacked view; RTF, ODP and dotfile previews are fixed.
- Popped-out composers get Home/End, menu focus and the model picker's scroll lock.
- Streaming replies, thread group dialogs, preview speech, the sidebar and model search do
  less work. Open-question lookups get an index.
- Agents can snooze a thread indefinitely, as T3 now allows.
- Dictation spacing for Hindi, Bangla, Arabic, Urdu and Persian; read-aloud handles long
  paragraphs and Chinese and Japanese sentences.

## Composition and review

- **Translations.** T3 #54122 moves to General Translation 12.0.0-samsara.21 and removes the
  synchronous resolver `m` (and `getActiveLocale`, `getI18nSnapshot`, `initializeI18n`'s
  function form, `mFallback`). Scient code follows T3's convention: components use
  `useMessages()`, helpers take a resolver (`mSource` default only where T3 uses one),
  already-async code awaits `getMessages()`, and synchronous stores keep `msg()` data until
  display. About 330 Scient files moved. Where a message used to be ready in the same tick as
  a side effect, the side effect now starts first (update install, update check and
  download, quote copy) so a refusal listener or clipboard write is not delayed. The
  Markdown editor reads its resolver through a getter backed by the owning component, so
  open documents follow a language switch. Scient's runtime keeps `setI18nLanguage` for the
  share page, writes the document direction when a language takes effect, and keeps the
  working language when a catalog fails to load.
- **Storage.** T3's `147_WorkflowStepThreadIndex` follows Scient's 152 as 153, byte-identical.
- **Server tests.** T3 deleted `WsRpcTestLayers` and four integration suites for real layers
  and stories. Scient's stub fields there have no new home; Scient-only conditions in the
  deleted suites were harness wiring, except Claude's requeued steer after a lost stream,
  which T3's new "holds queued messages including an unread steer" story now covers. That
  story, like RunExecution's lost-stream story, settles without an interrupt in Scient
  (committed root receipts settle as failed on a lost stream). `ws.ts` takes T3's seven RPC
  layers with Scient's changes moved into them; T3's two prefix groups stay out because
  Scient's groups serve those RPCs.
- **Service.** T3 #25999 copies the macOS launcher to a fixed path so privacy grants survive
  updates. Scient's launch agent already runs a fixed program (the service's Node with
  `runtime/service-launcher.mjs`), so its boot service sets no launcher directory and the
  user guide is unchanged.
- **Codex.** T3 #55888 waits for idle Codex sessions before replacing their tools; Scient's
  generation-numbered idle check and startup hold compose with it.
- **Desktop channel.** T3 #56211 (Nightly users stay on Nightly) matches what Scient already
  does for an explicitly chosen track; its test asserts the Beta case, since Scient retired
  Nightly.
- **Copy.** Moved ACP session deletion keeps "Scient thread"; the project Inbox tool from
  #1409 gets work-log copy, which T3 #56120 now requires for every served tool.
- **Agent access, principle 9.** Indefinite snooze over MCP is adopted. No new stricter limit.

## Verification

- All 65 typecheck tasks, `vp check`, knip, catalog validation, brand check, the seam check
  against the owned main and target, and the upstream provenance check passed locally.
- Focused tests: server conflict areas (37 files, 901 tests), stories, wire benchmark, ws and
  DocumentText (18 files, 215 tests); web unit and browser tests for every ported directory
  (Scient sources, accounts and provider connection 754 + 347; Markdown editor and PDF 602 +
  672; voice 102; i18n 300; files, timeline, extensions, desktop update and others 798);
  mobile, desktop and package tests next to their conflicts.
- See the PR for hosted CI, the independent review and the live check.
