# Visual performance

Measure the paper and the surrounding app separately. A lower layout cost helps
only if keys still arrive promptly, the caret stays put, and the file saves
correctly. Chat must remain usable while a long paper opens, scrolls and closes.

## What runs during editing

- [Opening](../../apps/web/src/scient/latex/scientTeX/useDocumentOpening.ts)
  associates a prepared projection with the current input. Large documents can
  use a worker. Treat a stale response as obsolete.
- [Ink](../../packages/ink/src/VisualInk.ts) keeps a viewport with a margin,
  reuses surviving rows and retains a bounded set for reverse scrolling. A
  small native scroll can reuse the margin while updating the page indicator.
  Edits and resizes still require fresh layout.
- [Layout](../../packages/ink/src/ink/layout.ts) reuses measured advances by
  font and grapheme. A recycled canvas must match the physical size or be
  resized. Clear pixels, labels and math content before assigning another row.
  Check focused, selected, matched and right-to-left content on the way back.
- Keep server work, PDF generation and full-document work out of ordinary
  keystrokes. Measure changes that can invalidate later content separately,
  particularly heading edits, numbering, references and table geometry.

## Qualification targets

These are goals for a production build on both a long real manuscript and a
synthetic stress document. They are not measured guarantees.

1. Inspect main-thread frames above 50 ms during opening, scrolling and typing.
2. Aim for a readable first screen within one second of parsing and an editable
   thesis within three seconds. Record time from the open action as well.
3. Aim for ordinary input-to-paint latency at or below 16 ms median and 32 ms
   at the 95th percentile. Count delayed keys, including those over 100 ms.
4. Keep unchanged content stationary except for explicit navigation, reflow
   caused by the edit and bringing the caret into view.
5. Verify bounded memory across repeated open, scroll, close and reopen cycles.
6. Verify exact source, selection, undo and recovery. Merely reading a paper
   must not create an edit. Follow the [editing contract](scient-latex-visual.md).

## Reproduce the measurements

From `apps/web`, run `vp run test:performance`. The
[Visual browser benchmark](../../apps/web/src/scient/latex/inkPerformance.browser.bench.ts)
mounts 601 paragraphs, including inline fractions. It measures 60 edits and 60
scroll updates through layout, then checks the last row and the source. It runs
alongside the Markdown benchmark. It excludes OS input, frame scheduling and
presentation. The [scroll regression](../../apps/web/src/scient/latex/scientTeX/inkScrollReuse.scient.browser.test.ts)
separately checks repaint, accessibility, selection and undo.

For an end-to-end comparison in production Electron, keep the app version,
fixture, profile setup, window size, device scale and typing pace comparable.
Run one build at a time, reverse which build runs first between pairs, and
keep every completed run. Use fresh disposable profiles and copies of files.

| Workload          | Record and check                                                                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open and navigate | Time the first readable and editable states separately. Visit a late page, jump back, resize and compare with the same PDF revision.                                                          |
| Type in the paper | Type 60 characters with 22 ms between keys. Check the saved bytes including untouched content. Repeat with a heading and a numbered equation.                                                 |
| Chat              | Repeat the burst with a stationary paper, while advancing 1% of the available scroll distance per frame, then after closing it. Check draft and selection. Test submission with a local stub. |
| Math              | Type `\alpha` with 55 ms between keys. Time acceptance with Space separately. Check preview, insertion, undo, redo, save and reopen.                                                          |
| Scroll            | Compare short wheel movements and large jumps in both directions. Record individual slow frames as well as total work. Check that row reuse never carries over another selection or label.    |

Report the sample count, per-run medians, pooled median and p95 for each
workload. Keep opening waits separate. A timer scheduled from an animation
frame after keydown is a responsiveness estimate. It includes scheduling
delay and cannot prove when pixels reached the screen. Compare event dispatch,
frame callback and timer times for the same slow keys before assigning blame.

The Windows comparison in this change found lower median scroll work and
lower median chat latency during continuous scrolling. Slow stationary-chat
keys and math command entry took longer in that sample. The cause remains
unresolved. Recheck those workloads before claiming a general latency win.
