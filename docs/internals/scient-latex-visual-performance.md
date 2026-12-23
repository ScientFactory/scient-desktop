# LaTeX Visual performance

Visual mounts the whole document once and never swaps blocks out, so its
performance depends on keeping every per-transaction and per-frame cost
independent of document length. The design is in
[LaTeX Visual](./scient-latex-visual.md#paged-paper-and-reading); this page
holds the gates and how to measure them.

## Gates

Measured on a production build in Chromium, on a real 104-page thesis and on a
synthetic 300-page manuscript.

1. **The app never freezes.** No frame is blocked for more than 50 ms while
   opening, scrolling or typing (Long Animation Frames, with attribution).
2. **Opening.** The first screen is readable within 1 s of parsing; the whole
   document is loaded and editable within 3 s on the thesis.
3. **Ordinary typing.** p50 at most 16 ms and p95 at most 32 ms, input to paint
   (Event Timing).
4. **Stability.** Content that did not change moves 0 px, except when the caret
   is brought into view or on explicit navigation. While typing the app makes no
   scroll writes other than caret-into-view; writes are counted by
   instrumentation.
5. **Memory.** Renderer memory is stable across repeated open/close cycles.
6. **Correctness.** The source round-trips byte-exactly; loading creates no undo
   entries and publishes no source; the Visual suites stay green.

## Measuring

```bash
node apps/web/scripts/latex-visual-benchmark.ts --pages 300
node apps/web/scripts/latex-visual-benchmark.ts --fixture path/to/paper.tex --json out.json
node apps/web/scripts/latex-visual-benchmark.ts --electron --pages 10 --scenarios open,adjacent,equation
```

The script builds `latex-visual-benchmark.html` with
`latexVisualBenchmark.config.ts` (the app's Vite config, unminified), serves it,
and drives Chromium with Playwright. Without `--fixture` it generates a
deterministic manuscript (`visualBenchmark/latexBenchmarkDocument.ts`); a
fixture stays local. With `--electron` the same page runs in a hidden desktop
Electron window with a disposable profile, offscreen rendering at 60 Hz
and background throttling disabled. A median idle frame interval above
50 ms aborts the run before measurements start.
It excludes the file panel, actual chat, disk persistence and app startup.
Memory sampling needs Chromium. Available scenarios include the following.

- **open** uses the same staged reveal as standard Visual. The clock starts
  when the harness supplies the source. `editorReadyMs` records the editor's
  first successful opening callback. `formulasReadyMs` is when the harness
  first confirms the revealed paper is editable, pagination has settled and
  all equation previews report completion. The separate `settledMs` includes
  three seconds of observation without a long frame. A timeout or a changed
  source prevents the interaction scenarios from starting.
- **equation** is opt-in with `--scenarios open,equation`. It opens a fresh
  in-memory copy with two identical fractions at the start of the document
  body. It clicks after the denominator of the second fraction and sends 7
  immediately. The report separates focus, the first animation callback
  showing the expected field value and caret, and exact source acceptance.
  This measures a warm reopen. No physical presentation or disk save is timed.
- **adjacent** drives a separate contenteditable with 30 scheduled keys
  during a reopen. It checks focus and text and reports how many keys
  overlapped preparation. Scheduled latency includes waiting for dispatch
  and clock alignment uncertainty. Dispatch latency starts in the renderer.
  Both end at an animation callback. Use desktop timing below for real chat.
- **scroll**: jumps to 25/50/75/95/10 % as a scrollbar drag would; time until
  the screen is ready, drift of the content under the reader from the first
  painted frame, and app scroll writes. Compare the change in scroll offset
  with the change in the anchor's document position. To isolate the effect
  of skipped layout, repeat with `--eager-blocks`, which forces top-level
  document blocks to stay visible for that benchmark run.
- **typing** sends a burst to a mid-document paragraph and reports Event
  Timing, frame callbacks, paragraph movement and scroll writes. Missing
  Event Timing coverage can leave the latency percentiles null.
- **structure**: reopen the original document, then Enter, typing, Backspace,
  undo and redo; latency, stability, and that undo restores the scenario's
  starting source exactly. Undo stops at that source receipt.
- **memory**: repeated open/close cycles (`--cycles`), heap, nodes and
  listeners after garbage collection.
- **wheel**: wheel-scrolls from the top as a reader does; every frame gap
  (over 50 and 100 ms, p50, p95, worst) and long frames. `--wheel-steps`,
  `--wheel-delta` and `--wheel-wait` shape the scroll. `--cpu-throttle 4`
  slows the wheel and typing scenarios to a busy laptop's speed.

`--profile open|typing|structure|wheel` adds a sampled CPU profile, `--shots dir`
saves screenshots, `--skip-build` reuses the last build. A development build
(`NODE_ENV=development`) shows the React render cost a dev app pays.

Per-key stages (dispatch, React render, first frame, settled, second frame,
renders per key) against the Markdown editor in the same run:

```bash
cd apps/web && vp test bench --run --project browser --maxWorkers=1 \
  --reporter=verbose --silent=false src/scient/latex/LatexVisualEditor.typing.browser.bench.tsx
```

`LatexVisualEditor.typingRenders.browser.test.tsx` holds the cheap guard: typing
renders no React component per key.

## Local desktop timing

In a Scient Dev window, set `sessionStorage["scient.visual.timings"] = "on"`
before opening standard Visual. Type in chat during opening and again after
the paper appears. Click a formula and immediately type. Read the local
performance timeline in that window.

```js
console.table(
  performance
    .getEntriesByType("measure")
    .filter((entry) => entry.name.startsWith("scient-visual:"))
    .map(({ name, startTime, duration }) => ({ name, startTime, duration })),
);
```

`ready` starts at the Visual surface commit, so earlier file selection and
file reads can be outside the interval. `chat` and `paper` record keydown
to dispatch and to the next animation callback. `opening` means a Visual
session was still preparing when the key arrived. `after` covers later keys.
`equation-with-input` measures successful pointer handoff with queued input.
Use the equation scenario above to verify the actual digit and source.
Durations are in milliseconds. Each series resets after 256 samples.
Remove the session storage key and close Visual to stop recording.

## Results

The measurements below are historical baselines. They predate batched
measurement, full replanning after layout changes and recent source checks. They do not
qualify the current paged editor. Recheck opening, scrolling and typing together
with PDF fidelity before treating the performance gates as passed.

Event Timing reports only interactions of 16 ms or more, so faster keystrokes
are shown as "<16". Renderer memory is the resident size of Chromium's renderer
processes; it includes the browser's own baseline (about 0.8 GB with an empty
page in the benchmark).

On the thesis (104 pages, about 3,600 rendered formulas):

|                                        | Result                                       |
| -------------------------------------- | -------------------------------------------- |
| First screen readable                  | 0.22 s                                       |
| Loaded and editable                    | 0.55 s                                       |
| All formulas rendered                  | 3.6 s                                        |
| Longest frame while opening            | 107 ms (one frame)                           |
| Jump ready / drift                     | 28–42 ms / 0 px                              |
| Typing p50 / p95                       | <16 / 16 ms, 0 px movement, no scroll writes |
| Enter, Backspace, undo p50 / p95       | <16 / 152 ms, 0 px movement                  |
| JS heap, one document open             | 84 MB peak, 76 MB steady                     |
| JS heap, three documents open          | 152 MB peak, 112 MB steady                   |
| Renderer memory, one / three documents | 1.1 / 2.0 GB steady                          |
| Six open/close cycles                  | heap +1 MB, no node growth                   |

On the synthetic 300-page manuscript:

|                                         | Result                  |
| --------------------------------------- | ----------------------- |
| Loaded and editable                     | 7.3–8.6 s               |
| Every block rendered once (settled)     | 26–29 s, ~10 s blocking |
| Longest frame while loading             | 218 ms                  |
| Jump ready / drift                      | 58–83 ms / 0 px         |
| Typing p50 / p95                        | 24 / 32–40 ms           |
| Enter, Backspace, undo p95              | 0.7 s                   |
| JS heap / renderer memory, one document | 254 MB / 1.5 GB steady  |

## Historical limits

These limits describe the continuous-paper baseline above, before restored
paging. They do not establish current qualification; rerun the complete
opening, scroll, typing and source checks for the candidate being reviewed.

- **Rendering every block once costs more since PR #353's editor work was
  merged.** On 300 pages the idle pass that renders each block once (so jumps
  land exactly) now keeps the main thread busy for about 10 s over 26–29 s
  after opening, in short frames, against 1.4 s before; opening is 7–8.5 s
  against 4.9 s. The 104-page thesis is unaffected in practice (editable
  0.8 s, settled 1.9 s). The cause is not yet profiled.

- **Per-transaction cost still grows with length.** Tiptap's React node-view
  registry copies every renderer when one mounts and re-renders every portal,
  and ProseMirror compares the document's top-level blocks on each update. On
  300 pages this keeps loading frames near 100–180 ms and typing at 24 ms.
- **Structural edits** (Enter, Backspace across blocks, undo) re-project the
  edited source synchronously and recount references; on 300 pages the slowest
  take about half a second.
- **Opening** builds the whole parsed document once and counts its references
  before the first slice (loading then reuses those nodes), and the final slice
  recounts once; with the first formula results this gives one frame near
  100 ms on the thesis. Gate 1 (no frame over 50 ms) is therefore not met while
  opening; it holds while scrolling and typing on the thesis.
- **Memory** grows with the mounted document: a whole thesis adds about
  0.3–0.4 GB of renderer memory (its DOM is about 0.5 M nodes, formulas
  included).

## What made it slow, and must not return

Editing now validates paragraph splits, joins, deletion and source-history
inverses against the changed source window and its adjacent blocks. Exact source
patch checks and semantic round-trip checks remain mandatory. Setup changes,
generators, source-only syntax and document-wide column composition retain the
full projection fallback. Unchanged model subtrees and document encodings retain
their immutable identities; new split blocks receive distinct rendering IDs.

Reference updates compare cached counter dependencies before recounting. Prose
structure, formula bodies with unchanged row commands and table-cell writing
map existing targets. Changed headings, captions, labels, equation rows, compiled
bibliography or source-wide counter controls invalidate the count. Deleted target
positions and manual contents entries retain conservative recounting.

Offscreen measurement and formula warming wait for an input pause and the end of
composition or dragging. Visible layout and explicit math editing stay immediate.
Paragraph remeasurement retains flow-unit identities when line dimensions and
break constraints are unchanged. If their mapped source ranges and placements
also agree, paging keeps its current decorations without publishing another
presentation transaction. Wrapping and structural changes still run the planner;
font, width and document-style changes invalidate the measurements. Column
boundaries keep their identities while their mounted container survives an edit.

Reading anchors map through edits below the reading line without synchronous
hit testing. Capturing a new anchor uses the page geometry to find visible text
before falling back to browser hit testing. Resize deliveries share one anchor
correction before paint and ignore blocks entirely below the reading line;
page layout, zoom and edits above the anchor retain their correction paths.
For typing, the anchor uses the page plan to identify the block and page.
Only the first key needs layout to decide whether to hold that line. Paging
reads the paper origin and block positions in the same frame so a scroll
during a yield cannot change their relative positions.
Paging reads repeated-table heights before writing intrinsic sizes, and checks
footnote sizes after writing the complete group of positions.

Superseded typing may let its worker finish under the existing deadline without
publishing its abandoned result or restarting the parser. Wrapper-only React
views avoid refreshing for body edits; presentation-only transactions do not
refresh the toolbar.

Unconverted writing checkpoints use the shared document recovery database,
with token ownership and changed-block writes in one IndexedDB transaction.
The first checkpoint stores the baseline and all authored blocks; later ones
store changed blocks, remove obsolete blocks and replace the small owner record.
Accepted source marks that input clean while keeping its block encodings warm.
Opening imports pending input into the established recovery workflow before
retiring its exact token. Explicit exit and storage failures retain the existing
synchronous snapshot fallback. Visual allows 16 MiB per document for the
source and authored blocks, counting two bytes per code unit. Other editors
keep the 4 MiB limit. The database allows 32 owners across all editors.

Only startup import and the synchronous fallback pack large snapshots.
Below 2,097,152 characters they keep plain JSON. Above that threshold they
use DEFLATE when it saves space and the UTF-8 input fits within 32 MiB.
The reader checks the decoded size and SHA-256 before parsing. Older builds
can read plain JSON only. If the synchronous store is full or unavailable,
a failed import leaves the pending journal intact. Visual opens read-only
with View, Copy and Discard. Discard checks the token and reads startup
recovery again so another writer's replacement survives. A failed checkpoint and
fallback can still leave edits without a recovery copy.

These are implementation changes, not new benchmark results. The recorded
measurements above predate them; qualify interaction latency and PDF/layout
fidelity together when running the benchmark and browser checks.

Each of these was found by measurement and costs time in proportion to the
document on every transaction or frame:

- per-object editor, document and window listeners (one shared set per editor
  instead);
- editor state that changes on every page-plan revision: reading the plan's
  revision through `useEditorState` rendered the whole editor after nearly every
  key and while scrolling (about 13–16 ms per key in a development build). The
  visible-page tracker follows the revision from transactions instead;
- node views and controls that render when only their text changes: a theorem
  or proof statement view, a wrapper such as the abstract (each transaction
  brings new decoration arrays), and the list controls reading the list node;
- `useEditorState` selectors in node views that recompute on every transaction
  (`useLatexReferenceState` recomputes when references are counted again);
- a constructed stylesheet adopted by every formula's shadow root (one `<style>`
  per root instead);
- universal sibling selectors such as `> * + *` (a test forbids them);
- slices sized only by a time budget, which shrink to one block when the fixed
  cost per transaction grows (slices grow with the loaded document);
- toolbars searching the workspace on every render (only the active one does);
- attribute writes to ProseMirror-owned blocks without pausing its DOM observer,
  which makes it redraw the block;
- a layout pass for every `content-visibility` reveal. A reveal now starts one
  only when the block's rendered size differs from its skipped size. Observing
  a block reports its size once, which at its reservation is no change.
  Chromium reports the resize before or after the reveal event, sometimes
  several frames later, so a block revealed unchanged pages on its first
  resize report before its next hide or an edit to it. A block that paged pages
  again on each later resize until its next hide or edit, at most eight times,
  which restores the passive page gaps its reveal dropped;
- republishing spacers from positions read back from layout, which drift by
  fractions of a pixel: within the 1 px that needs no spacer, a pass keeps the
  published value, so an unchanged layout publishes identical decorations;
- comparing intrinsic sizes as strings, which never matched the style's
  six-digit serialization and rewrote every block's style on every pass.
  Reservations are now whole 1/64 px layout units written rounded up: Chromium
  truncates lengths to units and ProseMirror rewrites a block's style text when
  its decorations change, so a rounded-down copy shrank skipped blocks;
- reading block origins across work slices: a block revealed between slices
  moved the blocks read after it, misplacing whole pages until the next pass.

Scrolling the 61-page synthetic manuscript at 4× CPU throttle, these took long
frames from about 13 s to about 1 s per 15 s, and at 1× from about 4 s to none.

Wheeling 24,000 px down the 60-page synthetic manuscript and back up (Chromium,
device scale 2, 1×), the reveal changes with same-frame origin reads took paging
passes from 118–124 to 3, long frames from 22–32 (62–133 ms blocking) to 0–2
(at most 5 ms), and frames over 50 ms from 2–7 to none (3 runs before, 8
after). Scrolling back up pages nothing. Before, 4–9 prose blocks in the
scrolled range ended away from their planned tops; now none do, and a paragraph
that grows while skipped pages twice once revealed and leaves every block in
place. Opening publishes the same geometry and decorations, and typing produces
the same document and geometry.

Remaining limits: a block split by a page break can page once on its first
reveal, because its reservation is the planned span rounded to a unit while its
spacers are truncated. Beyond 10,000 px a six-digit style cannot hold a unit.
A late display preview can still move later blocks after its pass has read
them, and a cold relayout of that manuscript still places 41 prose blocks
differently from the incremental one.

Sibling `:has(+ …)` rules on document blocks made each top-level insertion or
removal restyle every block Chromium marked as affected by `:has()`, up to about
4,000 elements in that manuscript. `latexBlockNeighbours.ts` now marks a block by
the block after it in the document (`data-latex-before-display`,
`data-latex-run-in`), and a test forbids sibling `:has()` in Scient styles. That
cut the long frames of showing the manuscript's tab from about 6.1 s to about
2.9 s at 4×. Most of what remains is the style and layout of the inserted content.
