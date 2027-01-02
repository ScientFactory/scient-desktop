# Why the Visual editor works this way

These decisions describe the hybrid candidate. The shipping choice remains separate.
Use the [component map](scient-latex-visual.md) to find an implementation and
[performance guide](scient-latex-visual-performance.md) to repeat measurements.

## Start with what the author can observe

An author can hand the files to a colleague, reopen them in another editor, build
them with LaTeX, or undo an action after closing a tab. Each is an independent
way of checking our work. A choice that makes one of them impossible needs a
reason the author would accept.

1. **The project must survive us.** A TeX file contains decisions a rendered page
   cannot recover. Comments, macro spelling, file boundaries and even whitespace
   can matter. Only the intended spans may change.
2. **An action has one meaning.** The same gesture on the same selection must
   reach the same owner regardless of which rows happen to be mounted. One undo
   must reverse that gesture across every file it changed.
3. **A scientific assertion must have evidence.** A plausible wrong label can
   change the reader's conclusion. Leave an unresolved reference unresolved.
   A changed view and a fresh open of the same inputs should agree. Both can
   still be wrong about what LaTeX prints.
4. **Writing continues while other work runs.** A keypress cannot wait for a
   PDF, a disk write or the layout of distant pages. A late result cannot
   silently acquire authority over a newer edit.

When these compete, protect the files first, preserve meaning second, then
optimize responsiveness and coverage. For example, an ambiguous macro expansion
can still be shown and opened in Source. Never pick an arbitrary file to keep a
toolbar button enabled.

## Trace one action

Consider placing a computed value in a table in an included chapter. The root
needs a declaration and one cell needs a call. An author expects one undo.

1. Ink supplies a logical range. [The insertion planner](../../packages/scientex/src/compiler/inkSourceInsertion.ts)
   identifies the cell and checks that a subsequent reading can show the value.
   A delayed picker must preserve the physical target it was opened for.
2. [The project mapper](../../apps/web/src/scient/latex/latexProjectVisual.ts)
   converts the assembled ranges to physical patches. [The writer](../../apps/web/src/scient/latex/latexProjectTransaction.ts)
   checks the live owners and predicts the result before applying a batch. A
   rejected plan leaves both drafts untouched. An accepted batch changes drafts.
   The underlying files can finish saving at different times.
3. Scientex projects the accepted source. The author can see the value without
   the printed digits becoming a second editable copy of the result.
4. [History](../../packages/scientex/src/compiler/inkHistory.ts) retains the inverse
   for each actual file. [The host](../../apps/web/src/scient/latex/scientTeX/inkProjectHistory.ts)
   associates saved steps with the exact files that acknowledged the changes.

[The reopen test](../../apps/web/src/scient/latex/inkProjectHistory.scient.browser.test.ts)
uses a synthetic result declaration, CRLF root and LF chapter. It checks cold
rendering, file contents and undo/redo. A later change to the same cell can be
undone before closing and redone separately on reopening. A failed chapter
save needs an explicit retry before both files qualify for persistent undo. [Result insertion tests](../../apps/web/src/scient/latex/scientTeX/inkResultInsertion.scient.test.ts)
also exercise the generated values file. Neither runs a scientific analysis.

## Decisions and their limits

### 1. The physical source authorizes edits

**Accepted.** Treat assembled text as a reading of versioned files. Bind ranges
to a snapshot, file, occurrence and expected text. Recheck the target at commit.
A selection hint for restoring the caret is too weak for authorizing a write.
Two chapters may contain the same paragraph. One argument may print twice.
Deleting the second printed copy has no unique inverse in the source.

Reconstructing TeX from the visual tree would simplify the writer by destroying
information. Applying a text diff to the assembled document can turn an include
into pasted chapter text. Both fail the handoff test above. The price of exact
patches is refusing some actions that look obvious on screen.

**Incomplete projects.** An unresolved include can hide a definition, but it
does not necessarily hide the owner of every word. Making the entire book
read-only costs the author an unrelated correction. Enabling every command
can let a keystroke alter what TeX reads. [The exception](../../apps/web/src/scient/latex/latexPartialProjectEdit.ts)
allows one literal prose splice inside one unambiguous occurrence. Check the
surrounding syntax in both directions, then reassemble. Require the same
declarations, file discovery and spans modulo the splice. A pending read,
uncertain setup or ambiguous inclusion structure still blocks editing. This
proves a property of our reading. Arbitrary missing macros remain unknown.
The extra assembly costs time on each accepted edit in this mode. Keep that
cost out of complete projects. [Boundary tests](../../apps/web/src/scient/latex/latexPartialProjectEdit.scient.test.ts)
cover both accepted inverses and refusals.

**Revisit** when a new construct can prove a unique target and inverse. Test
[duplicate occurrences and boundaries](../../apps/web/src/scient/latex/latexProjectRanges.scient.test.ts),
a stale owner, and an external edit with identical visible text. A successful
round trip through one flattened string is insufficient.

### 2. One logical transaction can have several efficient representations

**Accepted.** Local typing can retain a short delta. A structural change can
require new assembly. Both have to respect the same expected source, owner,
inverse and publication order. Reuse the reading the writer checked. Recheck
after observers run because they can publish a newer version synchronously.

An independent undo stack for each widget cannot reverse a root declaration
and a chapter call together. Saving a whole project per character would retain
too much unrelated text. Compact consecutive typing only while ownership and
grouping still agree. Stop at a gap in history. Never skip it to reach an older
offset. See [transaction cases](../../apps/web/src/scient/latex/latexProjectTransaction.scient.test.ts).

**Close during save.** Unmount and durable acknowledgement are different events.
Waiting for the latter inside a mounted component loses undo. Persisting at
unmount can claim unsaved bytes reached disk. Keep a bounded pending record of
the steps and exact members. A matching live session can recover it in memory.
Only matching acknowledged drafts qualify for durable restore. A superseding
edit invalidates it even if the user types back to identical text. This cache
is optional. A crashed process, evicted entry or failed storage can cost undo.
Draft recovery has a separate job.

**Revisit** if the persistence layer can return durable receipts covering a
whole group, or if pending records retain large projects. Exercise delayed and
failed saves, immediate reopen, newer edits and membership changes before
removing any check.

### 3. The compiler owns dependencies

**Accepted, with a conservative fallback.** Derive displayed meaning from the
current ordered project and setup. A command earlier in the document can
change later counters. A reference later in the document can affect an earlier
equation under `showonlyrefs`. Distance from the caret cannot bound the effect.

[The change planner](../../packages/scientex/src/compiler/inkDependencies.ts)
checks both sides of the splice, ordered citations and the
[numbering reader's commands](../../packages/scientex/src/compiler/inkCounterSource.ts).
We initially treated any author command as a reason to recount. This made
typing beside a formatting shortcut cost as much as a document change.
Trace calls back from commands that affect numbering. Keep earlier definitions
in scope for this analysis even when a group closes. Unknown effects require
a conservative read. The [macro regression](../../apps/web/src/scient/latex/scientTeX/inkReferenceRefresh.scient.test.ts)
checks that a nested formatting shortcut preserves the existing label index.
Plain text may stay local. A proven move of text around
displays relocates their tags. On uncertainty, reread context and compare what
each view used before refreshing it. Record unresolved reads too. A formerly
absent label can become a destination.

The old shortcut missed `\label` in prose and unnumbered displays. The old
key stayed clickable after a rename until reopen. [The regression](../../apps/web/src/scient/latex/scientTeX/inkReferenceRefresh.scient.test.ts)
checks both targets through edit, undo and redo. A separate
[table case](../../apps/web/src/scient/latex/inkReferenceTargets.scient.browser.test.ts)
checks citation order. A new read belongs in the compiler and its dependency
record, never in a keyboard handler.

**Cost and alternative.** The fallback still walks the document. A generic
dependency graph cannot make this cheap without knowing which ordered state
crosses a boundary. Consider checkpoints only after traces show repeated
expensive recounts. To reuse a suffix, demonstrate identical incoming scopes,
definitions, counters and global reference inputs, compare against fresh reads
and measure retained memory. Equal printed numbers alone cannot prove equality.

A word edit inside a list, quote or labeled paragraph can leave numbering
unchanged even though the containing block has structure. Check the exact
field replacement before inspecting that structure. Keep headings on the
structural path. A changed set of body definitions has wider reach still.
It can shadow a preamble command anywhere, so both local writes and external
adoption must abandon the old setup. Recounting with that setup would leave
stale math. [Regression cases](../../apps/web/src/scient/latex/scientTeX/inkReferenceRefresh.scient.test.ts)
compare edit, undo and redo with fresh opens and check that plain words retain
the existing label list.

### 4. Preserve native text behavior while giving ranges one owner

**Accepted.** A native field handles selection offsets within that field.
[Ink selection](../../packages/ink/src/ink/selection.ts) holds the anchor, moving
end and starting direction across fields. Retain that direction on crossing
Hebrew, English and math. Recomputing it from the moving end can reverse a
gesture. A plain arrow collapsing that range also uses the original direction.
The same Hebrew selection must collapse to the same edge whether its moving
end is resting on a formula or a Latin word. Painted DOM is disposable because virtualization unmounts distant rows.

Copying the entire selected text on every Shift repeat makes the next step cost
as much as the selection so far. Paint bounds first. Materialize text on release
or when input, clipboard, composition or a consumer needs it. Deferral moves
work to that boundary and can still cause a pause there.

**Source slices must stand on their own.** A selection from prose into
a theorem may contain balanced braces but only one environment boundary.
Copy the visible text in that case. Giving a source range to the drawer
or pasting partial markup could accidentally put the rest of the paper
inside the theorem. Check again on paste because a different version can
supply the clipboard. A partial copy can lose formatting and mathematical
structure. Revisit when the editor can reconstruct both boundaries without
inventing labels or changing the meaning of a fragment.

The destination also matters. A title or caption can accept the words of
two plain paragraphs with a space between them. An empty replacement that
would form a blank line there must be refused. Removing a neighboring
newline would reach outside the requested edit. Keep the original paragraph
breaks where the destination supports them. See the [source and paste
cases](../../apps/web/src/scient/latex/scientTeX/inkClipboardRanges.scient.test.ts).

**Revisit** on any stale clipboard content, lost composition or screen reader
disagreement. Check [mixed native paragraphs](../../apps/web/src/scient/latex/inkHybrid.scient.browser.test.ts),
[direction changes](../../apps/web/src/scient/latex/inkSelection.scient.browser.test.ts)
and [long ranges](../../apps/web/src/scient/latex/inkLineNavigation.scient.browser.test.ts).
Chromium automation does not establish behavior with every OS input method.

### 5. Read project declarations in order without executing packages

**Accepted.** [Project discovery](../../apps/web/src/scient/latex/latexProjectContext.ts)
resolves files. [Declaration interpretation](../../apps/web/src/scient/latex/latexPackageDeclarations.ts)
consumes statements in load order. A known later definition may repair earlier
uncertainty. A later unknown load can invalidate an earlier definition. Treating
all unknowns as a single permanent flag loses both distinctions.

A displayed `2.1` combines two decisions. The format prints a section prefix
and the equation count restarts at the section. A format alone can also give
`2.3`. Record a definite restart only when the reader actually receives it.
A selected class option executes at `\ProcessOptions`. Keeping its body inside
a second declaration silently dropped it. Package option forwarding can be
unknown even when the command is in a deferred hook. Preserve that uncertainty.
Withhold unsupported printed forms instead of repeating a default number.

**A correction to this decision.** The first strict reader dropped even the
standard class spelling `\@arabic\c@figure`. Saved build evidence showed
that we had lost correct figure numbers. Normalize a recognized register
only in the setup copy and validate the complete expression. A class can
also print a count register with `\number\c@equation` or `\the\c@equation`.
Resolve the declaration once, after locating nested imports at their original
offsets. Both emission and the evidence for the counter use that normalized
statement. Never infer the result of a computed expression such as
`\number\numexpr...` from the first register it mentions. A conditional
`\setcounter` inside a heading can still make the suffix unknowable. The
editor must preserve neighboring operations in that case. A reference used
as the whole term of a [description list](../../apps/web/src/scient/latex/scientTeX/inkAbstract.scient.test.ts)
may remain fixed while its definition stays editable.

**Assumption to test.** A missing input can replace an earlier printed form.
The reader retains visible restart rules and allows a later plain format in
the absence of a visible conditional restart. An unknown file could itself
change those resets. These are interactive predictions. If comparable builds
contradict that assumption, withhold the affected counter until an explicit
rule restores it. Track newly unresolved labels alongside newly correct ones.

Ignoring local classes makes the benchmark measure a different document.
Running TeX on each keypress would still leave us without a unique inverse
from output to editable source. Extend interpretation only for a bounded rule
with a positive example and a case that must remain uncertain. Check
[counter examples](../../apps/web/src/scient/latex/scientTeX/inkCounterScan.scient.test.ts)
and compare project inputs before attributing a discrepancy to numbering.

### 6. Real LaTeX supplies evidence about a particular output

**Deferred until there is a consumer.** A printed page label can be Roman,
restart in a chapter or be unrelated to the viewport sheet. A reference can
name a surrounding remark even though an equation prints no number. A label
record alone cannot supply an equation tag, edit permission or a physical
source range. Typing must never request an extra TeX run.

The [capture experiment](https://github.com/ScientFactory/scient-desktop/blob/6bdcfade3a517fc820b9c47a5a8134d59dc3abec/apps/server/src/scient/latex/latexPrintedPages.ts)
and [its tests](https://github.com/ScientFactory/scient-desktop/blob/6bdcfade3a517fc820b9c47a5a8134d59dc3abec/apps/server/src/scient/latex/LatexBuildService.test.ts)
remain available at commits `5058bfba9ef` and `6bdcfade3a5`. It accepted a
narrow subset of settled builds, but no editor feature consumed the record.
It added file reads at build time and made SyncTeX decode additional data
during navigation. Even matching auxiliary files cannot prove a package
left `\pageref` unchanged. Keep the experiment out of the build path until
a reader can use the evidence safely.

**Conditions for reintroduction.** Missing inputs, ambiguous records, resource
limits and unsupported engines must withhold evidence without breaking PDF
publication. Measure navigation latency. A count limit allowed megabytes of
long keys per lookup in the prototype. Its 128 KiB serialized limit, including
tool inputs, is provisional. Prefer lazy loading if a larger record is needed.

**Before display**, identify outside inputs and revalidate auxiliary tool inputs
such as `.bib` and `.bst` files. A count of unidentified inputs cannot prove
freshness. Bind the specific build, PDF and full input set to the
current project including dirty drafts. Reject late results after edits, root
changes and file replacement. Compare with actual printed pages on a held-out
set, including custom page styles and redefined commands. Showing the last
PDF explicitly as historical output is a different product choice.

### 7. Keep presentation separate from write permission

**Accepted.** A virtual row can disappear as the viewport moves. A useful
visual approximation may also lack a unique inverse. Store the logical
position with the source reading, measure rows as they approach the screen
and preserve the active field while laying out neighbors. The price is an
estimated scroll extent and work to restore an offscreen range. A permanently
mounted document makes local browser operations scale with unrelated pages.

[Layout](../../packages/ink/src/ink/layout.ts) owns geometry.
[Rendering checks](../../apps/web/src/scient/latex/inkMathFidelity.scient.browser.test.ts)
look at actual mark placement and color scopes. A successful parse cannot tell
us whether the prime is on the correct side of a summation. Keep a readable
source fallback wherever the view cannot faithfully represent a construct.
Use exactly one meaning for an editable formula in prose, tables and displays.

**Proposed.** A compiled excerpt could improve unsupported diagrams. Require
an unambiguous association with the source and a current PDF. Open the source
for edits. Revisit if an excerpt hides adjacent text, moves to another page,
or requires a new build to keep the caret usable.

**Revisit virtualization** if a focused row disappears, a screen reader loses
the active range, or input-to-paint time grows with document size. Check the
[long-document targets](scient-latex-visual-performance.md). A fast engine
benchmark excludes browser layout, scrolling and composition.

## Extending the editor

Start with a source example, an ambiguous counterexample and the exact bytes
the gesture should change. Reuse the same transaction, selection and history.
The differences below are why we have no universal plugin interface yet.

| Construct | What it contributes                               | What a user may change              | Failure to rule out                                                  |
| --------- | ------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------- |
| Theorem   | Scoped counter, title and label from declarations | A mapped argument or body           | Editing an inferred number or leaking a counter into another chapter |
| Equation  | Row tags, suppression and reference targets       | A proven expression or source range | Moving a tag to another row or retaining a renamed key               |
| Table     | Cells, caption, labels and ordered citations      | A proven cell or bounded structure  | Rewriting alignment, a generated value or an adjacent file           |

Add a shared abstraction when two implementations have the same reason to
change and the same failure behavior. For each replacement, identify the old
decision site that can be deleted. A second writer or a second permission
check with different semantics is a reason to stop and simplify.

## What would overturn this design?

| Observation                              | First question                                                             | Evidence needed before replacing anything                                    |
| ---------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| The PDF and editor disagree              | Did both readers open the same root, files, styles and revision?           | Saved inputs, settled build and the exact printed occurrence                 |
| A label changes only on reopen           | Which dependency did the live view fail to record?                         | Minimal splice and live, undo, redo and fresh views                          |
| A writer loses an edit                   | Which physical version accepted the change and which version reached disk? | Before and after bytes, acknowledgements and recovery state for every member |
| A small edit stalls                      | Did the input handler copy the range, rebuild the project or force layout? | Separate traces for each stage under the same workload                       |
| A new construct needs changes everywhere | Which two places decide the same fact?                                     | Two working examples sharing both a decision and a reason to invalidate it   |

## How to change a decision

Update this record in the same change as the behavior. Preserve the old reason
and name the example or measurement that overturned it. Mark a proposal,
experiment and accepted behavior separately. Link the smallest failing example,
the code that now decides, the alternative declined, the cost accepted and the
condition for reconsideration. When an experiment fails, keep the counterexample.

Compare the same edits against the shipping editor, original Ink and preserved
hybrid. Report gains and losses by location, including refusals and missing
evidence. Inspect source bytes, live versus reopened meaning, latency and
memory separately. A larger test count or a better aggregate cannot justify
a wrong-file write, silent scientific error or a new dependency cycle.
