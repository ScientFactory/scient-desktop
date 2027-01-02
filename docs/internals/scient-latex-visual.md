# LaTeX Visual editing

Status: Draft
Owner: Yaacov
Created: 2026-10-19
Last updated: 2026-12-17
Purpose: Describe current LaTeX Visual capabilities, source and editing authorities, presentation, integration boundaries, and qualification limits.
Doc type: Current implementation

## Document rules

This is the capability and architecture owner for LaTeX Visual. It explains what
the mounted editor supports, how it changes physical source, and where its
browser presentation differs from compiled TeX. [LaTeX Help](../user/latex.md)
owns user instructions. The [document system map](scient-documents.md) routes
shared behavior; [LaTeX build and navigation](scient-latex.md),
[file saving](scient-file-saving.md), [document PDF export](scient-document-pdf-export.md)
and [keyboard ownership](scient-keyboard.md) own those contracts. Local document
creation and personal template behavior are included here because they construct
and reopen this source model.

The initial source baseline for this reconciliation was
`8006e7bbdab5d2a724a628a2f3c4d3c6d81821ea`, inspected on 2026-11-10.
Implementation statements below are source-backed unless a narrower verification
method is stated. Tests found in source, earlier passing tests and a current
manual acceptance run are different evidence. This documentation update did not
launch a candidate, use a live profile or rerun the October source-model probes.
Earlier probe and browser results below retain their original dates; changes to
source or tests require new evidence before treating a receipt as current.

Keep this owner current when a construct's parsing, editing, insertion or source
mapping changes, when a mounted control changes, or when a boundary gains new
qualification. Preserve the distinction between accepted source, unpublished
input, disk acknowledgement and compiled output. Future work belongs in the
[Visual authoring proposal](scient-latex-visual-authoring-proposal.md);
[performance evidence](scient-latex-visual-performance.md) retains dated workload
results. Neither is proof that a proposed feature or an earlier latency result
applies to this baseline.

## What Visual represents

The `.tex` files are authoritative. Visual projects supported source into a
disposable ProseMirror/Tiptap document, uses native fields and MathLive for nested
input, and presents browser-paged paper. A writing transaction does not run TeX or
call a web service. The compiler's PDF is the authority for final typography,
references and pagination.

Recognizing a construct, displaying it, editing its content, changing its
structure, inserting a new instance and undoing the edit are separate
capabilities. A rich preview can be read-only. An existing imported construct
can be editable without having an Insert command. Exact-source fallback keeps
unsupported source available; it is not a promise of rendered layout fidelity.
A successful compile also does not establish a Visual round trip.

Inline parsing stops after 64 nested levels. A block that exceeds this
budget stays available as source. When only the text differs on a single
block's read-back, the fallback compares the text after normalizing TeX
spacing, dashes and Unicode composition. A matching structure alone cannot
justify dropping pasted words.

Project assembly reuses masked text and lexical facts by exact file contents.
The cache holds at most 2,048 entries and eight million source characters.
Include order, setup and file ownership are resolved for each assembly.

The reader and writer reuse up to eight readings of document boundaries
and command definitions. Reuse requires identical source and preamble text
and the same enclosing command map. Label checks share one scan per source
version and retain the two most recent scans. When a paragraph becomes
empty, the writer looks up its previous content by the first occurrence of
its source ID among its siblings. Without an ID it uses position only if
the sibling count stayed the same.

Physical Undo and Redo reuse up to two full projections within a continuous
history for one owner. An exact source and setup match is required. The owner
still checks the inverse edit before the editor uses a cached projection.
Source uses its native Undo and Redo until a Visual history owner registers for
that session. If Source already holds undo or redo steps when Visual finishes
loading, Source keeps them until the first accepted Visual edit. This includes
Split and steps retained while Source is unmounted during a visit to Visual.
The root and each chapter have separate native histories. Opening a chapter
preserves the root's Undo steps. The first accepted Visual edit starts shared
history and retires the native stacks. Chapters, repeated includes and roots
with extra declaration files can stay on native history. Once shared history
has been claimed, losing the handler temporarily blocks replay to prevent
stale native undo.
If a resolved project gains a repeated include or a local declaration file,
Source starts a fresh native history. Its new key survives mode switches.

Source outside accepted patch ranges remains unchanged. Within a changed range,
the adapter can normalize spelling and whitespace; comments are retained but can
move. Nested fields (captions, cells, description items, footnotes, citation
notes, title lines, list options, reference keys) are narrower: their writers
patch the last accepted field source with the unit mapper, so unchanged text
keeps its spelling. A field with source but no exact patch refuses the edit
(`fieldPatch` returns null) instead of being rewritten whole; only a blank field
is written from its value. A comment inside a field's text locks that field;
comments at its edges stay outside its range. Native range admission checks ownership and expected text, while the format
adapter decides whether the replacement represents supported LaTeX. These checks
are valuable but not complete semantic proof. The
[known limits](#qualification-and-known-limits) include current counterexamples.

## Component ownership

Paths in this table are the starting points for a change; they do not imply that
all editing behavior lives in one file.

| Boundary                     | Current owner                                                                                                                                                                                                                                                    | Responsibility                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| File surface                 | [`ScientLatexSurface.tsx`](../../apps/web/src/scient/latex/ScientLatexSurface.tsx)                                                                                                                                                                               | View selection, hosted reader controls, document preparation, build diagnostics, export and Source integration.        |
| Project assembly             | [`LatexProjectVisualEditor.tsx`](../../apps/web/src/scient/latex/LatexProjectVisualEditor.tsx), [`latexProjectVisual.ts`](../../apps/web/src/scient/latex/latexProjectVisual.ts)                                                                                 | Assemble root and includes; retain virtual-to-physical spans and route edits to an owner.                              |
| Format adapter               | [`latexVisualDocument.ts`](../../apps/web/src/scient/latex/latexVisualDocument.ts), [`latexSourceSyntax.ts`](../../apps/web/src/scient/latex/latexSourceSyntax.ts)                                                                                               | Projection, source ranges, supported serialization, lexical helpers and replacement validation.                        |
| Edit authority and history   | [`latexSourceEditPlan.ts`](../../apps/web/src/scient/latex/latexSourceEditPlan.ts), [`LatexSourceStep.ts`](../../apps/web/src/scient/latex/LatexSourceStep.ts)                                                                                                   | Explicit original-coordinate patches, snapshots and physical inverse scripts in native editor history.                 |
| Canvas                       | [`LatexVisualEditor.tsx`](../../apps/web/src/scient/latex/LatexVisualEditor.tsx) and its object views                                                                                                                                                            | Transactions, local input, mounted commands, object activation and source publication.                                 |
| Object authoring             | [`latexObjectAuthoring.ts`](../../apps/web/src/scient/latex/latexObjectAuthoring.ts), `latexTableAuthoring.ts`, `latexObjectProperties.ts`                                                                                                                       | Bounded source transformations followed by projection and the ordinary transaction guard.                              |
| Root declarations            | [`latexDocumentMacros.ts`](../../apps/web/src/scient/latex/latexDocumentMacros.ts), [`latexEnvironmentDeclarations.ts`](../../apps/web/src/scient/latex/latexEnvironmentDeclarations.ts), [`latexPackages.ts`](../../apps/web/src/scient/latex/latexPackages.ts) | Literal supported macros, environments, packages and command requirements.                                             |
| Language and layout          | [`latexLanguage.ts`](../../apps/web/src/scient/latex/latexLanguage.ts), [`latexVisualLayout.ts`](../../apps/web/src/scient/latex/latexVisualLayout.ts)                                                                                                           | Supported language/direction/font declarations and CSS layout profile.                                                 |
| Counters and links           | [`latexEquationReferences.ts`](../../apps/web/src/scient/latex/latexEquationReferences.ts), `mathEquationNumbers.ts`                                                                                                                                             | Live target/counter presentation and equation-row tags.                                                                |
| Math boundary                | [`LatexMathField.tsx`](../../apps/web/src/scient/latex/LatexMathField.tsx), `mathLiveSelection.ts`, `mathSelectionSession.ts`                                                                                                                                    | Structured native math input, adapters, local drafts, selection and publication.                                       |
| Reading math                 | [`mathReadingNodeView.ts`](../../apps/web/src/scient/latex/mathReadingNodeView.ts), [`mathReadingPreview.ts`](../../apps/web/src/scient/latex/mathReadingPreview.ts), `mathFieldPool.ts`                                                                         | Passive markup, explicit field activation, worker/caching and guarded field suspension.                                |
| Selection                    | [`latexSelectionSession.ts`](../../apps/web/src/scient/latex/latexSelectionSession.ts), `latexObjectSelection.ts`, `latexVisualSelection.ts`                                                                                                                     | Participant ownership, retained menu state, nested/document handoff and source-backed captures.                        |
| Paper                        | [`latexPagedPresentation.ts`](../../apps/web/src/scient/latex/latexPagedPresentation.ts), [`latexPagedFlow.ts`](../../apps/web/src/scient/latex/latexPagedFlow.ts), `latexNaturalMeasurement.ts`, `latexPagedGeometry.ts`                                        | Measurement, page and column planning, decorations and geometry.                                                       |
| Reading continuity           | [`latexReadingAnchor.ts`](../../apps/web/src/scient/latex/latexReadingAnchor.ts), [`latexReadingPosition.ts`](../../apps/web/src/scient/latex/latexReadingPosition.ts)                                                                                           | Resize correction and session-local reopening position.                                                                |
| Writing chrome               | [`writing/`](../../apps/web/src/scient/writing/)                                                                                                                                                                                                                 | Shared bars, names, icons, Insert primitives, find bar, reader controls and footer; editors retain their own commands. |
| Preparation and saving       | [`prepareLatexDocument.ts`](../../apps/web/src/scient/latex/prepareLatexDocument.ts), `latexDocumentInputs.ts`, shared document sessions                                                                                                                         | Settle input, discover relevant sources, flush owners and recheck preparation before build/export.                     |
| Recovery                     | [`visualRecovery.ts`](../../apps/web/src/scient/latex/visualRecovery.ts), `useLatexSourceRecovery.ts`, `visualTypingJournal.ts`                                                                                                                                  | Comparison-first accepted-source recovery and separate unpublished-input journals.                                     |
| Local creation and templates | [`documents/`](../../apps/web/src/scient/documents/)                                                                                                                                                                                                             | Starter selection, companion files, title-based naming and device-local personal templates.                            |

The shared file sessions are still implemented under
`markdownEditor/persistence/`; that inherited path does not make Markdown the
owner of LaTeX semantics. LaTeX has not consolidated all of its recovery stores
into the session registry.

## Source and editing

### Physical source and project context

`LatexProjectVisualEditor` displays the resolved root and supported included
sources even when Source shows an included physical file.

The assembler expands these commands:

- `input`, braced or bare. A bare name is read as TeX scans it: a quoted name is
  read whole, and a name that runs into a control sequence, `%`, `~` or an unclosed
  quote stays in place.
- `include`, `subfile` and `subfileinclude`.
- `import`, `subimport`, the starred forms of that family, and the
  `inputfrom`/`includefrom` family.

It records source spans, omits supported subfile document wrappers and represents
include page separators with synthetic spans.

Paths resolve as TeX resolves them inside the project folder:

- `name.tex` comes before the bare name for `input`; `include` reads only `.tex`.
- The import family keeps `import.sty`'s path list. `\import` starts a new list,
  and the `sub` forms (`subfile` is `subimport`) extend the innermost directory.
  TeX reads the file by its whole path and, inside an import, searches the list
  innermost first and then the run directory.
- A subfile's main document adds its own directory.
- Paths are compared as written. `TEXINPUTS` and the distribution are not searched.

`includeonly` is ignored: it chooses what a run prints, never which file
`include` names, so every `include` is followed.

An include is followed only when its file is proved by plain reading: a literal
path, a lookup the assembler knows exactly, no group, condition or loop around it,
and exactly one existing candidate. The literal file decides; a search path is not
applied and no file of another name stands in for it. Every candidate must be known
(read, `absent` or `unreadable`) before that is decided; unknown ones are asked for
and the include waits. Nothing about TeX's macros is modelled: a path with a macro
in it stays in place.

A bare `\input name` goes to TeX's primitive, which searches only where TeX runs.
Inside an import or a subfile's second directory LaTeX's `\input` would search
more, so there the bare form stays in place.

`assembleLatexProject` in `latexProjectContext.ts` decides once per project
whether includes are followed at all, from one ordered reading of what TeX reads
(`visualProjectContext`): the root's preamble, each local class and package where
it is loaded, each file those input whatever its suffix, then the body and the
files it follows. A file TeX reads for certain counts for everything. A file it may
read (a load in a condition, a group or a definition's body, or an include kept in
place) counts only for what removes proof: its definitions make names the
document's own and its changes invalidate earlier declarations. The project is
plain when nothing in that reading changes an include command (including
command patches, command hooks and copies of definers), hooks every file TeX reads, or closes a condition Visual did not see
open, and when every load in it is known. A file hook or a file substitution that
names a file (`\AddToHook{include/a/before}`, `\AddToHook{file/a.tex/after}`,
`\declare@file@substitution`) keeps
an include of that file in place (option `held`). A project that is not plain is
assembled again with `locked`, which keeps every include in place, and the
requests of the plain reading are kept, so the answer stays the same once they
arrive. Packages installed with TeX are outside the reading.

A substitution makes the replacement a dependency. Neither file gains save
ownership through that load. A missing, conflicting or unreadable replacement
leaves later loads uncertain. A package or class loads once, including through
`\RequirePackageWithOptions` and `\LoadClassWithOptions`. An input runs each
time it occurs. Reading a file already on the input stack stops that branch and
leaves the result uncertain.

The reading's boundary: it runs text in TeX's order and never expands a macro
call, so what a call reads at run time is outside what it proves. A load it runs
(at a file's own level, in a condition or a group) must be named; one whose name
it cannot resolve, after `\jobname` and literal definitions, leaves everything
after it unproved, and so does one it cannot read or a 64-name limit. A load in a
definition's body is not run: a literal name there makes that file one TeX may
read, and a name from a parameter, a counter or a macro adds nothing, so a
project-local file loaded only through a macro call with a computed name is the
one thing it knowingly does not see. `\jobname` is the opened root's name; a
build run with `-jobname` reads other files.

The context reader uses the same file argument rules inside definitions and at
the top level. It joins a name across a comment before folding whitespace. For
a direct preamble `\input` of a `.sty` or `.cls` file it accepts one directory
macro with a single earlier, unconditional literal definition and no arguments.
A redefinition or competing local file leaves the directory unresolved. Once a
load is unknown, later packages cannot gain save ownership. Visual invalidates
declarations after the begin-document hooks because an unknown file can register
a hook that changes even a later statement title.

An unreadable or truncated local package leaves the reading uncertain:
includes stay in place, setup-dependent titles and numbers are withheld, and
preparation refuses, naming the read error. A package still pending holds the
includes in place until it is read. Text a package inputs is read for what it
does, never followed, owned or saved; an include whose file a package also reads
opens as the document's own.

Conditions are read by `latexOpensConditional` in
`packages/scient-document/src/latex.ts` and `latexLoopEnd` in `latexSourceSyntax.ts`,
shared by the assembler, the package filter, the exam settings scan and environment
declarations; the server index uses the first too. A name or brace after a comment
is read past it. Every `\if…` name but
`\iff` opens a condition, except a documented argument test of ifthen, etoolbox or
xifthen (`\ifthenelse`, `\ifdef`, `\ifbool`, …; the list is `ARGUMENT_TESTS`)
followed by a brace group: it reads its branches as arguments and no `\fi` closes
it. One the project's own text (every file it has) declares with `\newif`, defines
or lets is a condition again; a local package doing so leaves a `\newif` or
`\let` of the name in the setup, so readers of the setup see it. A conditional
closed within a paragraph is one locked source piece in it, so the text around it
edits; one before a list's first item keeps its bytes, is drawn as its source
above the items, and withholds the list's numbers. The exam
settings scan and the list reader take the document's own text (setup preamble
and body) from one source built once per projection. The exam scan follows a
`\newif` flag's value in source order: false from its declaration, then each plain
`\footrue` or `\foofalse` where TeX certainly runs it; a test of a known flag runs
one branch and skips the other. A flag set in a definition, a condition, a group or
globally is unknown from there on. A literal `\iffalse` branch is
skipped and a literal `\iftrue` branch read; any other condition leaves its
includes in place. The file of an include kept in place (a group, a box, an
argument, a condition, several candidates) is assembled on its
own for the check (`settle`), never shown: if it sets `changesIncludes` the project
is not plain; if it cannot be read, is `unsettled` (reads text Visual does not
follow, or ends the document) or has errors, every later include stays in place.
A file that does not exist adds nothing. A closed
`\loop … \repeat` is skipped as one unit; an include in its body marks the
document `incomplete`. `\endinput` ends the file after the rest of its line. An
`\end{document}` outside every condition, in the root or a followed input, ends the
document for every parent; one inside a condition leaves later includes in place.

An include that cannot be followed stays in place as its parent's protected
source. That covers:

- An include inside a group, loop or condition other than `\iftrue`/`\iffalse`.
- A path with a macro in it, or one that cannot be parsed.
- More than one existing candidate.
- A bare `\input` inside an import.
- Every include of a project that is not plain.
- A file known not to exist (option `absent`, from a read the server reports as not
  found).
- A file that exists but could not be read (option `unreadable`); no later
  candidate is tried.
- A file with inline code that cannot be read exactly.
- A cycle.
- Every include of a file opened with no root (option `fragment`).
- A file beyond the assembly limits of 32 stack entries, 4,096 include occurrences,
  1,024 distinct requested paths in batches of up to 64, or 4,000,000 UTF-16
  code units of source, reserving space for the parent's remaining text. Text read for
  includes counts toward the same size whether it is shown or not; once it is
  reached, or once a file did not fit, no more files are asked for.

While other inputs or declarations are loading, an unexpanded include can
still become visible. The project keeps an admitted chapter's session during
that interval. Once discovery settles, it releases sessions for hidden files
unless a save, an error or an explicit insertion still needs them.

All of these except missing files and cycles set `incomplete`, so preparation
treats independently pending workspace input as relevant. A missing path is
reported in `absent` instead, together with every path TeX tries before the file it
reads. The editor watches those paths, and preparation refuses while one of them
has unsaved work elsewhere. A cycle's file is already part
of the document. Include commands inside macro definitions are not expanded, and
inputs the assembler does not follow (`InputIfFileExists`, `@input` and similar) are
not read. Either marks the document `incomplete`. A truncated root, or a root with
inline code that cannot be read exactly, is an assembly error.

A chapter opened with no resolved root is assembled as a fragment: its own text,
its includes in place. A file the workspace refused to read keeps its include in
place while the rest opens; preparation still refuses to save or build until it
can be read. A chapter with no unsaved text whose file is deleted gives up its
session and counts as not there, so its include falls back to the next candidate or
stays in place; a chapter with unsaved text keeps its draft and save state.

`latexProjectContext.ts` builds read-only declaration context for the projection:
the main document's preamble for a `subfiles` chapter, project `.sty`/`.cls`
files loaded by `usepackage`, `RequirePackage`, `documentclass` or `LoadClass`,
and the files they `\input` (found beside the root or main, with `@` read as a
letter). At most 64 names are asked for, the class included. Lookups that find nothing are reported in `absent`
and stay watched, so a package created later is read.

Only their readable top-level, unconditional declarations are kept
(`readablePackageDeclarations`):

- Theorem declarations and styles.
- `newcommand`, `providecommand` and `DeclareMathOperator`.
- `numberwithin` and package loads.
- `def` or `renewcommand` of a name with a literal text body.

Redefinitions, conditional declarations, category codes and other package code are
dropped, so a standard environment a package redefines keeps its adapter. A later
change to a name declared earlier, by the document's preamble or a package loaded
before, in load order, is kept differently. Made at the top level,
it is kept as written. Otherwise it is replaced by a statement that leaves the name
unknown: `\let\name\relax`, an empty `\renewenvironment`, or `\setcounter{name}{0}`.
Either way a moved counter (`\setcounter`, `\addtocounter`, `\stepcounter`,
`\refstepcounter`) suppresses numbering, and an invalidated macro or
statement is not shown with its old meaning. A theorem title given as a macro is
resolved after the preamble. Packages are read in one walk, each at the place it is
loaded: its kept text is inserted after the loading command in a virtual preamble,
so a nested package's declarations come before the rest of the package that loads
it. A package loaded only under a condition, or a file TeX may read, declares
nothing; a change it makes to an earlier declaration still withholds it. Text
registered for `\begin{document}` (`\AtBeginDocument`, `\AddToHook{begindocument}`
and its `/before` and `/end` forms, `\AtEndPreamble`, `\AfterEndPreamble`) is
read there, after the whole preamble, in registration order, wherever it was
registered. For a local class with literal options, a named option registers its hooks
when the class processes that option. Conditional registrations remain uncertain. The result becomes
`setupSource`. These files are mounted as declaration-only sessions; they are
never written and never part of the routed edit graph. A title edit validates with
the same `setupSource`.

`latexProjectOwners` gives the files preparation and the reference confirmation
may save besides the open file: the root, the files whose text is shown and the
packages a literal top-level `\usepackage` or `\RequirePackage` outside every
condition loads. Preparation finishes pending fields first and assembles again if
that changed a source. The reference confirmation stops while another file the
document reads has unsaved work outside that set.

The client assembler is bounded rather than a TeX evaluator. In particular, its
`filecontents` opacity has known gaps.
The server dependency index uses a separate reader, so its more conservative
interpretation does not repair client preparation or projection. It shares two
decisions with the client: which `\if…` opens a condition (`latexOpensConditional`)
and how an include's file name is read (`latexFileName`: a run of spaces is one,
the ends trimmed). It keeps roots and parents only; whether includes are followed
is decided by the client's reading.

An edit request carries a `LatexEditorSourceSnapshot` and explicit patches in
original source coordinates. `source` is the projected document's exact input;
`rootSource` is the physical root text; `setupSource` supplies assembled
declarations and is never itself a write destination. Parser IDs and offsets are
disposable facts. Persistence admission checks stable document identity and the
working `editVersion`, not just matching bytes. Returning to old bytes after an
intervening edit does not revive a stale snapshot.

The project mapper proves each patch's physical owner and expansion occurrence.
A zero-width boundary insertion supplies its `before`/`after` affinity. Synthetic
separators are not writable. The open file's patches go to its surface in the
`physical` form (`selectedVisualFileEdit`): the surface checks its binding, and
`applyVisualFileEdit` checks owner, version and bytes, but does not map them by
position again, which would lose the side of an insertion at offset 0 or the
file's end. Identical patches to repeated aliases can be
deduplicated; contradictory edits to repeated includes are refused. The mapper
must not guess a destination from a preferred path or a whole-source diff. Before
routing, a patch is minimized and slid through runs of equal characters on both
sides. If an equivalent placement reaches text of another file or appearance, the
edit is refused.

A Visual operation requiring two physical files is refused before publication.
This includes a chapter edit that also needs a declaration in another root file:
add that declaration in Source first. Independent saves of project files are
coordinated, not an atomic filesystem transaction. General multi-file source
transactions remain outside the implemented editor contract.

### Guarded transactions and history

Ordinary supported text input can paint locally before conversion. The input
check inspects the changed slot and its source block without serializing the
entire document. Structural changes and new formatting pass through the adapter
before the transaction is accepted. A refused structural transaction leaves the
previous document, selection and undo history in place.

The adapter reuses immutable-node signatures and reparses a bounded replacement
when possible. Structural/context changes can require full validation. A local
object operation obtains its retained source, transforms only owned ranges,
reprojects with setup and submits one ordinary transaction. It refuses an
unsupported result instead of flattening it to displayed text. A current limit
is that standalone object serialization can lose preamble context for some nested
custom environments; rendering an object does not prove every property action
will accept it.

Explicit `LatexSourceStep` operations attach physical inverse scripts to the
existing ProseMirror history. Setup-only edits must publish even when body
content is equal; position-neutral metadata repairs do not create a second undo
stack. Revision-only save receipts and same-owner, same-directory renames can
preserve history. External adoption, changed owners or a changed directory/context
invalidate obsolete history.

Do not promise byte-exact inverse replay for all typing. Earlier entries in a
coalesced typing batch can lose explicit source annotations and be reconstructed
through the adapter. Exact physical inverses for explicit source steps and native
math-field undo are separate paths. Changed-range comment placement and semantic
round-trip gaps also remain relevant to history qualification.

Projection reconciliation skips equal content and replaces only changed ranges,
retaining unaffected node views and mapping selections. After an accepted edit
the projection keeps the live node for identity and records the node parsed from
the accepted source as the block's `sourceNode`. Before a preview's next edit is
written, its source-owned attributes (`raw`, `sourceMeta`, ranges) are rebased on
that node, so the second edit is compared with the last accepted source rather
than the source before the first edit. Metadata attributes are
compared by value. Source acknowledgements preserve current field text and caret;
an external projection can map a surviving selection through changed content,
with a nearby caret fallback if its content disappeared. Reused parser IDs alone
are not sufficient selection evidence. A list item's own blocks number their
`sourceId`s from zero like the document's, so `rebindVisualTypingContent` binds a
moved top-level node to an origin only of the same node type; a paragraph Enter
lifts out of an empty last item is new, not the title or block sharing its id.

### Local input, conversion and save boundaries

Visual contains several input owners: document prose, nested rich cells,
MathLive, native text fields and exact-source fields. Each has local input that
can be newer than the accepted source. The small draft indicator refers to that
unpublished input, not to successful disk saving.

Ordinary prose conversion is coalesced after paint with a 120 ms quiet period and
a 1000 ms maximum batching wait. When ProseMirror starts another undo step
during a burst, Visual queues the previous document and its edit ranges.
Publication drains those steps in order so Undo can restore each one. Saving
or closing the editor also drains the queue. If the writer refuses an intermediate
step, each later document still includes the refused edit. Visual preserves
the latest full snapshot for copying at that point, without writing a draft on
each successful flush. When local storage is full, Visual also checkpoints
the copy in IndexedDB. The copy-only flag prevents it from being installed
as an editable draft on reopening. Explicit Discard retires the matching
journal token. If neither store is available, only the open editor holds it.

A retained prose draft has no reliable block IDs. At startup Visual matches its
blocks against the saved source from both ends, including inside list items.
It checks that the resulting source still contains the expected empty
paragraphs in order. Equally good matches that produce different bytes leave
the draft available for copying. Visual reinstalls a draft only if the first
typing flush would produce the same source. Otherwise it offers the recovered
source for comparison when available. This matching runs only during recovery.

Text/math fields use a 180 ms quiet period;
rich cells use 120 ms, also with a maximum batching wait. Composition and
unfinished math commands wait for completion. These scheduling values are not
input-latency guarantees. Explicit structure operations and required flushes can
still use a synchronous guarded path.

Blur, field navigation and document preparation attempt publication. Preparation
visits every relevant mounted owner, including unfocused rich cells, and checks
composition before blurring or flushing. An owner in active IME composition
retains input/focus and refuses preparation until composition ends. Refused or
unexpectedly failed conversion keeps recoverable input; it must not silently
restore the previous accepted value. A source-conversion refusal or unresolved LaTeX recovery offer can pause further
editing. Ordinary autosaves retry while typing stays available. A write that
fails during document preparation waits for an edit or explicit save.

Working-source acceptance, recovery checkpointing and disk acknowledgement are
separate. Source and Visual lease the same physical-file session. An included
`.tex` file shares its session with a standalone Source tab. Non-LaTeX includes
retain their existing editor's owner and are read-only through Visual.
`documentReconcileStrategy` selects `keepBothVersions` for manuscripts and
bibliographies. Clean sessions adopt the file. Divergent edits pause writes
until the user chooses a version. `ScientLatexSurface` checks the compared
external revision, local edit version and draft text again before applying
a choice. The shared save notice handles `.bib` conflicts. Comparing versions
preserves the Source caret. Choosing a version restores focus to the last
editor used if it is still visible. A pointer press, caret navigation,
typing or pasting identifies that editor. Source can consume `beforeinput`
or `paste` without firing `input`, so all three events count. Automatically
focusing a heading or the first visible line when a file opens or a menu
closes does not establish a return point. Source must show the file under
review, including in Split. A manuscript conflict without a matching caret returns
focus to the active LaTeX view button. Keeping the draft returns to a deliberate
caret when available. For a manuscript
or bibliography, this choice includes edits made during the disk read, provided
the on-disk revision still matches the comparison and the editor can hand over
its pending input. Closing the view during that check leaves the file session
responsible for finishing the choice. A changed disk revision or input that
cannot be handed over keeps the conflict open for review.
Choosing disk parks focus on the active view button or workspace panel during
the read. A successful manuscript or bibliography replacement returns to the
caret only if focus stayed there. For a restored Markdown draft, Use the file
leaves focus on the workspace panel. If the author deliberately returns to
the editor and types during a disk replacement, the new input takes precedence
and the comparison must be repeated. When disk wins, Source drops the discarded
native undo history and maps the caret
through the replacement. If changed lines cannot be paired, a single caret
inside the replacement returns to its start. Startup recovery and Overleaf
conflicts have separate decisions. When a rename succeeds after a conflict
over the recovery journal, the editor releases the old path's recovery copy
and lock only after the destination journal holds the latest draft.

The cross-window folder flush uses `editorFlush/flushFolderEditors.ts` in
addition to build preparation. `LatexDocumentInputs.commitWhere` commits only
inputs whose own physical files are inside the requested folder. A root inside
that folder can authorize inspection of an outside chapter's pending input,
not its modification. Background commit flushes supported table fields, active
math, typing and source edits without deliberately changing focus or selection;
composition returns `composing`, and input still lacking source returns
`unconverted`. The flush reports these failures and rechecks editors opened or
edited while it ran. Overleaf consumes this contract before sync. It does not
establish an ordinary native-quit save handshake.

## Control map

The controls below are the mounted composition, not a proposed menu system.
`ScientLatexSurface` supplies a `ReaderBarHost`; Visual's reader controls portal
into the file header. A standalone Visual component without that host retains
its reader controls in its own footer.

### Header and view selection

| Control                              | Current behavior                                                                                                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source                               | Shared source editor for a physical file.                                                                                                                               |
| Split                                | Source beside PDF or Visual; the preview choice is remembered locally, with PDF the default.                                                                            |
| Visual                               | Supported browser writing canvas.                                                                                                                                       |
| PDF                                  | Last compiled artifact, with stale/build state kept distinct from the live draft.                                                                                       |
| Sidebar                              | Visual outline; PDF provides its own sidebar contents. Visual has no page-thumbnail sidebar.                                                                            |
| Previous, page field, total and Next | Active PDF pages or current Visual browser sheets. Visual paging does not require a PDF build.                                                                          |
| Zoom steps and percentage            | Shared reader stepping/range; the percentage button fits the page to the pane width.                                                                                    |
| Search                               | Finds through the active surface's search adapter. Visual's fuller Find and replace is in Document.                                                                     |
| Rebuild / Cancel                     | Prepare and save relevant sources, then request a build; the same slot cancels a cancellable build.                                                                     |
| Error/warning counts                 | Toggle a floating diagnostic card without moving paper. Without an error count, a failed-build message opens the same card; an error count alone says the build failed. |
| More                                 | Offers what the narrowed header hides (zoom, Fit width, page arrows, search, sidebar, Split's preview); also format-specific export/actions.                            |

The view switch, with Split's preview selector beside it, starts the row in
every view. PDF and Visual keep the selector's room as an inert, hidden copy,
which the `split` fit step hides with the real one, so Visual and Split with
Visual draw the same row at every width; the build messages and Rebuild end it, before More. Each of these
two groups is one element the surface draws in both layouts of the row: hosted
in the reader's toolbar (`leading` and `trailing`, around the reader's search,
page and zoom controls and its free space) or directly in the header. Neither
the length of a build message nor the reader controls can move them, and the
diagnostic card opens under the messages, aligned to the row's end. The row
does not horizontally scroll; its fit measures each group against the row's
content edge, padding excluded. The messages a save brings (Rebuild required;
Queued…, Building…, Publishing… or an install, with Previous PDF; Checking PDF
source) give way first, to screen readers only; Rebuild then shows the state
with a dot. At every width Rebuild's icon turns during a build and shows
Cancel's cross, with its word while labels show, on hover and focus, or at rest on touch screens. Because
these messages give way before anything else, a save changes only them, never
the other controls. `latexHeaderMessages` decides each message's kind: problems
that block the build or ask for an action (no or several documents to compile,
build status unavailable, Overleaf conflicts, a failed save or navigation),
and a first build's package fetch, which may take minutes (`firstBuildInstall`;
a later build's fetch takes seconds and stays progress), are said once in a
band under the row, beside the toolchain card, which the row no
longer repeats; they are rare, so the document moves only when one appears or
is settled. Labels compress to their
icons next; then zoom
steps, arrows and sidebar yield; search gets shorter; the Split preview selector
moves into More; search keeps its icon; then the separators, the percentage and
the page number yield. Steps are taken in this order and none is given back,
even when a later step frees more room than needed, so a control does not
reappear while the row narrows with the same controls available. If the sidebar stops fitting,
its removal frees room for other controls. Past the last step the row wraps. Each step
hides everything its control loses at that level: the percentage goes with the
zoom steps, the page number with the arrows, both with the separators, and
search as an icon is also the shorter search. A row in wrap mode that still
holds on one line keeps its height. The fit runs before the frame that shows a
content change is painted; a resize is fitted one frame later. Scrolling does
not change the row; a search query does, through its count. Hidden commands
remain available in More. When the reader pane is 359px wide or narrower, a sidebar
cannot fit, so its command is absent from both the row and More. Reader shortcuts also attach to the hosted header
slot, so a focused header control still owns its zoom/find actions. Changing
Split's preview returns focus to the new view switch. Diagnostics close on
outside interaction or Escape.

### Writing row

The permanent order is Undo/Redo, Text, Insert, Math, Lists, Document. Whole groups
move into More on narrow panes; selection-specific controls do not replace the
row or appear in a second row. Shared names/icons and chrome come from `writing/`;
LaTeX supplies availability and execution.

| Group       | Current actions and restrictions                                                                                                                                                                               |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Undo / Redo | Active math field history while editing math; otherwise document history.                                                                                                                                      |
| Text        | Paragraph style, formatting, direction and alignment. Styles include supported headings, Part, Quote and Long quotation. Numbered headings changes the current heading or the choice for a subsequent heading. |
| Insert      | Figure, Table, Code block, Literal text; References; Theorems & proofs; Document blocks; Page break; other supported actions remain in a final group.                                                          |
| Math        | Inline math, Display math, Aligned equations, Brackets, Matrix, Cases and Symbols.                                                                                                                             |
| Lists       | Bullet list, Numbered list and No list. Existing description lists have their own supported editing controls.                                                                                                  |
| Document    | Title & authors, Document settings, References, Find and replace when editable, hosted template/export actions and Keyboard shortcuts.                                                                         |

Formatting targets the active prose or supported math participant. Inline code
uses Ctrl/Cmd+E; Link is in Insert > References and uses Ctrl/Cmd+K. Link insertion
is limited to supported ordinary text within one paragraph. List indentation is
through Tab/Shift+Tab, rather than separate indent menu items. Keyboard bindings
are configurable; the [keyboard owner](scient-keyboard.md) and runtime catalog
are authoritative for the effective binding.

Text > Alignment and Long quotation act on the selected top-level paragraphs,
or on one block wrapped in `flushleft`, `flushright` or `quotation` when it is
selected or the selection is in its own paragraphs; a selection that ends past
the first text position of a block includes it (`latexTextBlockEnvironments.ts`).
The edit is one replacement through `latexBlockConversion.ts`, so a project maps
it as one contiguous interval in one occurrence and a range across two copies of
an include is refused. It inserts, renames or removes only the wrapper; a
removal keeps a wrapper line break, leaving an empty line, where dropping it
would merge the text with a neighbour. Each candidate is projected between the
neighbouring blocks and must give the expected wrapper and content, so Long
quotation (a literal preview) is unavailable for rich text, a comment cannot
swallow following text, and loop iterations, which share one source range,
are never formatted. Part is a preview block, not a heading level, so Paragraph
style > Part still inserts one. Visual has no centred-text item: `center` is not
one of the projected text environments.

Insert's References contains Citation, Cross-reference, Link and Footnote.
Theorems & proofs offers the supported statement family and Proof. Document
blocks contains Abstract, Table of contents, Bibliography and Verse. Insert's
Long quotation, Left-aligned text, Right-aligned text and Part remain reachable as
additional actions that add an empty block. Question/solution and Subquestions have no current creation
command. Imported algorithms, color boxes and column layouts also must not be
inferred to have a top-level creation action from their editable views.

Insertion availability follows the active schema, source and declarations.
An inline-only table cell cannot accept display math. Document insertion is
unavailable during active math; Math still edits that field. Unsupported choices
can remain visible with an availability reason.

Typed paragraph prefixes share their patterns with Markdown
(`writing/typingPrefixes.ts`); `latexTypingShortcuts.ts` accepts only the exact
prefix characters and one ordinary space, compares the digits as typed, and maps
them to the heading levels the Text menu offers for the class, to Quote and to
the Lists commands. Only an unformatted prefix in a top-level paragraph converts.
The typed space is ordinary typing; the conversion is a separate history event.
It and the Text and Lists menus share `latexBlockConversion.ts`, which writes one
replacement over the paragraphs' source: the original bytes inside a heading
command, `itemize`/`enumerate` with `\item`, or `quote`, minus the proven prefix
bytes. It offers the edit only when projecting the changed source between the
neighbouring blocks yields exactly the expected blocks with the same inline
content and unchanged neighbours; otherwise the prefix stays literal and the
menu item is disabled. The conversion is a quiet request
(`LatexVisualEditRequest.quiet`): a refusal leaves the typing and sets no notice
or project error. Backspace right after the conversion undoes it. Tiptap's own
input rules stay disabled.

`/` on an empty paragraph and Ctrl/Cmd+/ open Insert. Dialogs retain the source
snapshot and selection, finish closing before insertion and refuse stale
ownership. Cancel restores focus without a document mutation. Only explicit
supported prose selections are wrapped in a new statement; ordinary non-wrapping
insertion preserves the selection's contents. Figure upload starts on confirmation;
an uploaded asset is not rolled back merely because the subsequent document
insertion is refused as stale.

### Footer and object actions

The shared `DocumentFooter` is one constant-height line. Contextual object tools
sit on the left; caret/object position and estimated word count sit on the right.
Reader page, zoom and search controls belong in the header. Common object actions
are inline. Other tools use the stable portal destination in a named nonmodal
inspector. The hidden inspector is inert; Escape returns to its trigger.

| Active content                    | Current tools                                                                                                                                                                                   |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Heading / Part                    | Heading label; heading numbering in Text. Part has its own numbering and label controls.                                                                                                        |
| Title                             | No separate title footer. Document > Title & authors focuses title, author or date on paper.                                                                                                    |
| Equation                          | Edit LaTeX, display numbering/label where supported, and Rows & columns at an array caret. Placement and Symbols remain in Math.                                                                |
| Table                             | Rows & columns (including Delete table), Cells (merge/split), Appearance, Caption and a label for a captioned table, subject to source constraints.                                             |
| Figure                            | Replace, Appearance, Caption and a label for a captioned figure. Appearance contains width/alignment, supported caption position, placement and Delete figure. Caption text is edited on paper. |
| Statement / proof                 | Available statement type, title and label; proof title.                                                                                                                                         |
| References, links and footnotes   | Supported target/key/body/argument editing; bibliography records open the References panel.                                                                                                     |
| Box, layout, listing or algorithm | Their supported source-owned appearance/body/row actions; recognition alone does not enable arbitrary structural changes.                                                                       |
| Exact-source block                | Select the block and open the contextual source panel. Editable blocks offer Apply and Cancel. Protected blocks offer a read-only view.                                                         |

The nearest active object wins, including nested math over its containing table or
statement. Activation is scoped to the Visual workspace. A plain object click
activates tools without automatically selecting the whole node; explicit node
selection, modifier clicks and drag ranges remain different actions. Table-border
clicks enter a cell. Whole-table selection is available through scope expansion
(Ctrl/Cmd+A from a cell), not a separate Select table item in the current footer.

Menu/popup ownership follows portals back to the active object. Menus retain the
caret or rectangle selection, restore it before a deferred command and release
it before a new pointer choice in the paper. After one of a selected block's own
tools that opened no field, the caret goes after the block, so the next key cannot
replace it; an arrow back selects it again. Insert and other commands, and a tool
that deletes the block, leave the selection they made. Dismissal must not insert a
paragraph, take focus back from Source or collapse a deliberate range. Object
action failures use the document notice; field validation stays by its input.
Property controls never enter the measured paper or resize it on activation.

The word count is an estimate from `latexWordCount.ts`, after the document
boundary and excluding comments, math, literal code, command syntax and reference
keys. The selected count comes from the active selection; the displayed total
is at least that count. Recovery shares the footer and compresses to its
comparison control as space narrows.

### Find and replace

`useLatexVisualSearch.ts` reuses the shared document-text matcher and find bar.
Search transactions stay outside history and saving. It indexes supported inline
content in the root editor; math, exact-source blocks, title/caption attributes
and separately mounted table-cell editors are not a complete document-wide text
index. Source search is the alternative for exact LaTeX.

Find can cross a formatting boundary but never a locked piece. In
`useLatexVisualSearch.ts`, `replaceable` requires one non-code text run in a
paragraph or heading. Highlighting a match alone does not permit replacement.
Replace all works from the last matching text
block backwards, commits one block, yields until after paint and gives each block
its own undo step. It stops on refusal, composition, typing, undo, outside
adoption, closing/restarting find or another semantic document change.
Position-neutral metadata repairs can continue the operation. The hook requires
a stable commit callback so a render does not redefine that boundary.

The header field's `onLeave` returns focus to the editor on Escape, after
clearing an active query. The Document menu names the bar "Find & Replace" with
the `pdf.find` shortcut, and the math palette "Symbols & structures", reusing
the Markdown editor's catalog entries.

## Construct coverage

This table summarizes the implemented editing surface. The sections that follow
record important exceptions; no row means arbitrary package support.

| Construct                                   | Reading                                                                                                                                                    | Editing and creation boundary                                                                                                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prose, headings, inline styles              | Native editable text and supported marks.                                                                                                                  | Narrow token edits; supported heading/style commands. Custom formatting/macros can fall back to source.                                                             |
| Lists and description lists                 | Supported nested lists and literal numbering options.                                                                                                      | Bullet/numbered conversion, removal, supported description terms and item controls; rich/nested conversions can be refused.                                         |
| Exam questions and solutions                | Numbered questions, parts and choices with class labels and points; solutions as labelled boxes.                                                           | Item text, Enter for a new item, nested parts. Half points, titled questions and changed formats stay locked pieces.                                                |
| Math                                        | Passive MathLive markup until activated; locked formulas render the same.                                                                                  | Structured input, placement, brackets, matrices, cases, symbols and bounded source edits; protected numbering restricts structure. Locked formulas are Source-only. |
| Tables                                      | Supported ordinary, stretch, spanned and longtable projections.                                                                                            | Inline cell content and bounded source-owned structure/styles. Generated/imported grids have stricter operations.                                                   |
| Figures and images                          | Supported image/boxed/subfigure layout.                                                                                                                    | Image selection/import, captions and owned properties; unsupported structural artwork remains source-owned.                                                         |
| Statements and abstract                     | Editable native body with generated heading/counter presentation.                                                                                          | Supported prose/math/children, literal title/label and available declaration conversion. Unsupported formulas lock alone; dynamic definitions remain source-only.   |
| Unknown environments and block switches     | Generic container with protected wrapper lines and a muted name label; switches as small protected pieces.                                                 | Body-only narrow patches; whole-container delete/copy. Wrapper changes are Source-only. Refused bodies (grids, literal, catcode, formula) stay exact source.        |
| Columns, minipages and alignment containers | Bounded CSS layout with editable children.                                                                                                                 | Owned body/property changes; TeX global flow remains approximate.                                                                                                   |
| Color/frame boxes                           | Bounded literal options and editable regions.                                                                                                              | Supported content/title/appearance; generators have separate materialization limits.                                                                                |
| Literal code                                | Exact body with optional syntax backdrop and listing/fancyvrb presentation; included code files as locked references.                                      | Native body/caption fields; closing the environment through body input is refused. Captions the text mapper cannot edit stay locked.                                |
| Algorithms                                  | algpseudocode, uppercase algorithmic and algorithm2e rows, comments, indentation and counters.                                                             | Row text/comment/caption patches; locked keyword atoms. algpseudocode/algorithmic: bounded step operations rewriting only changed rows. algorithm2e: text only.     |
| Citations and links                         | Bounded reference labels, targets and preserved notes.                                                                                                     | Key/target/argument editing and insertion where supported; no general project key rename.                                                                           |
| Footnotes                                   | Live markers and generated note bands.                                                                                                                     | Supported inline body editing; custom counters/minipage semantics and multi-page fragmentation are not complete.                                                    |
| Bibliography                                | Visual reads cited entries from linked `.bib` files before a build. Matching BibTeX output supplies the compiler's formatting when available.              | References edits manual entries or linked `.bib` files. Generated `.bbl` files are never save targets.                                                              |
| Title and document controls                 | Supported standard title, chapter/appendix/page controls and generated lists.                                                                              | Title/authors/date and bounded document settings. Custom title/class code remains Source-owned.                                                                     |
| Literal count loops                         | Bounded expansion into the existing document model.                                                                                                        | An edit can materialize generated source; document-loop and color-box-loop safety differ.                                                                           |
| TikZ/pgfplots                               | Exact source until explicitly admitted compiled preview.                                                                                                   | Drawing source/caption editing; no drawing editor. Opening/editing does not itself admit TeX execution.                                                             |
| Unknown/executable syntax                   | Exact-source block (LTR monospace; its reason is the source control's tooltip, also on keyboard focus, and its accessible description) with source access. | Apply checks the captured source generation and original block. It does not evaluate arbitrary TeX.                                                                 |

### Prose, formatting, lists and language

`latexTextFormatting.ts` maps supported LaTeX to marks and serialization. Literal
accents, common Latin letters and text symbols project to editable Unicode while
retaining narrow source tokens. An accented grapheme is one token. Command aliases,
control-word delimiter spaces, empty argument terminators, `~`, thin spaces,
quotes/dashes and explicit breaks have distinct source handling. `\\` and
`\newline` break a line within a paragraph; a blank source line starts a paragraph.
Single ordinary source line endings/spaces collapse as TeX prose, while the active
session retains unfinished repeated spaces without moving the caret.

Headings are read by `latexHeadingSource.ts`: an optional short title, spaces or
one line break before the title brace and a `\label` on the same or the next line.
The short title and separators are retained bytes outside the projected title.
A level, star or label change patches only the command name, star or label
argument before any narrow title patch; removing a label deletes exactly the
`\label{…}` command. If a heading with a short title cannot be patched narrowly,
the edit is refused rather than reserialized. Adding a star to a heading with a
short title is refused (standard classes read `\section*[` as the title "["), and
an imported starred heading with a short title is a raw block. Retained headings
are matched to their source owner by `sourceId` before positional patching; a
split or paste that would give one owner's short title to two headings, or that
repeats a heading label, is refused. Headings whose generic serialization would
differ carry their authored bytes in the unrendered `latexSource` attribute
(`keepOnSplit: false`, ignored by signatures); copy writes it and an inserted
heading is saved from it via `latexAuthoredHeadingSource`, patched to any title
change. Contents entries use its short title. Formatting a span that contains a
comment is refused rather than letting `preserveSourceComments` move the comment.
Headings with an inline `\texorpdfstring` still depend on the inline parser.

Splitting a paragraph keeps the bytes between its inline units (line breaks,
spaces, comments) when the wrappers are unchanged, and the planner adds no
blank line beside a kept part. `latexParagraphSplice` splits at the mapped gap
itself, closing and reopening only the wrappers open there; a gap of only
spaces keeps the older path, where Enter takes the space. A block inserted
after another (`latexGapInsertion`) goes after that block's closing line and
its trailing comment and keeps the following gap, comment lines included.
Where the edit's own positions say which block each new block was
(`latexBlockOrigins`, from the edit tracker's mapping), the planner's prefix
and suffix match only that block; equal content merely confirms it.

A paragraph is pending when Enter made it (`latexPendingMarks`): the mark is
set when a split adds an empty textblock or leaving a list lifts one out, moves
with its node through every transaction, and is computed once per document, so
the source guard (a filterTransaction) reads it before the plugin applies. A
paragraph the transaction empties, that had text, with the caret left in it is
pending too, unless it is all its container holds or an item's first paragraph.
The planner removes other cleared paragraphs and their corresponding origins
together (`latexWithoutEmptiedParagraphs`). An authored empty `\par` stays.
A list item's first slot can be empty before a blank line or `\par`. On a
split, `latexSplitBodies` assigns the original gaps to the surviving children.

Every write drops pending paragraphs. When one gains text, `latexGapInsertion`
adds it just after the upper block's trailing comment or before the first
block's standalone comments and indentation. `latexGapDeletion` removes a
block's indentation, content and one separator, normally the following one.
The last block takes the preceding separator. Comments containing words keep
a line of their own.

On reprojection, `withLatexPendingParagraphs` uses `latexBlockAlignment` at each
level to pair the old and new children. A pending line follows the surviving
block above or precedes the surviving block below. It disappears if neither
survives or the two exchange places. The caret follows the same mapping
(`latexShownBlocks`, `latexProjectionSelection`).

`latexRestoredBytes` tracks up to 16 writes by their ranges and bytes. An
inverse can restore hidden bytes only when the new edit removes exactly the
inserted bytes across all ranges and the result still reads as the intended
edit. When joining a formatted split, an exact removal of its paragraph
break can also undo the closing and reopening braces that split introduced.
Outside changes, Undo, Redo and remount clear those records. Both the structural
planner and the typing worker use this check.
A canvas still behind its accepted repair (an in-filter flush) takes the
repair's attributes for an edited block when only those differ
(`reconcileVisualPendingContent`'s `lagging`), so a structural key right after
unwritten typing writes what it writes after a save.
`latexApostrophePlugin` and `latexProseInput` convert a typed `'` to `’` in
prose, including link text and description terms. Link destinations stay
literal. A new apostrophe next to an ASCII apostrophe uses `{}` between
them so TeX reads `'{}'` as two apostrophes. Projection block lookups by
live index go through `projectedBlockAt`, which skips pending paragraphs. Joining two paragraphs uses
`exactlyJoinedParagraphs`: when the joined content is exactly the two inline
sequences, it removes one blank line (or nothing) between them and keeps the
rest, validated by round trip. Tiptap's Blockquote Backspace, which lifts a
later paragraph out of the quote, is replaced by ProseMirror's join, as in the
Markdown editor; only the Mod-Shift-b shortcut is kept.

Nested `ul`/`ol` levels draw their `::marker` from the paper variables
`--scient-latex-{itemize|enumerate}-label-{1..4}` (`latexListLabelStyle`). It
reads enumitem `\setlist`, `\setenumerate` and `\setitemize` labels in
enumitem's precedence (global, level, kind, kind and level; last wins), and
picks the counters the main language prints: Latin counters for left-to-right
languages without their own script, decimal and Hebrew letters for Polyglossia
Hebrew. A label it cannot prove, including a redefined label command, is drawn
as its source text. An unstarred setter replaces its store and a starred
one adds to it. Unsupported options, including a global starting number,
leave the marker unknown. The body counts once it names a label or a setter. A plain
setting before every list it reaches is in force; one in a group, environment
or condition, after such a list, through a setter the document defines, or for
a list in another file is unproved. Per-list labels and `\item[…]` keep precedence. Description terms use logical padding, so the
`\labelsep` gap follows the text direction.

Number ranges get no forced order: XeTeX's bidi sets `18--65` in a Hebrew line as
65–18, the same as Unicode bidi in the browser.

Lists read `\item[label]` in `itemize` and `enumerate`: the label stays in the
item's retained prefix bytes and its plain-text form is `sourceMeta.itemLabel`,
which the list-item schema renders as `data-latex-item-label` for a CSS `::marker`
that does not step the counter. Comments inside a list are skipped by the item
scanner, so a commented `\item` is not an item; a comment stays inside the item
it follows. Comments before the first item are retained leading bytes. Deleting
an item keeps its comments through the general comment-retention path, which
can move them after the list; splitting an item whose body holds a comment is
refused instead. A comment between `\item` and a `[label]` keeps the list raw.
The item's sourceMeta also carries `itemSource` (the label's bytes):
`authoredItemPrefix` writes it for an item moved into another list by
conversion, indent or outdent, and a split copy of a labelled item is refused.
`itemLabel` takes part in node signatures, so a reorder of items with equal text
is saved. List continuation counts only unlabelled items.

Exam documents (`latexExamLists.ts`) read `questions`, `parts`, `subparts`,
`subsubparts`, `choices`, `oneparchoices`, `checkboxes` and `oneparcheckboxes` as
ordered lists when the class is `exam`, a local class that loads it, or a class
named for exams that Visual cannot read (then with no labels and points as
written). Each list carries `latexExamList` (label style, prefix and suffix from
the class defaults or a literal `\questionlabel`/`\thepartno` redefinition, and
whether answers print); each item carries `latexExamItem` (points as the class
prints them unless the format changes, the correct choice, and its opening when
that is not the list's plain command). The opening is part of the item's
identity: a reorder, a copy and a paste carry it, and a level change (Tab,
Shift-Tab) replaces only its command. A local class gives exam the options it
names or passes on; one it handles itself, and a label, counter or list hook
it changes in a way Visual cannot read, leave that presentation out rather
than fall back to the default. A passed option's declarations, and those in
`\AtBeginDocument`, are read; an option the document does not pass changes
nothing. Label and format settings (`latexExamSettings.ts`) are read once, in
source order, each holding from where it stands: `\qformat` and `\gdef` past their
group, other definitions and `\checkboxchar` to its end, and `\noqformat` or
`\noprintanswers` back to the default. An item whose opener stands where other
settings hold than where its list opens carries `latexExamHere` (its labels and
answers); a change Visual cannot read makes only what it affects unknown, from
its place on. A correct choice gets a colored marker only when answers are
known to print at that item. A standalone answer switch with a known outcome
has a margin button for editing its original source. An unknown flag or extra
text keeps the full source block. Hooks that set only lengths, glue or penalties pass through.
Each list numbers from 1 on the CSS `list-item` counter, questions included, as
the class restarts its counters in each environment. An item opening with a
formula or box gets an empty first line that writes nothing. Item bytes are
retained like ordinary list items; Enter writes a new `\question`, `\part`, …
with no points, after any comment the item ends with; Enter between words takes
the spaces at the split, which TeX prints in neither part (`latexEnterSpaces.ts`).
Joining an item whose opening carries a title, points, a bonus or the correct mark
into the one before is refused; deleting it whole is not. A deleted item is known
by its place and bytes, not by equal text (`latexMarkedItemText.ts`), and a list's
leading counter commands stay on the list that remains when its first item goes. Tab on an item with nothing below it starts
`parts` under a question and `subparts` under a part. Exam lists are never
converted to other lists. Backspace at the start of a plain top-level item lifts
it as it lifts an enumerate item; the items after it keep their numbers by a
`\setcounter` of the class's counter before their first item, which the
round-trip check reads as the list's start. A marked item is not lifted. Points are read past spaces, any run of comment lines
and one line end, as the class reads them. `\item[…]` and a bracket after a
blank line keep the list as source; `\uplevel`, `\fullwidth`, `\fillin`, point tables and other
class commands are locked inline pieces by their argument grammar.

Counter commands in a numbered list (`latexListCounters.ts`) number the items
after them: `\setcounter`, `\addtocounter`, `\stepcounter` and
`\refstepcounter` on the list's own counter (`enumi`…`enumiv` by enumerate
depth, or the exam list's counter) in the setup before the first item
(`latexListLead`, which keeps their bytes and draws the spacing) or anywhere in
an item's body, nested lists included. The next numbered item gets
`latexCounterStep`, an inline `counter-set` or `counter-increment`;
`\item[label]` passes the change on. A deeper level's counter changes nothing:
TeX resets it when that list opens. A value that is not a plain integer leaves
the list's numbers out (`latexListNumbers: "unknown"`), never guessed; one in an
item, or a call of the document's own command whose replacement text (followed
through its own definitions, to a depth bound) may step or set a counter, change a
label or open a condition, withholds the numbers from the next item on
(`latexItemNumbers: "unknown"`) until a readable `\setcounter`. A call that only
sets math or text numbers as before. Steps are
presentation and take no part in node signatures. A list with steps is not
converted.

Supported inline styles include bold, italic/emphasis, typewriter, small capitals,
underline, roman/sans families and bounded standard font/size declarations.
The LaTeX 2.09 switches `\bf \it \rm \em \sc \sl \tt \sf` read as scoped
declarations (`{\bf …}`): each starts from the normal font, replacing weight,
shape and family, and `\em` toggles italic like `\emph`. Narrow edits keep their
spelling: a deletion right after a switch keeps a space delimiter, and a style
change covering a whole group replaces just that group. Paragraphs, headings, list
paragraphs and table cells containing a switch are never re-serialized whole; an
edit without a narrow patch is refused. Table cells use the same narrow patcher
(`patchLatexInlineSource`). A bare switch outside a group (scoped to the rest of
the document) remains source.
A selection covering whole top-level blocks copies their exact source, from the
first block's start to the last one's end, comments, spacing, line endings and
definitions included (`latexSelectedBlocksSource`), while the blocks still match
the current source and projection. Otherwise document copy/cut uses the source
serializer when a selection contains math,
recognized inline-command atoms (including supported references/links/notes), a
table, or a whole environment box, switch, spacing piece, body definition or
exact-source block. If
the selected structure cannot be serialized, it falls back to text. Plain prose and
formatting-only selections use text export. Copy does not publish; cut is an
ordinary guarded deletion/history action, refused when the selection holds a
protected wrapper. One selected inline-command piece is carried, not rebuilt
(`latexCarriedPieces.ts`): markers typed at its ends and at a drop point are mapped
through `applyDocumentChange`, the patches are its own source range and the
insertion at the mapped offset, and `latexReadsAsMarked` checks the result. A
removal that would join a control word to letters is refused for cut and drag
alike. A pasted piece goes through `latexExactPasteEdit`: its exact bytes at the
caret's offset, or at the cut's offset when the caret is where that cut left it.
Whole list items (one item node, or one item's start to a later item's start)
are carried by `latexCarriedItems.ts` under `application/x-scient-latex-items`:
their opener as written, content and nested lists, put between two items of a
list of the same opener family; another family writes nothing.
Pasting a reference carries its key, not its target source or bibliography record,
and remains subject to the destination's admission.
Pasted text holding a command or formula is read with the destination's preamble
(`latexClipboardContent`). One plain paragraph is inserted into the text at the
caret. Mixed display pastes use an open slice at plain paragraph edges
and closed display boundaries. A pasted display stays in reading mode so its
live input field cannot displace the next line. A locked piece in pasted LaTeX is
inserted as its exact bytes when they read back as pasted; a definition, a box, a
layout switch or a block Visual keeps as source is refused with the shared Source
notice rather than pasted as escaped text; plain text without a backslash pastes as
text. The paste check and reference numbering share one label inventory
(`latexLabelInventory`: `\label`, `\label[type]`, listing `label=`, a key with a
comment before its brace); latexEquationPasteSource assigns a fresh key to a colliding
numbered display in the pasted fragment and updates references inside that
fragment. It reserves unresolved reference keys and leaves a replaced target
alone. The final duplicate-key guard still applies. A repeated key numbers
no reference, and an unfollowed `\input`/`\include` makes references show their keys.
Table cells and rich captions (`LatexInlineField`) refuse a pasted table through
`latexFieldPasteHoldsTable`; `data-pm-slice` HTML holding a `<table>` is read as a
table, not as a Visual copy. `latexLinkAddress` is the one address check for
Insert › Link, the Address field and pasted links: `http`, `https`, `ftp`,
`mailto` and `tel` stay `\href`; a fragment or other scheme keeps the words; a
relative address stays only when `\href` can hold it; a wordless link takes its
label, title or address.

Comments are hidden in supported prose, including standalone comment lines;
escaped percent signs and literal-code percent signs remain content. Comment line
endings do not add printed spaces. A comment-only document still has an editable
paragraph with insertion outside the comments. Replacement can relocate comments
inside the edited range; preservation is not positional identity there.

Supported `protect` wrappers share the source grammar. Unknown macros, unknown
control symbols, unsupported break options and category-code changes remain
protected/fallback. Some compound inline edits can patch around uniquely matched
unchanged top-level formulas/references. Nested, repeated or reordered atoms still
require the validated replacement path. One control-word rule is shared by the
macro reader, the source mapper and the writer: digits end a control word, a
Unicode letter does not, so `\fooא` is never read as `\foo`, and text written
after a control word gets `{}` before an ASCII or Unicode letter or a space.
Display formulas inside list items and quotes are patched by position like
top-level ones, and a quote patches only its changed block.

A definition in the body changes only what reads its names. `bodyDefinitionSpan`
in `latexVisualDocument.ts` accepts, on lines of their own at group depth 0
(`groupDepth`), a run read by `latexBodyStatementRun` in `latexDocumentMacros.ts`:
literal definitions (`latexBodyDefinitionRun`), `\providecommand`,
`\DeclareRobustCommand`, `\DeclareMathOperator` (read as `\operatorname{…}`),
`\gdef`, `\let`, counter changes, and, between `\makeatletter` and a closing
`\makeatother`, `@` names and `\frontmatter`/`\pagestyle`-style page commands. A
block starting such a run is extended to the run's end, so `\clearpage` inside it
does not split it. Each name becomes opaque with its inert replacement (a `\let`
copies its target's), or opaque and leaky (`setup.opaque.leaky`) when the
replacement is not inert. A replacement that defines, copies, changes category
codes, counters or registers, directly or through a readable macro it calls
(`leavesStateAlone`, `STATE_COMMANDS`), refuses the run whatever its name, since the
class may call it; a name `\newcommand` creates (`createdName`) is called by nothing
written before, so it turns leaky instead. An unreadable replacement of a command
without arguments that is only TikZ pictures, boxes and brace groups, numbering
nothing (`boundedReplacement`), stays opaque but not leaky: only the blocks using it
are source. Names Visual interprets, TeX primitives and kernel registers
refuse the run unless `PRESENTATION_NAMES` lists them (`\the…`, `\p@…`, `…name`,
running heads, `ps@…`, `toclevel@…`, page breaks); a presentation name also needs
every macro it calls to be readable. An `@` name outside that list must be saved by a
`\let` before the run changes it and restored from that save by the run's end; a
copy of a changed name restores nothing. After each run every body macro is checked
again against the current meanings, so a wrapper whose inner name changed its
arguments or delimiters turns leaky. Preamble macros whose definitions mention a
body name join its set. The exact span becomes a
zero-height `documentCommand` control (`environment: "definition"`) that
serializes its source; lines before it in the same block are classified on their
own unless they are paragraph text. A later block whose active source mentions an
inert name keeps it as a piece; the first block that runs a leaky name, and every
block after it, is exact source (`usesLeakyName`). `calledNames` counts control
words, the `X` and `endX` an environment's `\begin` and `\end` run, and names built
with `\csname`; a built name it cannot read counts as every name. A definition run
copying or mentioning a leaky name does not run it. Nested readers (generic
environments, quotes, captions, notes) read with the block's current setup. A run that changes
numbering (`latexChangesNumbering`: counter commands, `\frontmatter`, a redefined
`\the…`, read past comments) stops manual heading numbers in the projection and
marks every later number unreliable in `latexEquationReferences.ts`, whose checks of
the whole source skip definition spans so the numbers before one stay known. Everything else keeps the
earlier rule and turns every later block into exact source: `\catcode`,
`\obeylines`, `\obeyspaces`, `\obeycr`, `\obeytabs`, `\endlinechar`,
`\everypar`, `\global`, `\edef`, `\xdef`, environment definitions, an unclosed
`\makeatletter`, a definition inside a group or a paragraph, a definition inside an
argument that a macro may pass on unbraced (`onlyArguments`), and a redefinition of
an interpreted name such as `\section`. `applyLatexVisualDocumentChange` refuses any
published patch that touches a definition span, so Visual never changes, moves or
deletes one; a document containing one skips the single-block and local
validation paths and is always reprojected whole. Backspace or Delete next to a
definition selects it (`LatexSourcePieceKeys`, a hairline marks it), and Enter
reveals its source, where it is changed or deleted.

Inside a body paragraph (`parseInline` with a setup), a call Visual cannot draw
becomes an inline `latexInlineCommand` named `source` (`LATEX_SOURCE_PIECE`) when
its grammar is known: a body definition's arity, an inert literal preamble macro's
arity (`preambleLiteralDefinitions`, read by `latexBodyDefinitionRun`, not the
MathLive copy), or a package signature in `latexCommandSignatures.ts` (`s`/`o`/`m`
argument data) whose package is loaded and which no other preamble definition
shadows. `readLatexSignature` bounds the arguments; required arguments must be
braced, comments, verbatim and environments inside refuse, and a call ending in a
control word or an empty trailing optional slot absorbs the spaces TeX skips.
Inline math that uses a body definition becomes a piece; any other use keeps its
block as source (`opaqueUsesInPieces`). The atom stores the exact bytes in `raw`,
the command in `argument` and the signature in `linkText`; serialization writes
`raw` and adds `{}` where following text would extend a control word or fill an
empty optional argument (`sourcePieceNeedsSeam`), and source mapping retains it by
its exact bytes. Pieces and prose macros are locked atoms (`isLatexLockedAtom`).
`applyLatexVisualDocumentChange` refuses any edit that puts a locked atom in the
changed part of the edited inline sequence (read across block breaks, so moves,
retyping, formatting across it, cut and replacement are refused while splits and
joins beside it pass), then checks the published patches with `keepsLockedSpans`:
no patch touches its bytes, no letter joins a final control word, no `*` or `[`
fills an empty optional argument and no backslash precedes it. Explicit edits go
through `latexSourcePieceEdit` and `commitDocumentSource` from
`LatexSourcePiece.tsx` (Apply, Command/Control-Enter; Enter is a newline; only
Escape or Cancel discards a changed draft) and from the selected-piece
Backspace/Delete in `LatexSourcePieceKeys`. When `lockedAtomOffsets` cannot tell
a block's equal locked pieces apart, `latexSourcePieceEdit` tries every candidate
copy of the chip (`atomCopies`, at most eight) and writes the edit only when exactly
one result `readsAsBefore` proves; two passing places, or more copies, refuse it.
Typing still locks every copy. `readsAsBefore` ignores the
`raw` attribute of a composed `latexScientific` block such as a two-column
wrapper, which always equals its changed source. The chip footer's Open Source sends the
chip through the editor's source reveal (`scient-latex-reveal-source`), which maps
the selected atom to its exact interval. `latexSourceEditKeepsLocks` refuses a
label rename that would write inside a locked atom, definition or source block,
and Replace skips matches that contain one. `planVisualProjectEdit` compares
mapped patches per appearance of an included file and refuses different edits to
two appearances.

Package signatures count the document class as a loaded package
(`signaturePackages`), and a name the document defines itself has no package
signature. "Defines itself" is document-wide: `withLatexDocumentDefinitions` holds
`documentOwnDefinitions` (every name in `documentOwnNames`: preamble, this body and outer
bodies, with its definition when every definition of it reads the same) while a document
is projected or a change is planned. One check at the top of `parseInline` sends such a
name, or a group opening with one, past every built-in reader and wrapper (colour,
direction, inline pieces, kernel names, `\url`): only the document's own drawn macro or a
source piece with its own definition's arity reads it. Block switches skip it too.
Every other reader that knows a command by name (block, heading, list, caption, figure,
table, title, slide, layout) meets one test in the block loop first: a block that calls a
name the document overrides (`usesOverriddenName`: defined with a form that can replace a
command, such as `\renewcommand`, `\def`, `\let` or etoolbox's `\csdef{name}`, and that a
reader knows by name, `visualReadsByName`; uses at its definition sites do not count) keeps its node only when each such call lies in a source piece or a
`proseMacro` atom (`overriddenUsesAccounted`); otherwise it stays source. A name a body
`\let` restores from a copy saved before it was overridden is the built-in again.
`latexDefinitionSites` reads etoolbox's and the kernel's literal names (`\csdef`, `\csgdef`,
`\csedef`, `\csxdef`, `\cslet`, `\csletcs`, `\csundef`, `\@namedef`, `\letcs`, and
`\expandafter\def\csname name\endcsname`) and marks each site `overrides`.
Before `sourcePieceAt`, `parseInline` tries `drawnMacroAt`: a literal
preamble definition with required arguments only, an inert body, no comments or
verbatim, whose expansion with the call's arguments parses as drawable prose and
keeps TeX's tokens at every join between body parts and arguments (no control word
before a letter or space, no lone backslash; no separator is ever added),
becomes a `proseMacro` atom whose `raw` is the whole call and whose `linkText` is
the expansion. `kernelTextAt` turns the English kernel names (`LATEX_ENGLISH_NAMES`,
or the document's own literal `\renewcommand`) and `LATEX_KERNEL_TEXT`
(`\TeX`, `\LaTeX`, `\LaTeXe`, `\@`, `\/`, `\-`) into `proseMacro` atoms; when any
declared babel/polyglossia language is not English (the body may switch to it) or a
localizing package is loaded, the name is a source piece. Zero-argument prose macros and these kernel-text atoms hold the
spaces and single line end TeX skips after a control word (`skippedSpacesEnd`,
shared with `sourcePieceAt`), so the following text reads as printed. A typed
space after such skipped spaces gets a `{}` delimiter after the kept bytes
(`ENDS_WITH_SKIPPED_SPACE`), so it prints and reprojects. A preamble macro call that ends its line
normally starts a block of its own (`latexContentBoundary` with the content-call counts);
`nextBlockEnd` skips that cut when the call alone reads as one `proseMacro` atom and is not a
heading-style macro (`drawnInlineCall`), because one line end is a space and the call prints
only text. `delimitedUrlAt` reads `\url|…|` as a piece when the `url`
package is loaded and the preamble does not define `\url`. Retained atoms in `inlineSourceUnits` are matched by raw
bytes and then by the marks where they stand (`retainedAtom`), so `\/` in
`{\it …}` and after it map to their own nodes. The `\lr`/`\rl` direction marks
come from xepersian's short forms in `LATEX_DIRECTION_MARKS`.

List conversions target the current list or split around explicitly selected
items. Choosing the current type is a no-op. Supported child nodes survive
conversion; removing a description list retains terms as bold prose. Numbered
splits retain the following start through supported `enumerate[start=N]` source.
The footer supports bounded numbering format/start/resume. A numbering change
edits only the option's own span (`latexListOptionsWith`); other options keep
their order, spelling and separators. `parseLatexListOptions` also reads an
`enumerate` package template (one counter letter among punctuation) and a Beamer
default overlay (`<+->`) as `fixed` options: they draw but refuse numbering
changes, so no option text is ever added to them. `latexListLabelPresentation`
reads text and a font wrapper around the counter; `latexListBullet` reads an
itemize mark. `latexListLead` admits list lengths and `\setcounter{enumi…}` before
the first `\item`; the lead keeps its bytes (the lossless writer copies everything
before the first item) and `latexListLead` on the node only styles the list.
Custom label macros, `\newlist` lists, inline starred lists, unknown options and
unsupported rich/nested conversions remain Source-owned.

Root language/font interpretation is literal and bounded. English/Hebrew and
supported LTR/RTL wrappers feed shared node-view context. Babel `main` declarations
and literal language-specific fonts take precedence where recognized. Passage
wrappers can change language/direction without moving the paragraph; full
language/direction environments can change paragraph direction. Alignment follows
that direction, with math and source glyph flow isolated LTR. Unsupported or
unresolved setup shows a notice and automatic direction rather than claiming a
resolved language. Text > Direction exposes bounded paragraph LTR/RTL actions,
not a general language/macro manager. `prepareLatexParagraphDirectionSetup` adds
`bidi` or `luabidi` only without a bidi provider, writes an engine comment only
where none exists, and returns null for a declared pdfLaTeX or an unrecognised
compiler declaration, so the direction is refused rather than the engine
changed. Its patches are insertions only (`latexWrappingPatches` turns a wrap
into two), so no other byte is rewritten. The setup patches are part of the same
edit, so one Undo removes both.

Bilingual source wrappers are retained across styled runs and inline math.
Supported `texthebrew`/`textenglish` in math use screen-only language/font spans
and serialize back to the original command. Literal code is isolated LTR.
Declared package insertion respects late-loading direction packages. Custom class,
font shaping, hyphenation and `microtype` behavior remain compiler-owned.

### Math and outer metadata

MathLive handles structured math, with local fonts and no compute engine or
sound. The source adapter retains formula delimiters and surrounding metadata.
Display `label`, `tag`, `notag` and `nonumber` are kept outside MathLive's editable
body. Outer-row parsing excludes row separators in nested arrays/cases. A
numbered imported formula can therefore allow body edits while refusing an
outer-row-count or equation-type change. A single outer equation label has a
bounded independent patch; per-row labels and unsupported numbering remain
Source-owned. Malformed and nested numbering can force source fallback.

`latexDisplayMathKinds.ts` describes each outer display once: the field wrapper,
whether that wrapper is itself an outer display, the numbering unit (row or whole
display) and editable or locked. `equation`, `align`, `gather`, `multline`,
`flalign` (each with its starred form) and `displaymath` (no starred form) are
editable; body edits patch only the range between the display's own delimiters, at
paragraph level and in list items, so wrappers, labels, tags, `nonumber`, CRLF and
indentation keep their bytes. The field draws align-like rows in `aligned`, gather
rows in `gathered` and `multline` as the field's root. The field publishes
MathLive's spelling together with its spelling of the acknowledged value;
`narrowMathFieldEdit` maps each changed run of tokens onto the authored body (a
deleted token takes the spaces after it) and refuses an unprovable mapping. The field
also publishes its spelling after the caret where the user edited (the shortest since the
last publication), which places the edit among repeated tokens; without it, a place that
is ambiguous and gives different source from the start and from the end is refused. A
one-character script argument reads as braced (`x^2` as `x^{2}`), so the author's braces
match MathLive's spelling, and writing more into an unbraced one writes its braces. A `multline` only toggles its star: other
placements would nest an outer display, and the adapter refuses any changed
formula containing one.

For supported `alignat` and `eqnarray` displays, a single display inside
`subequations`, and rows with comments or `\intertext`, `numberingSource`
retains the authored source while the field edits a mapped cell. Preserve
the group, column count and non-math text. Refuse changes that cannot be
mapped back. A structurally invalid display such as an overfull `alignat`
can still carry `lockedSource`. Its reading view never opens an editor and
serialization and copy keep the original source.
Comments are removed for drawing as TeX reads them (a control
word stays delimited); escaped `\%` is maths. `\intertext` ends a row and draws
as its own unnumbered row. Statement formulas using commands outside the
statement math set get `locked` instead of turning the statement raw; nested
statements lock their own. A locked formula, top-level or in a statement, must
survive unchanged or be deleted (alone, with surrounding text, or replaced by
text); other maths in its place is refused, checked against the projection, not
the edit's flags. Prose formulas with unknown commands are not locked. `$$ … $$`
inside a paragraph is a block boundary like `\[` when it closes before the
paragraph ends. `multline` (starred too) is one equation on its last row;
`subequations` takes one number, letters its rows and gives its outer label
(`groupLabel`, read at parse time) the shared number.

MathLive can serialize the original arguments after an edit to the expansion.
`mathMacroEditing.ts` reads the live arguments for supported reversible calls.
Check a direct edit and a restored field against the exact saved command.
A changed glyph in the preview alone cannot show that the edit was saved.

The Numbered switch flushes the live equation before changing its wrapper.
For a single labelled equation, `latexLabelReferenced` blocks removal while
the paper refers to the key. Otherwise the switch removes the label with
`withMathReferenceLabel` before calling `withMathNumbering`.

Placement converts supported inline/display forms without losing the body;
inline-to-display splits the containing paragraph. Aligned/gathered bodies retain
an inner environment when their outer wrapper changes. Brackets offer matched or
mixed/invisible sides, automatic/normal/fixed sizes and a selection wrapper.
Matrix uses the shared size grid with a bracket choice. Row/column controls act on
the caret's actual innermost array, including nested matrices, with minimum/maximum
dimensions and fixed-column restrictions. Partial-cell selections cannot be
wrapped as if they were one expression.

Ctrl/Cmd+Enter runs the math row-split operation before document-exit handling.
It moves atoms into the next row through one native undo-aware mutation,
preserving following columns and nested surroundings; a single body can become a
two-row `gathered`. Nonempty selections and protected imported numbering refuse
the operation without deleting selected content. Existing row/column structure
commands share availability with the inspector and keyboard dispatch.

Text-menu formatting adapts to math/text slots and emits portable font commands.
Screen-only argument owners retain authored font groups, including empty groups
and scripts, across insertion/undo. Text commands enter their text slot;
math-alphabet commands keep math mode. Document overrides bypass this adaptation.
Legacy math fonts can be read silently and serialize to modern commands after an
edit. Empty editing placeholders never enter `latex-without-placeholders` output.
Math right-click actions are suppressed in favor of the writing menus/footer.

Color input normalizes supported CSS hex to explicit `xcolor` HTML syntax. A
loaded `color` package can satisfy single-color commands using supported standard
models instead. Literal rgb/RGB/gray forms, recognized declarations and supported
mixtures are bounded; unknown expressions and document overrides remain intact.
Clipboard, save and Edit LaTeX use portable syntax.

Direct math input and the contextual source panel have separate commit paths.
The panel checks the original range and owner on Apply and returns an empty
selection after the edit. A refused edit retains the draft. While a formula opens,
only its temporary input receives plain-text paste for later insertion.
After a move to prose the document handles the paste.
The clipboard unit suite and the labelled matrix cases in
`latexCorpus.scient.browser.test.tsx` exercise these boundaries.

### Tables and longtables

Each editable cell is a single-paragraph nested editor sharing formatting,
references, MathLive, source publication and document history. Display equations
are unavailable in these inline-only cells. Native text selection in a cell,
rectangular cell selection, whole-table selection and a document range containing
the table are separate owners. Clearing a rectangle is one history transaction;
after acceptance, stale field drafts are reset so delayed input cannot restore
cleared contents.

Cell copies use source-preserving cell serialization. Whole-table copies retain
caption metadata. Row/column identity retains surviving cell source, formatting
and field keys during supported structural operations. Empty targets reserve a
small stable width; guides do not change dimensions. Clicking text retains native
caret placement; blank cell space forwards focus to its field. Caption editing is
on paper, and an empty caption does not create a command until edited.

The table reader and row/column operations live in `latexTableAuthoring.ts`;
the translator's table sections build the node from them. Grids are `tabular`,
`tabular*`, `tabularx`, `tabulary`, `longtable`, `xltabular` and the supertabular
forms. `latexTableWrapper` accepts the source around a grid only when it places,
centers, scales, sizes or spaces it (floats, `center`, `\resizebox`,
`\scalebox`, `adjustbox`, `threeparttable` with its notes, size groups, length
and `\arraystretch` declarations, local register assignments) in any order;
anything else keeps the float compositional. The wrapper is never rewritten.

`latexTableColumns` expands `*{n}{…}` and preamble `\newcolumntype` letters and
maps each column back to the written token; such columns are `derived`, so
column alignment and count changes are refused for them. siunitx, dcolumn and
tabulary letters are known; any other letter is one column with its brace
groups. `latexTableRowTerminator` reads `\\`, `\\*`, `\tabularnewline` and the
star and spacing option as one row end, as TeX does: across spaces, one line
end and comment lines, never across a blank line. `latexTableRowPrefix` reads
rules (with their written width and, for `\hhline`, the columns covered),
booktabs spacing, vertical-space `\noalign` and row colors before a row; any
other `\noalign` makes the table raw. Both the projection and the structural
operations use them, so a new row starts after the old row's option and
comment. `latexTableSplit` is the one cell and row splitter: groups, maths,
nested environments, comments and `\verb`/`\Verb`/`\lstinline` never split,
and a table with an unclosed literal stays raw. A rule through part of a merged
cell, or a column spec that makes `\\` a line break inside a cell (such as
`>{\raggedright}` without `\arraybackslash`), keeps the table raw.

A cell the one-line field cannot hold (a comment inside the text, an unknown
command, a nested environment, a short row's missing cells) opens locked:
`sourceMeta.lockedCells` holds its exact source, its range is null, the view
renders it with the read-only prose preview, Tab and clearing skip it, and
serialization refuses a changed value. One such cell no longer makes the table
raw; literal code always opens locked. Row and column controls on an imported
grid apply `editLatexTable` source patches; the attribute path (canonical body)
remains for grids Visual wrote. After a row or column change `editLatexTable`
reads the result again and refuses it unless TeX would see the intended grid,
and it refuses color, merge and moves that would change a locked cell. Spanned
tables carry a digest of their source and structural attributes, so an
unchanged table serializes to its original bytes. Insert-before uses the real
index, and Tab past the last cell adds a row through the same path. A table
that is not one of the document's blocks takes the file's line endings when
inserted; a changed table block keeps the line endings of the block it replaces.
siunitx `S` cells refuse a value whose number siunitx cannot parse.

The table adapter supports these column types, multicolumn cells with any
single-column format, multirow with its options, width and negative counts,
named xcolor mixes and common rules. Logical slots map
to owner cells; covered slots are not rendered as competing editors. Navigation
skips them and selections expand to complete merged owners. Up and Down leave a
cell only from its first or last visual line (`endOfTextblock`, after the state
takes the caret the DOM already shows); `latexTableCellVertically` picks the
same column's next editable owner, and the caret lands nearest its x. Content edits patch
inner ranges. Generic structural serialization is refused when it would normalize
unsupported spans; source-owned operations provide supported rule/color,
merge/split and grid changes. Unsupported reorderings remain disabled.

Paragraph columns wrap to retained widths; mixed tabularx natural columns use
intrinsic width and leave the remaining width to X columns. Uniform generated X
columns retain equal widths. Fit content does not impose a page-percentage minimum
or text-length cap. Alignment follows inherited direction and retained column
modifiers. Header rules do not themselves make text bold. Captions retain order
and independent wrapping; no caption means no empty caption field. Common
booktabs dimensions are approximated in CSS. TeX float placement and custom
caption code require the PDF.

`latexLongTable.ts` separates first/repeated headers, footers and body ranges.
It can create bounded virtual rows from literal required-argument macros whose
definition directly contains cells/row terminators. Cell edits inside a generated
row materialize that call only; other calls and definitions retain source.
Imported generated grids disable structural row/column operations. Recursive row
macros and advanced column dialects remain unsupported.

Continuation bands are read-only rendered rows outside the editable body, with
shared prose/math presentation, rules and inherited font. Measurements reserve
their space before a row break. Body rows keep one editable owner; `endlastfoot`
is preferred with `endfoot` fallback. Supported repeated-header authoring copies
rows rather than establishing one shared editable field. Exact TeX row/page breaks
and continuation definitions remain Source/PDF-owned.

Table guides use noninteractive SVG geometry to fill missing rule segments,
subtracting actual borders and merging duplicates. Bounded observers handle
resize and transformed page stages without observing their own paint. This must
not alter dimensions or printed output. There is no cell-slot marker over every
ordinary table cell.

### Statements, abstract and structured containers

Known theorem, lemma, proposition, corollary, claim, definition, example,
remark/remarks and proof environments can contain supported prose, references,
formatting, inline/display math and nested blocks. Body edits retain opening/end
commands, literal optional title, labels and unchanged equations. Abstract uses
the same structured body path.

`latexEnvironmentDeclarations.ts` recognizes top-level, unconditional literal
`newtheorem`, `newmdtheoremenv`, `spnewtheorem`, thmtools `declaretheorem`
(name/title, style, sibling/numberlike, numberwithin/parent, numbered=no)
forms, starred forms, shared counters, section/chapter scope and
standard plain/definition/remark styles. Custom `newtheoremstyle` and
`declaretheoremstyle` styles map to the closest standard style by body/head font;
ntheorem styles map to plain. A title from a literal macro (`\lemmaname`) resolves.
Numbering within or sharing another counter (`subsection`, `equation`) keeps the
statement editable with no inferred number. Unknown counter setup suppresses
inferred numbers. `newtcbtheorem` environments take required title and label
arguments the statement container does not edit, so they stay source. The type menu offers available declarations and the current environment;
it is not environment/package management. Labels remain source nodes hidden on
paper and editable through their bounded control.

Standard statement headings run into the first editable paragraph at the local
inline start. Optional notes are upright; proof's optional argument replaces its
heading. Spacing follows the supported class/amsthm profile. The standard proof
square is generated presentation at the final inline end or after a final
block; custom QED/proof definitions disable that inference. It is not copied or
saved as an editor node. Titles can retain supported inline references.

Literal zero-argument quote wrappers with a supported prefix reuse structured
body editing while retaining their declaration/names. Dynamic definitions,
argument-heavy wrappers, custom theorem styles and unsupported title syntax
remain exact source. Root macro/environment setup must be carried into nested
projection and validation; accepting a wrapper does not prove every child or
property edit is supported.

Environments with no rule of their own use `latexEnvironmentContainers.ts`. When
neither a classifier nor a rich preview claims a block, an environment opens as a
`latexScientific` node with layout `{ kind: "environment" }`. When the preamble
declares the environment (`[n][default]`, an xparse `m`/`o`/`O{}` spec,
tcolorbox and mdframed forms), exactly those arguments are bound, across spaces,
one line break and comments as TeX reads them. A mandatory argument without
braces, an empty line before an argument, or an xparse optional after a space
keeps the block as source. Without a declaration, the `\begin` line keeps its
balanced arguments, plus a `[…]` starting the next line; braces on later lines
are never bound. The layout records the wrapper's lengths and argument label,
which body edits never change. The `\end` line is protected source too. The body
is projected recursively and patched through `patchEnvironmentContainer`, so
edits are narrow and only inside the body. The container is refused, leaving exact source
for that environment only, for: names owned by other adapters (lists, Beamer,
statements, floats, math, literal and drawing environments, and exam's lists); a body with
top-level `&`, `^`, `_`, `#`, a row ending (`\\`, `\cr`), a stray `\end`,
unbalanced braces or explicit groups, a conditional (any `\if…`, `\fi`) that could
hide the real `\end`, or commands that change how TeX reads characters and lines
(catcodes, `\obeylines`, `\everypar`); a preamble definition that is not a plain wrapper (verbatim,
`\BODY` or an xparse `b`, boxes, conditionals, catcodes, character handling such
as `\obeylines`, math or nested owned environments, classified once every
definition in the preamble is read, so order does not matter); and a body with no
editable block. Definitions with options before the name (`\newtcblisting[…]`)
and `\Newassociation`, whose first name is the document's environment, are read
at their real name positions.

Solutions are containers marked `solution`: exam's `solution`, `solutionorbox`,
`solutionorlines`, `solutionordottedlines` and `solutionorgrid` (with their
space argument kept exact), and `answer`, `answers`, `solution`, `solutions`,
`sol`, `soln` and `ans`, declared by a package, a plain definition or not at
all. The box is muted
(`hidden`) when the class options or the answer settings in force where it
stands say answers are not printed (`latexExamBody.ts` applies body settings in
source order, each to the end of its group; one inside a condition, a group or a
used definition leaves answers unknown, and then nothing is muted), or when the name is set aside for another place
(`\excludecomment`, `\Newassociation`). Their bodies edit like any container.

Block-level switches (`latexBlockSwitches.ts`) are runs of known declarations,
skips, spacing and counter commands with their exact argument count. Inside a
paragraph, counter commands are inline source pieces. A counter changed anywhere
in the body other than a list's own leaves contents numbers out after it, and a
section, equation, figure or table counter stepped in the body leaves those
numbers out. A run at block level
becomes a `latexRichPreview` of kind `switch` that serializes its raw source.
Commands that print nothing (`\linenumbers`, `\FloatBarrier`, break hints,
`\selectlanguage`, `\hypersetup`, `\nocite`, `\definecolor`, `\pdfbookmark`,
`\frontmatter`/`\mainmatter`/`\backmatter`) are in its table, and a switch-only
block may end in comments. `parseCommentEnvironment` folds a whole `comment`
environment into one switch piece when the `comment` or `verbatim` package is
loaded and the preamble neither includes, specializes nor redefines it.
`commentEnvironmentEnd` ends the block at the end of the line holding the first
`\end{comment}` anywhere when only `verbatim` is loaded (the package discards the rest of that line), and otherwise at a close on a line of its own, comment.sty's rule
and the later of the two readings.
In front of content that would otherwise be raw, the run is split off and the
rest projects on its own. An empty group `{}` ending a command name belongs to
the switch. A command with an optional argument (and `\linenumbers`'s star) reads its
next token as `\@ifnextchar` does, with `latexSpacesEnd`; an option it cannot bound leaves
the run unknown. When typed text right after a switch would become that star or option,
the planner writes `{}` at the switch's end so the text stays prose, and the switch and
paragraph are then read again together (never the single-block update), so the gap and
comment lines between them stay out of the paragraph's range; any other change to
where the switch ends is refused. `\vskip`/`\hskip` glue is read whole, `plus` and `minus` parts
included, across comments and one line break and in either case; a keyword TeX would keep
reading leaves the block as source. An edit to the block after a switch is
refused when the switch would no longer end where it did. A declaration-led block that would make the rest of the
document source keeps its switch as a piece too, so the blocks after it stay open
until the command that really changes syntax. A style declaration that runs from its
block to `\end{document}`, or to the end of a container body, over a `\maketitle`
or a sectioning command is kept as a switch piece as well (container edits read
the body back as a top level) instead of one declaration group over the whole paper, so
the title and headings after it project on their own, unstyled. A shape
declaration (`\itshape`, `\slshape`, `\upshape`) keeps its group: unstyled text
around `\emph` would show the emphasis inverted. A size is shown only where its
scope is provable: a size environment, a declaration running to the end of the
document or group, or a size switch that opens a container body with no later
size command in it. A declaration group that a later paragraph in its scope,
after a blank line or an explicit `\par`, declares again (`\centering` …
`\raggedright`, `\small` … `\normalsize`) is not formed: the leading run stays a switch and the text after it is shown unstyled,
since what applies past the second declaration is not shown reliably.

`latexProtectedSourceKept` replaces the old multiset check on raw pieces. Raw
blocks, switches and spacing nodes are pieces keyed by their bytes; containers
and declaration groups (`contentGroup`) are wrappers keyed by the source around
their body, never by parser ids. Each level compares one ordered sequence of
pieces and wrappers, with the path of ordinary nodes above each, so nothing is
added, repeated, reordered or re-nested. A wrapper may disappear only whole, and
only when every other node at its level is unchanged; that refuses a selection
that crosses a wrapper line while keeping or joining what it held. With the
sequence unchanged, one change stays inside one wrapper body or outside them
all, and no ordinary node may move from one side of a piece to the other.
Quotes, layouts, alignment environments, statements and slides are not wrappers
here, but no edit may join text across their edge either: when the changed
blocks (after the common leading and trailing blocks) begin inside one of them
and end in another, or outside, and something is left in their place, the edit
is refused. Wrapping, lifting or moving whole paragraphs and deleting a whole
box still pass.

### Columns, panels and boxes

Balanced formatting groups, literal local typography/colors, paragraph boxes and
supported floats can own editable bodies recursively. Their adapters retain
wrappers and owned argument ranges. A grid-only adapter refuses unowned surrounding
content; an enclosing edit cannot implicitly discard an opaque child.
Literal one-argument heading macros with only supported typography, spacing and a
rule can edit their call argument without rewriting the definition. Conditional,
recursive, executable and unsupported argument forms remain Source-owned.

Standard two-column class options and one/two-column transitions establish source
regions; a supported optional full-width title stays outside the columns. The
planner flows the first column, second column, then next sheet. `multicols`
retains a separate balanced indivisible region. These are different models;
transition/page-break gaps remain documented below.

`latexPageLayouts.ts` interprets bounded literal counts, widths, fixed heights and
inner/outer alignment for minipages/multicols. Layout bodies reuse structured
containers rather than acquiring statement counters or a separate saver. A
minipage row retains `hfill`, explicit `hspace`, whitespace or comment joins;
a blank source line prevents grouping. Width/alignment belong on the outer
node-view flex item, avoiding a second percentage width inside it. CSS supports
literal gaps and root-preamble column separation/rules; structural dimensions
outside that bounded interpretation stay in Source.

`noindent` retains a paragraph attribute. Paragraph terminators do not create
spurious empty lines, while isolated empty paragraphs remain editable.
Supported skip commands have bounded presentation. Root `vfill` consumes remaining
printable space before the next authored break without rewriting source.
A paragraph-boundary `columnbreak` and an inline break are distinct: inline
breaks preserve paragraph continuity and measure a widget after the containing
line. The `[4]` form follows that distinction; a source newline alone is not a
paragraph boundary. Final TeX splitting, float behavior and output routines remain
approximate.

Attributed inline color/frame wrappers preserve their expressions. Supported
`tcolorbox` upper/lower regions keep native children and the `tcblower` separator.
Literal title/frame/background/title colors, breakability and bounded corner,
shadow, dashed or west-border styles can be read. Mounted box appearance tools
edit supported background, border, corners, padding and breakability; Title focuses
or adds the supported title field. `tcblisting` with listings reuses the literal
code field. Unsupported options retain exact-source fallback. Breakable boxes
keep one editable body and allow supported paragraph-line pagination; CSS
continuation frames are an approximation.

### Beamer frames, overlays and posters

`latexBeamer.ts` owns Beamer. `latexBeamerSetup` reads the class, the
`aspectratio` or `beamerposter` options, the `t` class option, the title-page
fields and plain frame wrappers from the preamble; it is part of
`LatexVisualSetup` as `setup.beamer`. `isLatexFrameEnvironment(name, setup)` is
the one test for a frame; a later project-wide macro pass can add wrapper names
through `latexBeamerSetup(preamble, extraFrames)`. Only a wrapper whose whole
definition is `\begin{frame}<…>[…]{#k}{#j}` … `\end{frame}` qualifies.

A frame, block, column row, column, note and overlay environment each become a
`latexScientific` node with a `slide*` layout and slots: titles, one body,
child containers and fixed pieces. Titles are one paragraph each and patch
through the ordinary inline patcher on their exact argument range. Bodies are
re-projected and patched through `applyLatexVisualDocumentChange` on their own
range, so every nested rule (raw blocks, lists, code) applies unchanged. Fixed
slots (`\separatorcolumn`, a frame's own options) must be byte-identical, and a
container whose re-parse gives another environment or layout is refused. The
four hooks into `latexVisualDocument.ts` are the classifier, the layout patcher,
`nextBlockEnd` for `\frame{…}` and `\note{…}`, and inline parsing.

Locked pieces are `latexRichPreview` nodes with `kind: "beamer"` and a role:
`pause`, `setup`, `titlepage`, `contents`, or `text` for an unreadable title.
They serialize back to `raw`, and the retention check in
`applyLatexVisualDocumentChange` refuses a change that drops one, as it does for
raw blocks. A block made only of set-up commands (themes, templates, `\mode`,
counters, `\vspace`) becomes one piece, so it no longer turns into a raw block
or a rest-of-document fallback.

Inline, `\alert`, `\structure`, overlay wrappers and style commands with an
overlay specification are the `latexBeamer` mark with the exact opening as
`prefix`; they share the colour-wrapper paths for parsing, editing scopes and
source units. `\pause`, `\onslide<…>` switches, `\alt` and `\temporal` are
`beamer-overlay` inline atoms that serialize their raw source. `\item<…>` keeps
its specification in the item opening. The `\onslide` modifier and every
specification are read past spaces, one line end and comments
(`latexSpacesEnd` in `latexSourceSyntax.ts`, shared with skip glue), never past
a blank line. A wrapper that starts where an equal one ends gets `run: 1`, so the
editor does not join the two marks; each run is its own lock.

A container's mode check and lock read its whole opening without title text
(`openingSource`): a block's specification before or after its title, and the
specification a frame wrapper's definition gives (`LatexFrameWrapper.spec`).
Each column of a row is checked too; one the mode may not print is a fixed
piece. `latexBeamerLocksRetained` compares the ordered locks, refuses a whole
block moved across one, and refuses an edit whose removed text comes back
between another pair of locks, which is how an atom moved past text shows.

`LatexSlideView.tsx` renders the cards, titles in the section heading size,
column rows, blocks, notes and pieces; `latexSlides.css` holds the print
colours with one accent for `\alert` and block titles. The minimum height
comes from CSS `aspect-ratio`, which grows with content. Slides are
indivisible in the page planner. `LatexSlideCaret` moves the caret through gaps
inside a slide to the nearest text, so the only gap stop is between frames.
No TeX runs; `\titlepage` and `\tableofcontents` render from the preamble
fields and the live headings.
`setup.beamer.statements` lists the statement environments the class
declares (only `proof` with `notheorems`, none with `noamsthm`);
`ensureScientificEnvironmentDeclarations` skips them, so inserting another one
adds its declaration. A `beamerposter` card is landscape A0 unless the package
options say `orientation=portrait` or give `size=custom` with both sides.

Known limits: `\begin{itemize}[<+->]` and other list-level overlay defaults,
custom macros defined in the deck body, `\againframe` targets and frame
`[label=…]` cross-references stay as raw or locked source.

### Literal text and algorithms

Inline `verb`, `lstinline` and `mintinline` are one command atom. Their bounds
follow TeX: spaces may precede the delimiter, options and language; a braced
`\lstinline` ends at the first `}` (an inner `{` is literal), a braced `\mintinline`
is balanced, and `\verb{…{` uses `{` as an ordinary delimiter. Structure/comment/
package scans, including the shared lexer in `scient-document`, skip their payload;
`latexUncertainLiterals` reports inline code with no end, and label renaming and
project loading then refuse. Inline `lstinline`/`mintinline` whose escapes are
active (local options or the document's settings, read as for blocks below) is a
locked atom: shown as code, its field read-only, its source guarded like a source
piece. Edits retain the command, options and language and
keep the delimiter. Choosing an unused delimiter happens only in running text
(`inlineLatexLiteralOutsideArguments`): inside a command argument `\verb` and a
changed delimiter are not safe, so the edit is refused. A braced `\lstinline` never
gains a `}`. Multiline input cannot become inline literal source. `verbatim(*)`,
fancyvrb `Verbatim(*)`, `lstlisting` and `minted` retain exact body, option and
language ranges. TeX ends each of them at the first `\end{env}` anywhere in a line,
so a block whose closing does not stand alone on its line opens as source. Only
minted reads options from the next line; for `lstlisting` and `Verbatim` that
bracket is printed code. `latexLiteralBlockState` draws a block locked (`codeLocked`:
shown, body read-only, a changed body refused) when TeX still reads commands in it
(escape characters, `escapeinside`, `mathescape`, `texcl`, `commandchars`, `codes`,
`moredelim` and similar, from local options, a style resolved through
`\lstdefinestyle`, top-level `\lstset`/`\fvset`/`\setminted` defaults, or minted's
`\setminted[language]` for the block's language; a setting in the document body counts
for code after it, and for all code when the reader cannot find the code's place; an
unresolved style or an unread setting counts as active), and keeps it as source when only
some lines print (`firstline`, `lastline`, `linerange`, also when written where Visual
does not read settings). Body changes are spliced line by line
in LF space and mapped back, so every untouched line keeps its own ending and a new
line copies a neighbour's; when one publication holds several edits, the lines between
them are matched so each kept line keeps its ending, and a match that differs from the
start and from the end is refused. Body text containing the closing is refused, an empty
body gains its first line before the closing, and the saved block must read back
as exactly the written body. Caption fields use
the existing inline mapper; a caption it cannot map stays visible as source and
locked, and the code remains editable. A `listing` float holding one `minted`
block projects as that block with the float's caption and label, numbered by its
own counter and labelled by the float (minted's own options carry no caption or
label). `\inputminted`, `\lstinputlisting`, `\verbatiminput` and `\VerbatimInput`
are locked file references; an `\lstinputlisting` caption and label number with
`lstlisting`, and options that cannot be read mark listing numbering unreliable.
A complete literal block or algorithm on the clipboard is written as its source.

Listing presentation combines supported root `lstset` with local options:
language, simple captions/labels, common font/style/color settings, line-number
placement/start/step, blank-line numbering, tab width, supported frames, wrapping,
string-space visibility and caption position. Unknown options, named styles
and escapes remain in source and are not evaluated; the listing then renders
with the modelled options only, never as raw source. Numbering is the bounded
Visual listing sequence rather than an arbitrary custom counter. fancyvrb and
minted options map line numbers, frames, font size, first/step number, tab width
and wrapping; Pygments styles and other options are approximated and stay in source.
The native textarea owns input and selection. A noninteractive CodeMirror/Lezer
backdrop paints supported syntax and separate numbers; language-load failure
leaves plain editable code. This adds no competing editor/session authority.

`latexAlgorithm.ts` reads three dialects into one row model: algpseudocode
(`\State`, `\Procedure`/`\Function`, inline `\Call`, and the usual preamble
`\Input`/`\Output` as unnumbered rows), uppercase algorithmic
(`\STATE`, `\IF`, `\COMMENT`, inline `\AND`/`\TO`…) and algorithm2e (`\KwData`,
`\SetKwInOut`, `\SetKwFunction`, `\SetKwProg` function/procedure blocks, brace
blocks `\For`/`\While`/`\If`/`\uIf`/`\eIf`/`\ElseIf`/`\Else`/`\Repeat`, one-line
`\lIf`/`\lFor`… forms, `\tcp`/`\tcc`, `\;`, `\LinesNumbered`). An unended `\u…`
chain or program closes with a hidden row so indentation stays computable. Row
scans skip inline literal code, and an inline literal without an end makes the
algorithm source. `end` rows follow `noend`, `vlined`, `\SetAlgoNoEnd`,
`\SetAlgoVlined`, `\SetAlgoLined` and `\SetAlgoNoLine` (package options travel on
the node as `layout.packageOptions`); a starred side comment is its own statement
only when semicolons print; `\tcc` comments show `/* */`. A `\SetKwProg` program
row shows its keyword and punctuation, and its end row shows the declared end text. Each row keeps the source ranges of its
text and comment. Dialect keywords, and text the inline mapper cannot edit
exactly, become locked atoms that show their keyword and serialize their source;
the rest of the row stays editable. A caption and label may precede or follow
the steps. Edited text patches only its own range; a row's `to` stops before a
trailing `%` comment, and an added comment is inserted at the row's end. A row
whose locked pieces no longer match is refused, never regenerated. Steps
operations give each row a hidden `source` identity (its range plus a hash of the
whole block source), so a save maps rows exactly, even duplicates; identities from
an earlier version match nothing and the save falls back to content alignment,
which refuses when start-first and end-first alignment disagree or when one span
both removes and adds rows. Removed rows take only their own line and line ending
(a trailing comment stays in place), added rows go after the previous kept line or
before the next in its indentation, moves exchange whole lines, and a Steps command
change (such as unwrap) rewrites only the row's wrapper, keeping its text, comments and
spacing byte for byte (refused when the text also changed or the wrapper is unusual). New uppercase rows are written
in uppercase, and Insert hides `Statex` there. Procedure/EndProcedure and
Function/EndFunction pair like other blocks. algorithm2e rows are pieces of brace structure: Visual edits their
text but refuses row additions, removals and numbering changes, hides Steps and
consumes Enter and joining keys. The mounted Steps menu also inserts supported step kinds or
balanced condition/loop blocks, wraps selected steps, adds comments or Else/Else
if branches, and moves/deletes complete supported structures. Paired ends and
branch boundaries move as editing units rather than separate loose lines; an
empty structural-line deletion can unwrap its pair while retaining enclosed
content. Appearance controls line numbers and floating placement, with Caption
and Label when applicable. These operations pass through
`latexAlgorithmEditing.ts`, `latexAlgorithmCommands.ts` and the ordinary source
guard; invalid structure is refused. Standard font declarations and supported
spacing are retained.
Unsupported pseudocode remains exact source. Algorithms with TikZ overlays can
use a compiled read-only preview of the complete float so minipage/brace layout
is retained; that execution follows the same explicit admission boundary as
other drawing previews. TeX owns float placement.

### Generated loops

There are two distinct adapters. `latexDocumentLoops.ts` recognizes one bounded
literal document-level count loop with a preamble-declared register, literal
bounds and increment by one. It can expand supported zero-argument paragraph
macros and literal counter reads. It rejects nested/dynamic forms and register
uses outside the expansion. Iterations are limited to 100, with separate source
and expansion budgets.

The virtual projection contains ordinary blocks and maps back to the loop's
physical range. An unchanged expansion collapses to the original loop. Editing
it can materialize ordinary source through the existing history path; matching
the original text can restore it within that session. The document-level
materialization result drives the notice that the loop is now ordinary LaTeX.

`expandColorBoxLoop` recognizes a different bounded newcount/advance/ifnum form
inside a box. It also keeps an unchanged loop and materializes an edited body,
but **does not provide the same notice or whole-document later-register guard**.
October 2026 model evidence shows it can remove a declaration still used after the
box. Do not document that conversion as universally safe or announced in the
footer. Exact byte restoration through a mounted typing/undo lifecycle needs its
own qualification; the generic existence of document history is not that proof.

### Figures and resources

Figure selection lists project images and allows PNG/JPEG import. Paste/drop of
one PNG/JPEG uses an upload bookmark and the root-relative `assets` destination,
with a 20 MB limit. The original selection is mapped while upload runs.
Choosing a local file in the insertion dialog creates only a preview candidate;
upload starts when Insert is confirmed. Existing
uploaded assets can remain after a later stale-insertion refusal.

Simple figure and table captions accept `\caption[Short]{Long}`: the shared
`commandFullRange` reads the first live caption command with balanced optional
and required arguments, the caption field edits the long argument, and removing
a caption removes the whole command. A live caption or label that cannot be read
refuses an edit that would add another. Figure width, placement, alignment,
star and label add/remove are spliced by `spliceFigureAppearance`; any other
structural figure change rebuilds only when the rebuild reproduces the original
figure byte for byte, otherwise it is refused. List-of-figures and list-of-tables
entries use the short caption. A figure caption that the plain-field reader
refuses is read with `editableTableCell(…, true)`: maths, references, citations
and formatting become a rich caption (`sourceMeta.captionRich`) edited with
`LatexInlineField` and written by `fieldPatch`, so only the typed bytes change.
A caption neither reader accepts is locked (`LatexProsePreview`) while the image
and label stay editable. A label inside the caption command is left out of the
residual check (`sourceMeta.labelInCaption`) and a rename through the figure's
attributes is refused; `renameLatexLabel` edits it in source. Comments are removed
from the residual before it must be empty, so a `%` after `\includegraphics`
no longer refuses the figure. Table captions of that kind still show their source
text and stay locked. `wrapfigure` and `marginfigure` are not read by the figure
parser (their placement arguments differ from `figure`) and stay source. `\caption*`,
`\captionof` and `\subcaption` are not yet recognized by those parsers.

Visual resolves images from the root directory and supported graphics search
paths/options. Literal boxed artwork/subfigures can project `fbox`, fixed-height
`parbox`, zero-width height rules, `rotatebox` and `includegraphics`, including a
bounded one-argument preamble macro of that shape. This is recognition, not macro
execution. Individual text/caption/label/path ranges can be edited without
rewriting wrappers, dimensions, rotation or separators. Structural layout changes
and unsupported artwork retain Source fallback.

Cropped images use supported physical-resolution trim/clip constraints. Rotated
bounds are measured without resize feedback from the transformed stage.
Figure/subfigure references derive standard bounded counters only when their
setup is known. Labels follow captions to bind the counter; `ref` can use the
full panel reference and `subref` the panel letter. Target navigation highlights
the panel/figure without selecting its text. Unsupported captions/counters and
TeX float placement require the compiled PDF.

### References, links, notes and bibliography

The live target index separates citation keys, reference labels and hyperlink
destinations. Duplicate targets are suppressed rather than guessed; unresolved
imported keys remain visible. Cross-reference insertion offers bounded default,
number and page-number forms. Citation selection can contain multiple keys;
package-specific natbib/biblatex forms are offered only for detected setup.
Changing keys retains the existing command and optional notes. This does not
provide project-wide key renaming.

`href`, supported hyperlink/hypertarget and optional-label hyperref retain their
argument structure. `latexDocumentLinkColors` also reports hyperref's default
frames (`linkbordercolor`, `urlbordercolor`, `citebordercolor`) when hyperref
is loaded without `colorlinks`, `hidelinks` or a zero `pdfborder`. Options are
split brace-aware and applied in order; `draft`, `final`, `allcolors`,
`allbordercolors` and three-number `pdfborder` are read, and any other unknown
option gives no frame and no colour. Link buttons carry `data-link` (`url` or
`internal`); they, resolved references and citation buttons draw the frame as a
1px outline. The Link dialog writes `\url{u}` when the text equals the address
and the address has no `\{}` or space, so the url package (or hyperref, which
provides it) is enough. `#` and `%` are allowed only where `\url` is in ordinary
text (`latexUrlAddressFits`: no marks, only paragraph, list and quote
ancestors), where the shared lexer reads a top-level `\url` argument as literal
(`latexVerbatimArgumentEnd`). A label with formatting becomes the `\href` text. Plain link fields can be edited in the footer; formatted
labels use the supported read-only/source path rather than being flattened into
plain text. Navigation shares temporary highlighting and does not add source or
history. Same-file heading-label rename plans can update known reference
arguments while preserving comments/literal source; included files and dynamic
references remain outside that operation.

Footnote markers use live estimated counters; generated bands appear at the
containing page/column foot. Marker and note navigate to one another and share
supported inline body editing. The editor is kept within visible paper/pane
bounds for zoom, RTL and narrow Split panes. The focused block releases
containment so its field remains reachable. Enter/Tab/Escape or outside interaction
finishes that editor. Custom counters suppress inferred numbers; minipage-specific
numbering/placement and oversized multi-page note splitting are not complete.
Bands never enter source or history.
`latexNoteSource.ts` reads `\footnote[n]{…}`, `\footnotemark[n]`,
`\footnotemark{}`, `\footnotetext[n]{…}` and `\marginpar[…]{…}` as inline
command atoms. A numbered footnote uses the footnote editor; its source writer
patches only the text after `[n]`. Any optional value leaves the counter
unstepped; a plain integer shows as printed and other values show no number.
Marks, separate note texts and margin notes keep their raw source whole; their
raw and marks join the raw-block retention check (`lockedInlineSources`), so
deletion and formatting that would drop or change one are refused, while a cut,
paste or drag carries one whole (see the clipboard passage above),
and `renameLatexLabel` refuses a rename inside one or inside a title-block
declaration. Note previews and locked front matter strip comments with
`latexDisplayWithoutComments`.

Document > References opens the adjacent panel, or a right-edge overlay on narrow
panes. Citation footer actions can open that panel at a key; insertion pickers
remain separate and retain their caret snapshots. The panel works with explicitly
linked bibliography files and manual `thebibliography`, not an unrestricted
workspace bibliography discovery service. It reads at most 24 linked files and
bounds search results.

A manual `thebibliography` reads entries on a comment-masked copy, so comments
around entries keep it drawn. Each entry with inline content its field can hold
(`latexInlineFieldContent`) is a `LatexInlineField`; `bibliographyEntrySource`
patches only the entry's text between its `\bibitem` and its trailing spacing or
comment lines. An entry with a comment in its text is locked.

`latexBibliographyModel` owns balanced entry ranges and single-entry rebase.
Untouched entries, unknown fields/string records and supported formatted manual
bodies keep their source. Existing keys remain fixed in the panel, advanced source
must retain that key, and removal confirms citation impact. Unsupported manual
markup stays exact source. Entry drafts remain bound to original document/path;
removing that target refuses saving instead of choosing another bibliography.

References and standalone `.bib` Source lease the same file session, including
revision/departure guards and save notices. An unrelated entry change can be
rebased; a changed submitted entry is refused. Success is reported only when the
confirmed session baseline contains the submitted key/text (with line endings
normalized), or confirms its removal. A clean lane alone is insufficient.
Duplicate submitted keys are refused. Failed/refused/superseded writes retain the
form. `.bib` and reference forms have session-local drafts but no general
startup bibliography draft-recovery offer. The shared registry still journals
exact publication intents for non-Markdown files, including `.tex` and `.bib`,
before transport admission and retains them until acknowledgement is known. That
publication journal does not checkpoint every newer ordinary draft or unfinished
reference form.

For external BibTeX, successful build evidence can contain a bounded generated
`.bbl` presentation, up to 1 MB. The client parses ordinary bibliography entries
without executing helper definitions. `linkedBibliographyItems` uses printed
entries when they cover the cited keys and their labels are unambiguous.
Otherwise it can preview unique linked entries using a limited set of ordering
rules, with key labels for unknown styles. When current evidence is absent,
project Visual can read a root-adjacent `.bbl` as a last-compiled fallback.
Neither path proves the PDF is current. The References panel edits the linked sources.
An empty external list shows “No bibliography entries yet.”

### Title, settings and generated document blocks

Title, authors and date are editable on paper where their source is supported.
Document > Title & authors focuses them if a title block exists; otherwise Add a
title explicitly creates/restores the standard block without clearing effective
metadata. Editing metadata does not itself insert a title block, and there is no
paragraph-to-title command. Nothing undeclared is drawn: no date without `\date`,
and `\date{\today}` is a locked piece. Custom title formatting/pages remain
Source-owned. Adding a title creates only missing declarations, read with the same
parser, and is refused when one exists that it cannot read.

`latexTitleDeclarationList` collects every title-block declaration before
`\maketitle`. `frontMatterDeclarations` makes each one an entry of the title
node's `frontMatter`, in source order: titles, authors, dates, author-block lines,
and keyword lists or CCS concepts that stand among them (`ownPlace` fields after the
last title-block declaration keep their own block). An entry's identity is its
`index` among the document's own declarations; equal text never merges entries. A
declaration the fragment does not own (an Elsevier `frontmatter` read with the
preamble) has index -1 and is locked. The argument is drawn as `pieces`
(`latexFieldPieces.ts`): text fields alternate with locked pieces, with a field,
empty or not, between two locks and at either end, and each field is an exact run
of the argument. Locked pieces show their source, except these fixed prints: the
LaTeX logos by name, plain `\\` and (outside keyword lines) `\and` as a line
break, `\sep` in keyword lines as ", ", and an LNCS or svjour3 `\inst{…}` of
digits and commas as a superscript. A wrapper such as `\institution{…}` or
Elsevier's `city={…}` locks only its name and braces; a command with no text
argument is a switch shown as a locked piece.

`updateTitleMetadata` accepts exactly one changed entry, checks its name against
`latexTitleDeclarationList(source).all[index]` and patches only the changed field's
range (`latexFieldPiecesEdit`), to and from empty alike, so an entry never changes
kind. The node's `title`, `author` and `date` are strings only for a declaration
the source lacks: the view's add field writes it once, on blur, and the accepted
projection takes the block the source reads (`addedTitleBlock`), where it is an
entry. An empty `\date{}` entry keeps its field mounted and hidden, so Undo shows
its text again and leaving the field writes nothing. Field-to-source navigation
reads the entry index and piece (`latexFrontMatterPieceRange`).
`latexFrontMatterRegion` draws the block at the start of the declarations and
abstracts right before `\maketitle`, or earlier at the first declaration of the
non-prose run (past a teaser); Elsevier's `frontmatter` is anchored by the
environment, also while its body is written (`withFrontmatterBody`). Running heads,
`\preprint`, `\received` and `CCSXML` are small locked pieces; Beamer's `\subject`
prints nowhere. Keyword lines in their own place are patched by their pieces
(`latexKeywordPiecesSource`). `\title[Short]{Long}` patches only the long title,
and `\abstract{…}` is read like the `abstract` environment. A short form may fold
or carry comments; a blank line in it, or any declaration `latexDocumentCommand`
cannot read, is a `LatexLockedDeclaration` in the list: drawn as written at its
place in the preamble, never patched, and it suppresses the add field. So does a
declaration in a brace group or `\begingroup`; a brace after a command, option,
argument or parameter is a macro body and is not read (`opensGroup`).
`latexMaketitleCommand` reads `\maketitle`'s star and option past spaces, one line
end and comments; a suffix the class does not read makes the command source.
`endedMaketitles` writes `{}` where an edit after `\maketitle` or a contents list
would put a `*` or `[` that TeX attaches to it.

In the letter class, `visualSetup` reads `\address`, `\signature` and `\date`
from the preamble (`LatexLetterSetup`). `letter` is no longer an owned
environment: the generic container draws it with a `layout.letter` head (sender,
date, recipient as display text), and `\opening`, `\closing`, `\cc`, `\encl` and
`\ps` are block boundaries there and project as document commands whose plain
argument is edited in place; the closing carries the signature. Outside the
letter class these names are not read.

A plain `\printbibliography` projects as an external bibliography marked
`biblatex`. It can use the linked catalog for a preview but ignores a compiled
`thebibliography` list. With options it is a
hidden document command, like `\printindex`, `\printglossary`,
`\printglossaries`, `\printnoidxglossary` and `\printacronyms` and `\appendix`;
options of any shape keep their bytes or the command falls back to source.

Document settings reads supported current values, retains an opening source
snapshot and applies only changed fields. It exposes supported page, style,
language and related layout choices; Apply refuses a changed source snapshot.
Margin edits retain untouched sides. Introducing geometry is bounded to supported
standard-class context; incompatible custom-class changes require Source.
Standard article/report/book class switches retain their compatibility guard.
Settings source-boundary detection still has a comment/literal-marker gap;
recognition by the general profile does not prove this dialog parses every
preamble identically.

Literal title/author/date, page-numbering and appendix controls can occupy
zero-height source-preserved positions. Effective title declarations before
`maketitle`, including supported in-body declarations, feed the title block.
Report/book chapter and appendix structure supplies bounded heading decorations,
counters and generated contents/figure/table lists. Supported titlepage setup
uses a printable page and chapters start fresh sheets. Contents retain levels,
leaders, live titles and targets; explicit contents metadata retains its block.
Custom classes/counters, float queues and two-sided blank recto pages need TeX.

The Visual contents page map is the current browser plan. Compiled `pageref`
markers are separate revision-bound evidence. There is no general `.aux`
reconciliation of Visual numbers. Reliability gates suppress some unknown
counter setups, but separate Part view/projection logic remains; do not promote
estimated numbers to compiler truth.

## Selection, keyboard and source navigation

### Participant and menu ownership

`latexSelectionSession.ts` coordinates document prose, nested editors, MathLive,
native text fields and table rectangles. Commands act on the active participant.
Menu snapshots retain bookmarks/stored marks or guarded model/value identity;
parent expansion/shrink crosses participants without borrowing an unrelated
document caret. A click, input, changed document or window blur invalidates stale
restoration. Owned portaled menus/selects preserve selection; other focus choices
release it.

A click can move the browser caret before the editor receives `selectionchange`.
Before insertion, `latexWritingKeys.ts` checks the browser selection against the
focused editor. It accepts matching text positions and the start of an empty
text block so Undo restores the clicked caret. A coloured or boxed selection
cannot intercept a native insertion aimed at a collapsed caret or a different
block. Composition keeps its own selection.

Ctrl/Cmd+A expands from the innermost scope through parents, retaining distinct
owners even when their ranges coincide. Clicking/moving/typing resets that ladder.
Formatting entry follows authored outer-to-inner marks when the source projection
matches; otherwise it derives current mark runs. Leaving removes the active mark;
entry remains local to prose instead of escaping a math or table selection.
Formatting scopes are skipped during structural Tab traversal. Effective command
bindings come from the configurable keyboard catalog, not hard-coded menu hints.

Dragging within a cell/branch keeps local precision. Crossing an array boundary
selects the relevant rectangular cells or complete nested array; crossing a named
branch selects its owning fraction/script/bracket/label structure. Base and
script scope includes detached script atoms when the full base is selected.
Reversing into the original branch restores local selection. A plain click still
places the caret. Shift+Arrow uses the same owner normalization; vertical math
movement retains horizontal intent until horizontal movement/input/pointer resets
it. Boundary arrows can leave an array; Shift selects that array first.

A drag leaving nested math/table/source input transfers to one document range
including the starting/intervening objects. Returning can restore the inner
selector. Document-origin drags that cross objects use the same range rule.
The native-selection fence remains through release and the following click so
browser tracking cannot collapse the accepted range or open a newly selected
object. Table/model notifications preserve valid rectangular selection rather
than flattening it. Clearing math cells preserves dimensions; deleting an empty
cell can unwrap its nearest structure in native undo-aware order.

Document Undo/Redo that restores a formula resets the native MathLive model
silently before parsing, discarding stale cell/pointer state. An acknowledgement
of current source does not reset live input. Math/text mode navigation alone is
not a dirty source edit, but completed LaTeX command input still needs publication.

### Painting, caret and empty guides

Selection is a screen-only layer inside the zoom frame or active math wrapper,
using local coordinates derived from measured origin/scale. Scrolling and math
panning retain its attachment; clipping is native. Resize, selection, font,
image and relevant content changes request geometry. Measurements precede
presentation writes; unchanged styles are not rewritten. Active participants
control paint so inactive parents cannot paint behind a nested selection.

Document ranges measure visible leaf text, fields, math, cells, images and
artwork without overlapping wrapper fills. Generic atoms use node selection;
document scope uses AllSelection. Math measures ink/rules and excludes caret
sentinels, joining one outer-row fill while retaining separate cell rectangles.
Detached scripts join the base's coverage. Native math/browser text highlights
are suppressed where Scient owns paint; hidden measurement surfaces and controls
are excluded. Observer targets/listeners are released with the view.

Empty fields use stable gray corner guides from local draft emptiness, including
composition. Ordinary empty paragraphs and hover do not create guides. Math guides
resolve the innermost argument/cell from native model offsets; anonymous font
wrappers do not displace the authored slot. Empty cells retain larger hit targets
but compact painted guide/selection bounds. The current empty slot is not painted
twice; occupied guides yield to content selection. Zero-size baseline anchors and
local caret metrics keep entry from resizing the expression or translating its
caret. Guide margins scale with zoom. These are presentation invariants, not
new source tokens or history steps.

Active math and its containing paragraph release paint containment when needed;
inactive content retains it. MathLive shadow DOM/VBox selectors, internal atom
bounds and ProseMirror DOM-observer APIs are private library dependencies.
Their presence is a maintenance boundary, not proof of a leak or current latency.
An upgrade must qualify caret, guides, hit-testing, undo and serialization, rather
than only type-checking the adapter.

### Visual, Source and chat captures

In Split, Visual double-click can reveal the owning physical source without
replacing/blurring Visual; normal word selection happens first. Source double-click
can reveal the mapped Visual block without changing its editing selection.
Both directions require current published source/project spans and refuse stale
or ambiguous mappings. Outside Split, Visual double-click does not switch views.
Math's second-tap path supplies equivalent navigation when native double-click
is suppressed.

Supported field/cell/caption/title/footnote/literal offsets use authored slot
ranges. Paragraphs/headings use token maps; math can refine to a verified cell or
unique selected fragment. Repeated ambiguous grids retain a containing-block
mapping instead of guessing. Reveal waits for publication/layout, scrolls only
its target pane and highlights briefly. Source interactions cancel delayed
navigation guards. The shared Source surface stays mounted and uses Pierre
`setViewState` for verified selection to avoid focus/scroll side effects.

Chat quotation uses model-owned content/geometry, current source ownership and
draft identity. Nested math/cell quotes preserve selected content while anchoring
to their containing source block. Unpublished fields and stale models cannot
authorize a capture. Cross-file selections currently require separate quotes.
`FileCitation.latex` adds root/source-anchor identity; it is distinct from raw
UTF-16 `sourceSelection` captured by the shared Source citation actions.

In the original workspace, reopening a Visual quotation uses Split and validates
draft/hash/context before painting a range. A uniquely verified moved anchor can
be adopted; an unverified quote falls back to its recorded line with a notice.
Source quotes reopen Source, retaining a LaTeX root for included files. If the
conversation has moved to another workspace, citation navigation opens the original
file read-only with a notice instead of applying those Split/Source reveal options
to a different file. A focus handoff to the quote action can
retain it, while changed source requires a new capture. Source/PDF SyncTeX remains
a separate compiled navigation authority described in
[build and navigation](scient-latex.md). Source inspection does not establish
all of these cross-pane/browser interaction outcomes on this baseline.

## Paged paper and reading

### Measurement and page plan

One ProseMirror document owns content, selection and undo. The pager measures
natural content, computes a pure page/column plan, then applies presentation
decorations. Generated sheets, furniture, gaps, repeated table bands and footnote
bands are not source or competing editable models. Translated fragments retain
native text hit testing through `latexPagedGeometry.ts`.

`latexNaturalMeasurement.ts` excludes presentation gaps/bands and uses passive
math markup rather than allocating native fields. Suitable visible content can
be measured in place with zoom-normalized rectangles; offscreen, fragmented or
actively edited content can use detached copies. The native-caret paragraph is
not repeatedly revealed just to measure it. Math fonts precede initial planning;
formula/image/font completion invalidates affected measurements. Cached heights
and immutable-node measurements survive cancelled batches when still valid.

A measurement copy unwraps pagination spans around text and rejoins adjacent
text only when its document offsets are contiguous. Formula and command
elements keep their own boxes. The copy uses the block's untransformed width
on Chromium's 1/64 px grid. Measurement, placement and reading anchors use
the same fractional paper width for zoom, including A4. The page number
uses the same inset as a page jump, allowing one CSS pixel for scroll rounding.
This keeps the preceding sheet out of the count after a jump. In two columns and
on mirrored pages, consecutive lines with the same shift share a span so a
line boundary inside a word does not change its hyphenation.

On a cold pass, Visual reveals up to 16 adjacent paragraphs, display equations
and headings at levels 1–3 together. It measures them and restores
their visibility before yielding. The selection anchor stays out of that batch.
Blocks that need a copy still use one. For a live block, Visual uses its local
CSS border-box height if it agrees with the scaled rectangle within 1/8 pixel.
This stabilizes block heights far down a zoomed paper. Individual line positions
still use transformed rectangles and can vary slightly.

`latexPagedFlow.ts` reuses a plan only when the paper dimensions and every
measured unit are unchanged. Otherwise it places the units again using cached
measurements. A deletion at the end can move an earlier heading, change elastic
gaps or release space into a vertical fill. The planner checks its six
millisecond budget every 128 units. Presentation can still reuse decorations
where the geometry agrees.

Interword shrink published in a pass changes its paragraph's height only once it
applies, after the following origins are read from the DOM; `latexSpacingShift`
measures that change on the live paragraph and adds it to every later origin. Display skips can shrink
within a bounded allowance rather than scaling the formula. Global profile
changes invalidate measurements. Work yields in batches, rejects obsolete
generations, waits through composition and skips panes without usable geometry.

Paper dimensions are inches converted to CSS pixels at 96 per inch; typography
starts from TeX-point/source profile values. Supported class/package geometry,
font size, spacing, paragraph indents, headings, list options, table sizes and
literal local declarations feed CSS. Custom class code and executable package
behavior do not. Browser wrapping is not TeX paragraph optimization, glue,
hyphenation or float placement. Matching page counts on a fixture does not
establish pixel fidelity.

Content visibility keeps offscreen mounted blocks cheaper, with measured height
hints. Fragmented paragraphs, active fields, run-in heading pairs and bands remain
rendered where geometry/selection needs them. A revealed skipped block invalidates
the relevant suffix only when its natural size needs new layout; an unchanged
observed size does not restart pagination. Intrinsic-size reservations are numeric
heights, while visibility and ResizeObserver state track which reveals need work.
Block origins are read from one layout, and previously published spacer/flow
offsets within one CSS pixel of their new value are retained to let geometry
settle. ProseMirror widgets such as gaps and gap cursors do not recursively
schedule another pass when painted. Static natural measurements and style reads are batched
before presentation writes. ProseMirror's DOM observer is paused for owned
presentation-attribute writes so it does not redraw those decorations as foreign
mutations. The chunked live-block idle measurement is a non-paged fallback;
it deliberately stops while the paged-layout owner is active, because paging
uses its own natural-copy measurement. That guard is not evidence of a missing
paged recovery path.

### Pages, zoom, notes and running furniture

Reader page count/navigation uses the current Visual plan and sheet stride, not
last build markers. Current-page tracking reads at most once per animation frame.
The outline starts collapsed and contains document headings, not page thumbnails.
There is no ruler. Supported run-in paragraph/subparagraph headings, nested-list
spacing, contents number columns, abstracts and ordinary caption/rule sizes use
bounded standard-class approximations.

Footnote bands reserve space at their page/column foot, with a separator at the
inline start for the document direction. Unchanged bands keep their DOM.
Minipage semantics and oversized notes are not generally fragmented/reconciled.
Simple running headers/footers can show supported page/section tokens, first-page
style and odd/even fields outside the editor model. Custom executable page styles
remain compiler-owned.

Fit has a readability floor: when the fit scale would draw body text under
12 CSS pixels, the editor zooms to 12 pixels instead and passes a narrower
screen page (`LatexScreenPage`) to `LatexPagedPresentation` through its
`screenPage` option. Its width is the pane's, and the left and right margins
shrink first, down to two body-text widths, keeping their ratio. Fit still
measures the document's own paper; fixed zoom keeps it. A landscape sheet stays
turned only when the fit for the landscape canvas keeps the floor; otherwise the
editor passes a screen page (the paper's own one when portrait pages fit), the
presentation marks no sheet landscape, and the region is measured at its
natural height on a page of its own, upright at the page's width
(`--scient-latex-landscape-width`).
The screen page changes only drawing and paging, never source.

Visual shares reader zoom stepping, 25–500% manual range, fit-width calculation,
stable scrollbar gutter and navigation sidebar geometry with PDF. Fit uses a
40 CSS-pixel total page inset and the unscaled observed pane content width,
excluding borders/scrollbar. Initial fit measures before paint; hidden panes
retain their last useful dimensions. Explicit fit measures the current pane.
Observer-free compatibility measurement occurs after editor paint.

A numbered display uses the full line if its gutters are too narrow. Visual
shifts the formula left or places the number below it to avoid a collision.
In a multi-row display, a number can move below its row only when the next
row leaves room. Otherwise the formula clips at the number column until
editing starts. Removing numbering also clears those placement styles.

Overfull display math keeps its natural size and can extend into the margin;
the paper/frame clips horizontal ink so it cannot enlarge outer document scroll
geometry. Only an active formula gets a horizontal math viewport. Trackpad,
Shift+wheel and caret following share it; hidden native scrollbars and matching
padding preserve normal-flow geometry. Leaving releases active panning; keyboard
re-entry can restore its offset, while a new pointer target takes precedence.
Viewport state never enters source/history. Formula struts retain natural height
and guide space rather than imposing a fixed field height.

### Opening and reading continuity

For stable opening, `latexOpeningReady.ts` reveals the first screen once the
pane has width and the visible formula previews are drawn. It does not wait
for distant formulas. Empty previews use a text baseline so a pending inline
formula does not add extra space above an ordinary line. Tall or wide formulas
can still change line breaks and page counts as they arrive.
The separate settled signal waits for full loading, a
settled page plan, fonts, formula and image previews, and stable layout across
two more paints. Images still pending after five seconds get a retry placeholder.

The entire document remains mounted after progressive loading; reading does not
swap blocks for placeholder models. `latexProgressiveLoading.ts` begins around a
remembered reading block with an approximately 8,000-character JSON budget, then
adds slices above/below after animation frames. While the paper is covered,
browsers with idle callbacks give visible previews priority over the next
slice, with a 32 ms timeout. Once revealed, slices use the usual timer.
The time estimate and minimum
fraction of loaded content bound the number of slices. Loading transactions do
not enter source publication/history and editing remains disabled until the
full projection is installed. A key, `beforeinput`, paste or drop on the
document, or focus entering a nested field, installs every remaining block in one
loading transaction first, so the input lands instead of being refused (about
0.3 s once on 120 synthetic pages in a development build). A changed projection stops old loading before
adoption. Reference positions/counters account for the opening slice, then settle
against the full document.

`latexReadingPosition.ts` remembers up to 32 documents for the app session, using
a top-level block plus visual offset. Restoration follows progressive page
plans until layout settles. Wheel, pointer-down and key events on the scroll
container cancel restoration, as do explicit page and zoom commands. A later
layout also checks whether scrolling has moved away from the offset it set.
This keeps restoration from undoing a newer navigation or scrollbar drag.

The browser's own `overflow-anchor` is disabled. `latexReadingAnchor.ts` maps a
visible line/block anchor through transactions and compensates for resized
content above it, including formulas/fonts/images and prepended loading blocks.
Appends below do not require correction. Caret reveal establishes a new anchor;
zoom re-captures it. While typing on a single-column page with no earlier page
visible, Visual anchors the first visible line of the edited block on that page
when the block's first line on the page is in view. This keeps changes in equation
spacing from moving the writing line. A wheel scroll releases this anchor.
Shared visible-target hit testing accounts for margins and
column gutters. This resize anchor is distinct from remembered reopening position.

### Compiler page evidence

Matching successful build evidence can supply SyncTeX page anchors. The surface
requests `/api/scient/latex/synctex/pages` for the relevant artifact/source state
and aborts obsolete requests. The server derives real page count from the bounded
SyncTeX index, locates at most the first 2,000 page anchors and rejects an
unavailable batch rather than publishing partial query success. Results are
cached by build revision; the shared batch has its own bounded lifetime.

The project mapper places an anchor only when physical file revisions match the
build. Repeated inclusion can make an occurrence ambiguous and leave it without a
marker. Multiple pages may begin at one source line/block. Markers remain
zero-height compiled evidence; printed marker rules are hidden during Visual
paging. They never replace a newer browser page plan or authorize a source edit
from PDF coordinates. A SyncTeX page/point is not an exact layout rectangle,
column assignment or general compiler geometry map.

## Saving, preparation and recovery

The [file-saving owner](scient-file-saving.md) defines disk publication,
conflict/departure handling and platform durability. Visual adds input settlement
and recovery responsibilities before that owner can save a complete document.

Markdown, `.tex` and `.bib` lease one shared document coordinator and save notice.
Accepted source saves retry automatically with the current retry ladder and
manual-save bypass; the notice offers Save a copy for a lasting failure.
A manuscript or bibliography conflict pauses publication for a comparison.
Choosing disk can retain the previous draft for the session.
The server uses plain publication on every host. The older native retained-file
semantics do not apply. Plain text/code still use the separate generic coordinator.
Publication-intent journal admission remains a durability requirement, so a
storage failure can prevent a save from reaching transport even while typing
remains available. See the saving owner for platform and publication limits.

When two windows edit different drafts of the same manuscript or bibliography,
one can hold the publication journal while it waits for a choice. The other
cannot publish or replace that record. After an ownership refusal it keeps
its pending source under a separate local storage key per writer. A Web Lock
hides live copies from other windows where available. Without Web Locks
another tab can discard a live copy, so a successful write alone does not
clear the recovery warning. Saving, undoing back to disk or choosing disk
retires only that writer's copy. On reopen the
file notice offers abandoned copies for comparison and download. These
copies have no publication identity and cannot automatically write the file.
They share the browser's storage quota and cannot protect typing before the
first refusal or after a failed storage write. If a second conflict leaves
new typing without a current copy, the warning appears alongside the
comparison even when the draft was restored. Each copy belongs to the
original environment, workspace and relative path. A file moved or deleted
outside Scient can leave a copy in local storage that the new path cannot
offer. These copies have no automatic expiry.

`prepareLatexDocument.ts` discovers the same files as Visual, refreshes clean
sessions and pins open sessions for one attempt. Unopened dependencies are read
without acquiring writers. A missing include stays absent. Other read errors
stop preparation. Mounted views then finish their input. If that changes the
text, preparation discovers dependencies again before saving.

Only the selected file, root, projected files and proven package, class and
main document owners can be flushed. Other dependencies must already be saved.
Computed inputs, ambiguous graphs, figures, bibliography and external listing
commands can make the dependency set incomplete. In that case unrelated
pending workspace edits can also block preparation.

When writes are needed, preparation checks disk revisions and absent paths
before starting. Before each flush it checks session paths, edit versions,
baseline revisions and pending input again. If a session autosaved exactly
the sampled draft at the same edit version, preparation takes its new
revision and skips the redundant write. A change to the root during one
write cannot authorize the next chapter. Earlier saves stand. A failed
`stopOnConflict` flush waits for an ordinary save or edit, as described in
[file saving](scient-file-saving.md). The final disk check also runs for
clean documents. Build and export recheck the live owner and saved state.

The [build service](scient-latex.md) identifies the inputs the compiler read.
To export a current PDF the surface requires a fresh successful build, proof
for the root and open file, and matching revisions for every prepared source
in that proof. An inactive include can be present in Visual and absent from
the compiler's input list.

Autosaving can continue while the surface is focused. LaTeX's accepted-source
journal observes Source-only edits as well as Visual input; Source/Split exposes
the same comparison-first recovery offer. Recovery is not silent session adoption
and is not a second disk authority.

| Retained material             | Current recovery boundary                                                                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted source               | Accepted copy plus its held base revision, coalesced storage writes and explicit compare/apply/discard.                                             |
| Unconverted prose             | Token-owned changed-block journal in the shared recovery database; a complete synchronous snapshot remains for exit/legacy/failure paths.           |
| Native object/math/text input | Drafts retain observed base/field identity; on reopening they transfer to readable recovery rather than being blindly installed at an old position. |
| Unapplied raw block           | Exact fragment text, including invalid/incomplete LaTeX; View/Copy does not treat it as a complete document.                                        |
| Bibliography form             | Session-local retained form; no general startup `.bib` checkpoint offer.                                                                            |

Accepted-source checkpointing uses a coalesced 200 ms leading deadline, with no
synchronous full-document hash on each input. An offer from storage is parked
before its original live slot is retired, so later typing cannot replace it.
The file changes only after explicit comparison and choice, using the exact source
the user compared, then revision-checked saving after intervening accepted writing
has been published. A record already equal to the file can compare as no
difference. Apply/Discard re-read and act on the exact offered record, preserving
another view's work.

On opening, an unconverted-prose journal is imported into the synchronous store
before its token is retired. When that store is full, the journal stays in
IndexedDB and its text is offered on the recovery line, with editing paused. That
offer stays ahead of anything recovered later, including after an outside file
change, until Discard (token-checked) or Retry. Retry runs the same import, so it
moves the whole formatted snapshot or keeps the journal. One action runs at a
time. While the same token is still pending, the paused editor stays mounted, so
scroll, focus and the open copy survive and both actions remain. Any other
outcome opens the editor again, which offers the next waiting record.

Visual keeps a project checkpoint independently of the timers for each
physical file. It records the revision vector and the complete source of
each pending file whose owner, version and text match the accepted snapshot.
Both encodings take the file list from that snapshot. Adding the first
include changes the list before the surface shows the new document.
It uses the original assembled text if the binding is uncertain, no pending
file is found or a quota error forces a smaller copy. Otherwise even a short
book keeps the file names so a choice after reload can discard just one file.
For a single file, the discarded text must match the complete projection
through `\end{document}`. Assembly omits anything after that boundary, such
as blank lines or editor settings. One synchronous storage replacement
and readback cover the record. Confirming a compact checkpoint requires a
matching saved baseline for every recorded file.

A compact offer can rebuild a comparison over unchanged neighbours. Otherwise
View and Copy show the pending files by name. Even if only the root remains,
a multi-file revision vector makes a whole-source offer comparison-only.
Storage can still fill up, particularly with large pending files. A failure
leaves the last stored copy in place and raises a notice. If parking fails,
editing can stay read-only to protect that live slot. An abrupt exit before
the coalesced write can lose the newest changes.

A source checkpoint gains ownership through a successful write or explicit
adoption of an exact stored copy already accepted on opening or recovery.
Merely observing an occupied slot does not permit replacing a different record.
Opening also does not release another recovery offer's hold on its live slot.
These identity guards are not an atomic multi-window storage transaction.

Raw-block Apply checks original block text, base source and snapshot identity.
After source acceptance its raw fragment is retired only once the accepted source
checkpoint is durable. Failed completion stays read-only/recoverable and retries
the checkpoint rather than publishing the edit twice. Cancel retires only that
interaction; another view's raw input survives. Source changes/new owners cannot
silently reuse the old fragment as a whole document.

Ordinary typing recovery omits native source maps. Rebinding must prove surviving
item correspondence from authored content; ambiguous repeated origins remain
readable recovery. Unknown/retired formats are not mutation authority. Stored
text/math/field records use version/base checks before replacing or retiring
observed data. These checks are not an atomic cross-window storage transaction;
position-keyed fields and storage races still need operation-specific testing.
A normal editable-file read restores a hash-proven BOM before session admission;
raw hash-helper differences alone do not establish a BOM defect in that path.

PDF freshness, automatic build modes, cancellation and export are owned by
[build and navigation](scient-latex.md) and
[document PDF export](scient-document-pdf-export.md). Visual contributes its
current file/dependency receipt and pending-input guard. An observational build
status request does not compile. A PDF may remain readable while stale. Neither
Visual page count nor local editor cleanliness establishes current compiled output.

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

## Dependencies and explicit execution

### Declarations, symbols and library adapters

`latexPackages.ts` combines known package providers, emitted changed-block source
and symbol metadata. Required declarations are guarded source edits, retain
existing options and are inserted before relevant late-loading packages. Known
`color` support can satisfy a bounded single-color request; other requests can
need `xcolor`. Non-overwriting color definitions retain authored names.
An edit requiring another physical owner is refused with the required source
change; the native field retains its draft.

Document macro/color/environment setup is bounded literal interpretation, shared
through nested projections and passive/active math. Ordinary calls remain calls;
a supported delimiter macro can edit its body while retaining the wrapper, but
structural changes can serialize the expanded occurrence. Arbitrary executable
macros, custom category codes, dynamic package setup and class code are not TeX
execution in Visual. Setup caches are keyed by exact preamble input and bypass
large cases; they are optimization facts, not stronger source authority.

The symbol catalog supplies command/Unicode/package facts. Presentation families,
search, previews, recents/favorites and supported document macros are separate
from catalog IDs. Preferences store IDs locally, never hidden document macros.
Glyphs unavailable to MathLive can use bundled TeX outlines with per-instance SVG
IDs. Preview recipes and spacing illustrations affect presentation only.
Palette package discovery is still subject to source admission. The footer-hosted
palette retains the document/selection; moving it is screen-only and bounded to
the workspace/window.

Backslash command completion is explicit. MathLive inline shortcuts are disabled;
bare words/punctuation pairs are not silently converted. Shared templates preserve
typed arguments, create supported empty slots and matching environment ends, and
use literal root color/reference/citation inventories for argument completion.
Math, prose/table and Source have different adapters; Source inserts through
Pierre's edit/undo API. Moving the caret, blur, disposal or disabling completion
closes suggestions. Blur can accept a typed formatting command without taking
focus back. Document macro overrides retain their own meaning.

MathLive is pinned with a maintained dependency patch. It affects command menu
lifetime/focus and the readable development/production bundles, among other
adapter contracts. Per-field capture reads native model, selection and undo state;
incompatible capture keeps the live field rather than discarding it. Private
ProseMirror observer/doc-view and MathLive atom/shadow-DOM contracts require
interaction/source regression tests on upgrade. Source import count alone does
not prove duplicate font faces: reading CSS removes font declarations, and
printable shortcut HTML is a different document.

### Drawing preview authority and resources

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

## Loading and performance boundaries

These implementation choices explain how costs are bounded; they are not a
current responsiveness verdict. The historical workload measurements and proposed
budgets remain in [performance](scient-latex-visual-performance.md).

- Visual is lazy-loaded; Source does not need MathLive. Once opened, Visual can
  remain mounted while Source/PDF is shown so synchronization/recovery continue.
  The theme-bearing surface key can remount it; the exact user effect is not
  inferred from the key alone.
- Main-canvas inactive formulas use plain-DOM shadow-root previews with one local
  style element and shared event/reference subscriptions. Nested editors retain
  their own object views. Native fields mount on pointer/touch/keyboard/insertion,
  not hover or a save-only flush.
- Native field activation stages behind the readable preview until rendered ink
  and geometry are ready. Cancellation/context/selection/focus/readonly/disposal
  invalidates the staging. `mathReadingNodeView` queues text and supported
  caret movements until the click sets the insertion point. The temporary
  receiver takes plain-text paste and completed composition text. It does not
  queue drops or interim composition. `equationCheckpoint` records text for
  the gesture. A queued Space that only navigates inside the ready field
  needs no recovery. If placement fails, Visual offers the held text for copying.
  After placement, the checkpoint follows local edits until the file confirms
  the draft or Undo returns it to the saved text. Reopening the same file with
  the exact accepted draft resumes tracking the saved gesture sequence.
  The editor does not offer the key again merely because disk is behind.
  Choosing the disk version
  advances both the edit and confirmation versions together. Even if the file
  reverted to the same bytes, that choice leaves the held input recoverable.
  Exercise placement in `mathReadingNodeView.browser.test.tsx` and both disk
  choices in `ScientLatexSurface.session.browser.test.tsx`.
- A soft pool of eight recent fields suspends only inactive collapsed acknowledged
  models. Drafts, composition, commands and retained selections pin fields. Captures
  are field/source/macro/display scoped; outside adoption cannot revive stale data.
- One math-preview worker converts formulas in order. The renderer sends up to
  eight distinct requests ahead, choosing visible formulas first as slots open.
  Equivalent requests share a conversion. If the first outstanding request loses
  its last subscriber, the worker restarts for the remaining subscribers. Later
  cancelled requests drain in order and their replies are ignored.
  The first outstanding request has three seconds to reply. Each later request
  gets its own three seconds when it reaches the front of the queue. Worker
  startup is 15 seconds in production/60 in development, output is bounded and
  30 idle seconds releases the worker. Timeouts fall back to exact source;
  transient startup/transport failures permit bounded retry instead of a cached
  permanent rejection. These deadlines do not preempt an active native MathLive
  operation.
- `latexReadingCache.ts` has a 24 MiB estimated budget including keys/overhead,
  with viewport-aware admission. Equivalent immutable macro/color contexts share
  identity. DOM publication yields after small batches, prioritizes input and uses
  cancellable scheduled tasks with a timer fallback; an individual failed callback
  does not starve later previews. A local style avoids constructed-sheet updates
  scaling across every shadow root.
- Large initial projection, quiet ordinary-text conversion and large reference
  work can use the serial Visual-processing worker. Requests retain document,
  source, projection and setup identity. Opening reuses an in-flight parse
  when just a chapter owner changes. A different editor, source or declaration
  setup invalidates that parse. Editing still requires the current owner and
  edit version. Cancelled or failed work cannot publish.
  The worker retains up to four projections within an eight MiB budget,
  estimated from serialized size. The renderer sends changed blocks only
  after the worker confirms it kept the base. Eviction triggers one retry
  with the full input. When the worker accepts the submitted content by
  identity, the renderer reuses that tree. The worker still sends any block
  node that differs from its submitted counterpart. Startup, job and idle
  deadlines apply independently of synchronous structural edits and flushes.
  Deeply recursive input can still fail before a worker is involved.
- Reference positions map through ordinary typing; semantic counter/caption/label
  changes trigger recounting. Equal recomputation retains presentation identity.
  Bibliography catalogs notify only on relevant presentation change; toolbar
  subscribers avoid full editor-state publication for unchanged collapsed-caret
  input. Stable authoring/notice contexts avoid unnecessary object subscriptions.
  These mechanisms do not eliminate every document walk or React render.
- A dense table still mounts a rich editor and some global registrations per cell,
  with matching cleanup. That is scaling debt, not an established listener leak.
  Long-paragraph line grouping retains a quadratic worst-case scan, and certain
  structural edits can lose local-setup identity across a structured clone.
  Current end-to-end costs and dominant latency require a fresh profile.

<a id="remaining-fixes"></a>

## Qualification and known limits

The table records current consequences or boundaries, not a list of assumed
bugs for every use of the feature. Source/model reproduction is narrower than a
mounted save/reopen/compile or native-input run. Detailed issue evidence and
priorities belong in the separately maintained document-platform issue register;
this owner records the contract a maintainer must not overstate.

| Area                      | Current boundary and evidence                                                                                                                                                                                                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Round-trip semantics      | October 2026 source-model probes reproduced deletion of a control-word delimiter that is admitted as changed meaning; December 2026 writes `{}` before ASCII and Unicode letters and reads no shorter macro before a Unicode letter. Changed-range comments in prose can be retained at a different position.           |
| Generated box source      | An October 2026 model reproduction showed an edited color-box loop can remove a register declaration still used afterward and supplies no materialization notice. The document-loop adapter has a separate outside-use guard.                                                                                           |
| Dependency interpretation | October 2026 assembler probes reproduced a false include inside `filecontents` and inactive `includeonly` excluding active content. Server opacity does not prove client interpretation.                                                                                                                                |
| Document boundary         | Conditional document-ending commands are not generally evaluated; October 2026 model cases truncated projection.                                                                                                                                                                                                        |
| Reader/parser setup       | October 2026 model cases showed `newif` affecting heading-macro detection, a percent-comment brace breaking a minipage width, and block-local object serialization missing needed root declarations. Other private readers mask comments before parsing; duplication alone is not a demonstrated defect in all of them. |
| Deep projection           | An October 2026 Node model with 5,000 nested groups in roughly 10,000 characters threw RangeError below the mounted 12,000-character synchronous threshold. Exact browser limits/recovery need separate qualification.                                                                                                  |
| Source/history exactness  | Explicit source steps retain physical inverses; general coalesced typing can reconstruct through the adapter. A full mounted byte-restoration matrix has not been established.                                                                                                                                          |
| Pagination                | Deleting the last line now replans heading placement, elastic gaps and vertical fill. Browser column transitions and explicit page breaks still approximate TeX. A matching flow plan does not prove that the PDF has the same layout.                                                                                  |
| Footnotes                 | Whole-note allocation has no general oversized-note fragmentation; October 2026 model allocation demonstrated that limit. Minipage notes and custom counter behavior also remain incomplete.                                                                                                                            |
| Reading continuity        | Progressive reopening and explicit zoom cancellation have prior passing Chromium evidence after `05468a46eb`; outer-scroller cancellation remains a source-only residual risk.                                                                                                                                          |
| Input staging             | The temporary equation receiver can retain typed text, plain-text paste and committed composition. Drops and unfinished composition have no such guarantee. Synthetic browser events do not qualify native input methods.                                                                                               |
| Find                      | Root inline-model search excludes attribute fields and separately mounted cells/math/source blocks; it is not a complete search of all visible text.                                                                                                                                                                    |
| Derived presentation      | Counters/page maps are bounded estimates, not general `.aux` reconciliation. Default/today dates are intentional. Landscape projection/presentation interactions and theme remount effects need mounted qualification before asserting a visible defect.                                                                |
| Recovery identity         | Base/version and dirty-field checks exist. Position-keyed recovery alone does not prove wrong adoption, and same-window checks are not atomic cross-window storage. Normal editable BOM restoration is hash-proven; sessionless paths need separate investigation.                                                      |
| Templates                 | Selected-file capture, include grammar/context, resource omission, global preview selection and unsequenced replacements have the concrete scope described above. Capture is not a complete project snapshot.                                                                                                           |
| Performance               | Current structural/cost mechanisms exist, but historical latency numbers are not fresh measurements. Dense-cell scaling, full-document scans, native editing and production builds need workload-specific evidence.                                                                                                     |

### Verification sources and remaining qualification

Maintained source coverage includes projection/source syntax, native source steps,
project assembly, authoring operations, macros/declarations, tables/layouts,
references/bibliography, preparation/recovery and pure pagination. Browser fixtures
cover math/selection participants, object fields, menus, Visual opening,
presentation, reading position and full-canvas stability.

The earlier document issue audit, at the revisions recorded in its logs, passed
selected maintained tests and executed bounded source-model/planner probes.
The two reading-position Chromium tests qualify progressive reopen and reader
zoom cancellation on that audited candidate. The model observations in the table
retain their October dates. Parser and adapter source was inspected for this
reconciliation, but paging, input and persistence have changed; the affected
fixtures need fresh runs before those outcomes qualify a new candidate.
Current tests and exact run results must be recorded alongside the candidate
being qualified, not inferred from historical owner acceptance.

The October guide reconciliation also ran bounded Node probes for exact
delimiter-only deletion, changed-range comment relocation, block-local setup,
box-loop materialization, conditional document endings, deep nesting and pure
pagination. Those runs used the actual source models at the then-recorded
revision; they did not run a native editor, disk save, TeX compiler or rendered
page comparison, and were not rerun for this update. A related deletion-plus-typing control is protected by explicit `{}`
serialization, so the delimiter failure must not be generalized to every edit
beside a macro.

The owner reviewed an earlier Visual candidate on 2026-10-08 and reported further
responsiveness, math-caret/selection and renderer concerns on 2026-10-15. Earlier
compiled comparisons of representative thesis/template documents established
coverage/page spans for those candidates, not arbitrary-package or pixel identity.
Their repair direction remains in the
[renderer regression plan](scient-latex-visual-authoring-proposal.md#renderer-regression-repair-plan--2026-10-15).
The [historical command-placement record](../design/editing-commands-placement.md)
is context, not a second menu authority.

#### Dated owner review and open reports

The 2026-10-08 running-app review recorded Ctrl+A as owner-verified, along with
the other then-reviewed workflow checks. This is dated owner evidence, not a
fresh automated or installed-candidate qualification at the November baseline.

The responsiveness, math caret/selection positioning and rendering-completeness
reports remain open pending requalification. Named rendering cases include the
supplied mixed-column `tabularx`, the reported `\mathbf{n}` appearance and
`29_long_photo_and_heavy_components.tex`. They must not be silently closed by
this reorganization. The 2026-10-15 renderer-plan lineage also records landed
repairs and thesis/template page-span comparisons; those remain historical
evidence through the linked plan, not proof that all reported cases now pass.

For a construct or library change, qualify each affected operation independently:
source projection and opaque preservation; narrow/body and structural edits;
package/physical ownership; exact refusal; source-step and typing undo; retained
input and recovery; external adoption; selection/keyboard/menu behavior; and
browser-versus-compiled layout where it matters. Representative combinations are
necessary: spans plus rules, nested math plus RTL/zoom, includes plus root setup,
columns plus notes/furniture, and materialized generators plus later references.
A green narrow model test cannot stand in for the disk, native, compiler or
platform boundaries it did not exercise.

## Extending Visual

Extend bounded command/environment adapters that own recognition, physical source
mapping, rendering, round-trip validation, package requirements and operation
availability. Preserve unsupported source visibly and refuse an operation whose
ownership/semantics cannot be proven. Reuse the existing editor history, shared
file sessions and source preparation; do not add a new saver or infer mutation
authority from rendered/PDF coordinates.

The current UI shares chrome with Markdown, not its format adapter. There is no
general capability registry proving every menu/construct pairing, no arbitrary
TeX execution in the editable model, and no complete shared Visual–TeX geometry
map. Proposed compiler calibration, broader source operations, consolidated
recovery and cross-file transactions retain their proposal/decision boundary.
SyncTeX navigation points may inform future mapping but are not content rectangles.
Update this owner when implementation and qualifying evidence change, while keeping
future scope in the existing authoring proposal.

Any future compiled geometry map must retain artifact/input revision, coordinate
system, units, rotation, origin and precision, and allow multiple fragments for a
source range. Unknown columns/rectangles must stay unknown. Projection-local
ordinal IDs alone are not durable build keys. Invalidate evidence when source,
includes, preamble, compiler configuration, fonts or other build inputs change;
stale compiled placement must never override a newer draft. This is an extension
constraint, not an implemented geometry API.

A future coverage catalog should distinguish parsing, preservation, rendering and
layout effects. For example, recognizing vertical fill does not establish its
behavior inside both a source column and a fixed-height panel. Compile/browser
comparison should measure placement relationships for combinations of columns,
titles, fill, notes, floats and nested direction/font changes, separately from
edit/undo preservation. That proposed catalog adds no current compatibility banner
or new source authority.
