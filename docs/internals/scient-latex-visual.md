# LaTeX Visual editing

Owner: Yaacov

Updated: 2027-01-02

## Purpose and scope

Visual lets someone edit a LaTeX project on paper and keep working in the
same `.tex` files in Source or another editor. The change replaces the editing
engine behind **Visual**. The view switch, writing tools, shortcuts, page controls
and file workflow remain the user's points of reference. There is one Visual
renderer. No preference, migration or new file format is required from a writer.

The goals are to keep typing and chat responsive with a long manuscript open,
preserve the source around each edit, and bring the editable page close to the
compiled paper. Each goal needs separate evidence. A fast redraw can still place
the caret incorrectly. A convincing rendering can still save the wrong bytes.

Use [LaTeX Help](../user/latex.md) for instructions and
[editing-command placement](../design/editing-commands-placement.md) for control
decisions. The [earlier authoring proposal](scient-latex-visual-authoring-proposal.md)
records design history. The [previous behavior reference](scient-latex-visual-baseline.md)
retains the earlier control map and construct-specific cases for regression
review. This page owns the current architecture and expected
behavior. The [performance guide](scient-latex-visual-performance.md) defines
what to measure and how to report regressions.

Read [design decisions and their limits](scient-latex-visual-decisions.md) for the reasons behind these boundaries and when to change them.

## Component ownership

| Responsibility                                                          | Where to make a change                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Read source, project constructs, map fields and plan edits              | [Scientex](../../packages/scientex/src/index.ts) and its [compiler](../../packages/scientex/src/compiler/)                                                                                                                                                                           |
| Describe the paper, objects, navigation and edit operations             | [Display contract](../../packages/scientex/src/display.ts)                                                                                                                                                                                                                           |
| Lay out and paint visible blocks, handle input, selection and clipboard | [Ink](../../packages/ink/src/VisualInk.ts) and [its layout and input modules](../../packages/ink/src/ink/)                                                                                                                                                                           |
| Bind source ranges to real project files                                | [Integration package](../../packages/scientex-integration/src/index.ts), [host mapping](../../apps/web/src/scient/latex/scientTeX/inkDocument.ts) and [project ranges](../../apps/web/src/scient/latex/latexProjectRanges.ts)                                                        |
| Open a file or project, bind tools and render the shared workspace      | [Visual adapter](../../apps/web/src/scient/latex/scientTeX/InkEditor.tsx), [project editor](../../apps/web/src/scient/latex/scientTeX/LatexProjectVisualEditor.tsx) and [paper frame](../../apps/web/src/scient/latex/VisualPaper.tsx)                                               |
| Publish edits, handle outside changes and recover drafts                | [Project transaction](../../apps/web/src/scient/latex/latexProjectTransaction.ts), [source surface](../../apps/web/src/scient/latex/source/ScientLatexSurface.tsx), [recovery](../../apps/web/src/scient/latex/scientTeX/visualRecovery.ts) and [file saving](scient-file-saving.md) |
| Produce the final PDF and map compiled positions                        | [Build and navigation](scient-latex.md)                                                                                                                                                                                                                                              |

Scientex owns LaTeX meaning. Ink consumes display types and sends editing
intent through the paper interface. A new formula or table feature starts with
source ownership, a display representation and a reversible edit. Keep TeX
parsing out of pointer handlers and workspace I/O out of both packages.
The [boundary checks](../../apps/web/src/scient/latex/scientTeXBoundary.scient.test.ts)
cover these dependencies. The shared chat and Markdown editors have their own
dependencies. The symbol palette also uses static math markup.

## Source and editing

1. Open the current source and setup together. For a project, assemble included
   files with an ownership map. Keep the source revision with the projection.
   Drop obsolete worker results if the file or setup has changed.
2. Map the user's action to a block, field and caret or range. A whole object,
   its editable arguments and surrounding prose have distinct boundaries.
   Printed labels, page furniture and empty guides do not add source text.
3. Validate the proposed patch against the current snapshot and physical
   owners. Keep unrelated comments, whitespace, delimiters, file separators,
   line endings and include commands. A cross-file edit needs an unambiguous
   mapping for every part. Reject stale ranges, holes and repeated owners
   when the edit cannot be proved safe.
4. Restore the selection in the updated projection. Undo and redo act on the
   logical change, including all affected files. Opening, paging, zooming or
   following a link must never manufacture an edit or an undo entry.

An imported object can be readable, editable in part, replaceable as a whole
or available only in Source. Check insertion separately. For unsupported
syntax, keep the original text accessible through the protected source action
or Source view. Editing an adjacent supported field must leave that text intact.

## Expected editing behavior

| Action                          | Expected result                                                                                                                                                                                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type or compose text            | Keep focus and selection through redraws. Preserve bidirectional text and the surrounding paragraph style. A template guide disappears when its empty field is filled and stays out of printed content.                                                                                             |
| Press Enter in a list           | Split at the caret and retain the list and its numbering options. At a final empty item, leave the list or return to the outer level where supported. Preserve adjacent prose and frame boundaries.                                                                                                 |
| Enter math                      | Show completion at the caret. Accepting `\alpha` inserts the symbol. A command such as `\mathbb` opens an argument. Enter, leave and revisit that argument without typing its braces into prose.                                                                                                    |
| Navigate a formula              | Distinguish the positions before and after a fraction from its numerator and denominator, including in matrix cells. Arrows follow the structure and Tab visits editable arguments. An empty guide keeps its letter-sized bounds on focus. A filled guide follows its content.                      |
| Edit a table                    | Keep the authored rules, spans, alignment and caption. Screen guides mark missing edges without changing row height. Editing or clearing a formula in a cell must preserve neighboring cells and table separators.                                                                                  |
| Grow or shrink a selection      | Repeated Ctrl/Cmd+A expands from the current argument through enclosing structures to the document. Alt+Shift+Down restores the previous scope. Dragging beyond an inner cell includes the enclosing structure when crossing its boundary.                                                          |
| Copy, cut and paste             | Keep supported math, tables, lists and mixed paragraphs editable. Respect the destination context. Preserve a complete object when moving it. A failed structural paste must never silently concatenate a fraction or flatten a grid. Refuse a destructive cut if protected material would be lost. |
| Follow a reference              | Use its specific label or bibliography entry. Show the destination highlight and allow return without editing. Discard incompatible compiled reference data.                                                                                                                                        |
| Edit a slide or a complex block | Keep the containing frame, overlay markers, declared environment and surrounding source. Use the object's own tools for supported changes. A preview alone says nothing about safe structural editing.                                                                                              |

The [clipboard adapter](../../packages/ink/src/ink/clipboard.ts) distinguishes
plain text, structured content and private copies. Where source must stay local,
the clipboard carries an opaque reference. Check the token and visible text
before using it and recheck the destination after an asynchronous response.
Never reconstruct private content from a text match alone.

## Paged paper and reading

Use the document's paper dimensions, margins, type size, direction and line
spacing. Fit width follows the available reader width in both split and full
views. A zoom change scales the paper and its hit targets together. Keep long
equations horizontally reachable without a visible scrollbar inside the page.

Ink lays out a continuous document and mounts the rows and sheets near the
viewport. Preserve the reading position as measurements arrive. Keep the owner
of a visible footnote available even if its paragraph is above the viewport.
Each formula is one MathML tree, which is painted, hit, selected and read aloud.
Text metrics only estimate the height of a row that has not been laid out.
A selection, caret, search match or reference highlight belongs to its original
range. A redraw must not transfer it to another row.

Compare the same source revision at the same page width. Inspect title and
heading spacing, line wrapping, mathematical glyphs, fractions and delimiters,
equation tags, table rules, float and caption placement, notes, links and page
breaks. Include narrow panes, Hebrew with inline math, multi-file chapters and
Beamer frames. Missing content, obscured controls, overlap, clipped equations
and incorrect source targets are defects. Browser shaping, TeX packages and
float placement can still produce different line and page breaks. The compiled
PDF is authoritative for publication.

## Saving, preparation and recovery

The current input, accepted source, saved file and compiled PDF can represent
four different moments. Settle pending field edits before changing view,
preparing a build or leaving a file. A refused change must keep the draft
available and allow a return to the paper. Never report a disk save on the
strength of a painted row. Compare external changes before overwriting them.

Visual submits one transaction for the open file and all included files. Check
each document and version, map the patches to their physical owners, and check
the resulting project before publishing the batch. A listener can make another
edit during publication. In that case show the newer reading and invalidate
the old undo offsets. A deletion's inverse inserts into an empty range, so
checking the text at that range cannot establish that its position is current.

[Single-file history](../../apps/web/src/scient/latex/scientTeX/inkSavedHistory.ts)
and [project history](../../apps/web/src/scient/latex/scientTeX/inkProjectHistory.ts)
are bounded caches. Restore only against matching file contents and revisions.
They grant no write authority. An unsaved recovery draft has a separate lifecycle.
See [file saving](scient-file-saving.md) for conflict and durability rules.

## Local creation and personal templates

There is no `scient:documents` hub route. The side-panel Document card, Files
New menu and folder New document here menu call `useCreateNewDocument`. It uses
`placeNewDocument` and `useNewDocumentFiles` with the requested folder base; the
file panel then mounts `useNewDocument` and the LaTeX surface. Built-in source lives in
`documents/templates/`. Starter/language/compiler preferences are device-local.
An untitled source opens in Visual; after title editing finishes its first saved
title can supply the filename. Titleless starters use a name field. Numbered
candidates and create-only publication protect existing paths; the server retains
filesystem authority.

Before body editing, the start strip can change starter/language while preserving
the title. Folder starters create `main.tex` and recorded companions; Thesis has
chapters and an initially empty bibliography. Companion changes and title-driven
moves use expected revisions/shared owners. They are coordinated operations,
not an atomic directory transaction. Partial/uncertain results retain a review or
repair outcome and compensation is limited to confirmed owned files.

Save as template is hosted in Visual's Document menu and in the header's More
menu in every view. An associated personal template also offers Update. The name dialog detects
trimmed names case-insensitively and offers Save/Replace. Capture flushes the
selected physical lease and recognized includes, clears the selected title and
stores source, included text and an optional sanitized page picture in device-local
IndexedDB `scient-document-templates`. BroadcastChannel reloads other windows'
lists; this is not server storage, cross-device synchronization or a portable
project backup.

Current capture limits are consequential:

- It captures the selected physical file, not necessarily Visual's assembled
  root. Saving from a chapter can therefore capture that chapter.
- Its separate include collector sees only one braced input/include/subfile per
  line, omits supported import/unbraced forms and can misread an escaped percent.
  Every queued path is resolved from the original folder, losing subfile context.
- It bounds capture to 40 included files and a nominal 2 MiB measured as UTF-16
  string lengths, not encoded bytes. Recognized unreadable/truncated dependencies
  refuse capture; an undiscovered dependency cannot trigger that refusal.
- It does not collect image bytes or bibliography content. Instantiation can
  create empty named `.bib` companions.
- The preview chooses the first visible paper globally rather than a supplied
  document identity; it can be absent or belong to another visible pane.
- Asynchronous reads have no one document-wide revision receipt. Completed
  replacements are unconditional puts, so overlapping updates can finish out of
  order. Template rename alone uses its own IndexedDB read/write transaction.

Template-capture correctness therefore needs its own fixtures; new-document
rename/creation tests do not establish complete project capture. These are
current implementation limits, not a decision that portable resource capture
has been rejected.

## Drawing preview authority and resources

Complete TikZ/pgfplots blocks can be recognized without interpreting their drawing
commands. Opening, mounting, editing source or editing captions does not authorize
execution. Run this drawing preview admits only the mounted request's current
document/source/preamble/environment/algorithm context. A context/source change
requires a new action; an admitted width change can rerender that same text.
The authenticated endpoint and `LatexTikzPreview` require the explicit host-execution
declaration before reads, toolchain probing or launch. The declaration is not
server proof of a human click or trusted workspace.

TeX/Lua has the selected environment's filesystem authority. `-no-shell-escape`
is not a sandbox. The private preview does not publish generated documents or
establish document PDF currentness. Its `preview` package crop can be painted by
PDF.js. If `pdfinfo`/`pdftoppm` resolve and bounded geometry/process checks succeed,
the service can return PNG pixels for native paint; missing tools, uncertain
geometry, process or decode failure retain the PDF.js path. Temporary PDF
resources/workers/blob URLs are released after paint.

The service may retain at most eight safely retired private build directories,
limited to 16 MB each, for aux reuse. Every request invokes the compiler driver.
Content/path/search evidence covers recorded dependencies, package/font files,
compiler identity, explicit search roots and relevant shadow candidates. Unknown
or excessive evidence forces reprocessing; it is not a source-string output cache.
Nonrecursive search avoids unrelated descendants; explicit recursive search is
bounded. Tectonic has no `.fls` proof and compiles each request with only cached
bundle files.

One directory permit covers preflight, execution, process/output retirement,
postflight and cleanup. A successor cannot enter before predecessor finalizers
settle. Ordinary failed/interrupted/oversized runs discard owned directories;
uncertain process retirement quarantines them and refuses same-key successors.
Startup reclaims only marked contained directories of demonstrably dead same-host
owners with settled retirement evidence. Unknown/live/foreign/symlink-escaping
ownership remains untouched. These rules protect concurrent instances; they do
not constrain the submitted TeX/Lua's own filesystem authority.

Preview does not invoke the managed installer. Missing-package errors direct an
explicit document build. Toolchain/concurrency/cancellation/output/timeout bounds
are owned by the preview service; execution timeout begins after permit admission.
Cross-picture references, document-body definitions and externalization are not
provided by this private preview. Source stays editable after a diagnostic.
Production responsiveness and native-platform behavior need separate qualification.

## Verification

Use disposable copies. For each supported operation inspect the visible change,
the exact source difference, undo, redo and the reopened file. For a refused
operation verify both the retained input and the unchanged source. Compare
compiled output separately from these editing checks.

| Risk                                                | Regression coverage in the web LaTeX directory                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Nested selection, copy and paste, worker lifetime   | `inkSelection`, `inkGestures`, `inkClipboardSession` and `inkRich`                                                  |
| Physical ownership, comments and history            | `inkProjectSelection`, `inkMultiOwner`, `inkProjectHistory`, `inkStructuralHistory` and `inkLoopHistory`            |
| Math entry, table geometry, labels and links        | `inkAuthoring`, `inkMathFidelity`, `inkReferenceTargets` and `scientTeX/inkTableProjection`                         |
| Pages, notes, right-to-left content and slides      | `inkPaginationFidelity`, `inkBibliographyPagination`, `scientTeX/inkPaperFidelity` and `scientTeX/inkSlideFidelity` |
| Rendering, recovery and chat alongside a long paper | `inkSurface`, `scientTeX/inkPersistence` and `scientTeX/inkScrollReuse`                                             |

The [web LaTeX directory](../../apps/web/src/scient/latex/) also contains the
Source and project integration checks. From `apps/web`, run the focused suites
with `vp test --run --config latexSelection.vitest.config.ts` and
`vp test --run --config latexPaging.vitest.config.ts`. Use the normal web
test configuration for the rest. The [package smoke check](../../apps/web/scripts/test-scientex-packages.mjs)
exercises the built packages outside the application.

## Remaining fixes

- Check slow frames during ordinary typing, command completion and concurrent
  chat. Separate the time spent editing from the wait for the next frame.
- Verify current PDF comparisons on representative manuscripts and slide decks.
  Matching two versions of the editor only detects rendering changes between them.
- Recheck unsupported constructs individually before claiming parity. Preserve
  the original source when there is no safe visual edit. Keep feature placement
  decisions in the [design record](../design/editing-commands-placement.md).
