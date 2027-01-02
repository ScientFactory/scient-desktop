# Performance regression checks

Compare matched workloads with `ab <checkoutA> <checkoutB>` on one machine.
Use each runner's `--help` for cases.

- [Server](../../scripts/metrics/server) — `vp run report:server run --only rest,quiet,working`
  measures fixed cost, thread scaling and editing throughput. Only startup and rest can run without the Claude CLI.
  Use `--no-agent-scope` **only on Linux** to match macOS and Windows.
- [Web](../../scripts/metrics/web) — install with `node scripts/node_modules/playwright-core/cli.js install --only-shell chromium`.
  For `vp run report:client`, inspect later long tasks in `--trace` for shortcut latency.
  Compare `--renders` runs separately. Use at least two independent runs per side.

## Scient comparisons on GitHub

Use a branch starting with `perf/compare/` for a same-repository PR that needs a
[performance comparison](../../.github/workflows/scient-performance.yml) against both its base and the integrated T3 commit.
For a manual run, choose the reference branch `main` or the T3 commit recorded in the
candidate's `upstream-state.json`. Ordinary PRs and the merge queue run no extra benchmarks.

For each pair, one Linux runner measures both revisions in A, B, B, A order. A is the reference.
On PRs, B is GitHub’s test merge. The main comparison takes A from the first parent of
that merge and verifies the second parent is the PR head. The base SHA in the event
can be older than the base used to build the merge.
The server uses synthetic state without provider turns. Its heap samples precede the first
message language analysis and citation style search. Both modules stay loaded after use.
Chromium loads production builds,
switches short and long threads, types, scrolls and opens the command palette.
An authenticated client can redirect from `/welcome` to `/getting-started`. The report
groups setup loads by destination and shows unmatched rows as `n/a`. Older samples
without a destination appear under `setup-unrecorded`. Use the thread load for a shared task. The home load
opens `/` and waits for the editable composer in the seeded project.

On opt-in PRs the comparison fails when the reporter flags a regression in cold script
count or decoded JavaScript size against the PR base. Timing changes and differences
measured against T3 or in manual runs are advisory. Incomplete or skipped workloads
fail every comparison, including T3 and manual runs. Download `performance` (base) or `performance-t3` (upstream) for the raw
samples, revisions and machine load. For each page, the first cold sample of each run
includes `scriptAssetBytes`, the decoded bytes received per local JavaScript asset.
Compare the names and sizes to distinguish a split into many small files from a new
large dependency. Script totals also include requests outside the local asset directory.
In `bundles/`, each Vite manifest (`reference.json`, `candidate.json`) has a matching
`.sizes` file with the raw byte count and relative path of each built script.
Follow `imports` from an entry and count each output file once to check its static cost.
Use the browser measurements to identify which dynamic imports actually loaded.
For cold and cached thread loads, `threadResources` records the first matching layout
script, chat script, shell request and requested thread snapshot when present.
Compare `startMs` and `endMs` to `readyMs` on the same navigation clock. Response end
does not include module evaluation or rendering. A missing entry can mean a renamed
chunk, a socket path or an unavailable timing entry. It does not mean zero cost.
After the timed interactions, the opt-in job traces one additional round per run.
Inspect `runs[].trace` in `web/a.json` and `web/b.json` for forced layout, long tasks
and sampled CPU time by source. The raw Chrome traces stay on the runner.
Chromium’s `domNodes` includes text, detached nodes and separate image documents.
Use `pageElements` for elements in the current document and `documents` to spot
additional documents such as SVGs. These counts are taken after garbage collection.
Repeat noisy results with more rounds before drawing conclusions. These runs do not
measure packaged Electron memory, paid model latency or long-running leaks.

## Wire and payload budgets

Capture both checkouts for stream, schema, sync or subscription changes.
[CI](../../.github/workflows/ci.yml) runs the checks. [The reporter](../../.github/workflows/thread-transfer-report.yml) posts results.

```sh
vp run report:wire run --out /tmp/before.json
# In the changed checkout
vp run report:wire run --out /tmp/after.json
vp run report:wire compare /tmp/before.json /tmp/after.json
```

- Bound bytes and rows before decoding. Represent skipped history as gaps only for clients
  that render them. Never detach visible fork ancestry. A page can start mid-run without a prompt.
- Keep raw command, tool and file-change bodies off snapshots. Stream command output through
  [CommandOutputHub](../../apps/server/src/orchestration-v2/CommandOutputHub.ts) before ingestion
  and only to expanded rows. Per-chunk events stall every thread.
- Seek indexes for cursors and recovery. Serialize log writes asynchronously.
  Coalesce background work per thread and ignore output deltas.

## Mobile switch metrics

Use [`vp run mobile:metrics`](../../scripts/metrics/mobile) on one device model with matching native
fingerprints and `--ab-rounds 2` or more. Dev supports render counts but tooling distorts heap growth.
Use iOS `--build release --soak <n>` for leaks. Android requires an attached emulator and dev build.

Nitro shares UIKit's thread. Mount first-screen atoms before app load, read synchronously and
submit rows in a layout effect. Measure the first Core Animation commit after `CellForItem`.
The next-frame mark can lag.

In `apps/mobile`, looping Reanimated commits can starve React under keyboard avoidance.
Use [Animated with the native driver](../../apps/mobile/src/features/threads/thread-work-log.tsx).

## Scient web checks

For `vp run report:client`, add `--fail-on-leak` to `run` with `--soak 12` or more to exit unsuccessfully for skipped
soak cases, incomplete samples or sustained growth above the report's thresholds. The report
still lists timing-only skips, which do not invalidate a complete soak. Repeat a growing run
to distinguish a leak from noise.

## Scient: typing beside documents

Chat typing must not pay for an open document. Two Chromium costs reached every keystroke:

- When layout is pending, reading `Selection.isCollapsed` flushes it; `anchorNode`, `rangeCount`,
  `getRangeAt` and `Range.collapsed` do not. Handlers for document-wide `selectionchange` or `keyup`
  read the range instead. PDF.js's own handlers needed a patch for this; see `UPSTREAM.md`.
- React copies a controlled textarea's value into `defaultValue` after each change, replacing its
  text node. Chromium then rechecks `:has()` on the textarea's ancestors and restyles the whole
  subtree of an ancestor that anchors a `:has()` before a combinator (`X:has(…) Y`). Keep `:has()`
  off `body`, `html` and `:root`; key such styles off an attribute on a small element.
  `universalSiblingSelectors.test.ts` enforces this.

Check with a production build, a long PDF, a source file and a Visual LaTeX document open, typing
into the composer and into Ask in chat under CPU throttling. Event Timing and Long Animation Frame
entries name the cost. Development builds overstate React rendering several times over.

## Mobile looping animations

`apps/mobile/package.json` enables Reanimated's `DISABLE_COMMIT_PAUSING_MECHANISM` for iOS keyboard
avoidance without React Native's `preventShadowTreeCommitExhaustion`. Continuous Reanimated frames
(`withRepeat`) commit to the shadow tree every frame and can starve React's JS commits, freezing the
screen (or aborting in dev with `ShadowTree.cpp: assertion failed`). Use React Native's `Animated`
with `useNativeDriver: true` for looping animations that run beside heavy content (see
[`thread-work-log.tsx`](../../apps/mobile/src/features/threads/thread-work-log.tsx)).
