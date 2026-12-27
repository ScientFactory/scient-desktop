## Verdict

**Trim 149 declared cases across 54 files.** That leaves **208 cases**, or **197 after the eleven already-decided `it.fails` removals**, before the separate Fit width and source-limit cleanup.

I would request the owner’s exception for the remaining cases. I would **not** compress unrelated data-loss regressions into a handful of enormous tables to reach 100.

The timing gate looks achievable, although the available evidence does not establish a pass. My estimate is **roughly 31–49 added CI seconds** after the browser cuts and the already-decided removals.

### Verified baseline

I read the pinned Git objects, including the entire changed-test inventory, the [keep bar], [growth gate] and [declaration counter].

| Measure | Pinned head |
|---|---:|
| Added declarations | 370 |
| Removed declarations | 12 |
| Raw net | 358 |
| Upstream T3 exclusion | −1 |
| **Gate net** | **357** |
| Browser | 152 |
| Web unit | 202 |
| Server | 3 |
| New Scient browser files | 15 |
| New Scient unit files | 32 |

The excluded case belongs to `FilePreviewPanel.browser.test.tsx`. I reproduced the earlier head's 356 using the same counting method. The pointer-handoff test changed from `it.fails` to `it`, contributing zero net growth. The outline changes contributed −1 and the fraction fix +2.

## 1. Concrete trim list

All line numbers below refer to **`72f4cf497c8`**. All unqualified filenames are under [apps/web/src/scient/latex/].

**How to apply the table**

- **Fold** means a common test body driven by meaningful input and expected-output rows. Preserve the individual rejection conditions and exact-source assertions.
- **Extend** means move the useful assertion into the named existing declaration and remove the extra declaration.
- **Delete** means remove the permanent regression altogether.
- Savings are net declarations across the suite, including destination tests. Browser seconds are estimated incremental savings. An existing browser file can save real execution time while contributing zero savings to the gate because of its noise allowance.
- The previously assigned deletions are excluded from these savings.

### Largest savings

| File | Action and exact titles at head | Cases saved | Estimated seconds saved | Keep-bar reason |
|---|---|---:|---:|---|
| [latexCorpus.scient.browser.test.tsx] | **Delete** 89 `keeps a long unsupported block scrollable, shows protected prose whole and opens all its source` · 127 `previews explicit grid data without rewriting the original drawing call` · 169 `shows a protected mesh display, inline grids and punctuation with original source access` · 215 `keeps grid relations and equation arrays protected, including labels on the second row` · 305 `shows a numeric TikZ panel without running the drawing or changing its source` · 328 `opens the exact drawing table source and preserves it when typing beside it` · 366 `selects a whole table from a cell with Alt-click and returns to cell editing` · 386 `enters a selected table at the appropriate edge with Tab` · 410 `selects a whole formula with Alt-click and enters it with an ordinary click` · 433 `extends a prose selection through a formula on Shift-click without opening it` · 490 `keeps the drawing accessible and prints the macro and cited heading across body edits` · 748 `pastes a display matrix between two parts of a paragraph` · 948 `keeps forwarded rows in a headerless grid on the page after a cell edit and reopen` · 988 `edits a poster section while preserving its placement and column width` · 1006 `edits and reopens a positioned slide without moving its text box` · 1023 `explains a fully protected document and clears the notice on a readable one`.<br>**Move to unit** 593 `pastes a whole plain rectangle or leaves every original cell alone`, retaining one declaration. Extend `latexSourceOnlyBlocks.test.ts:50` with 735 `edits vector math in a labelled claim`.<br>**Fold three pairs** 452 `places a caret after %i nearby independent single clicks` + 469 `replaces a double-clicked word without deleting the following space` · 776 `copies and pastes prose on both sides of a display` + 799 `copies and pastes a mixed range beginning and ending with math` · 830 `pastes the labelled transition matrix (%s)` + 878 `pastes a copied reference with its display between words (%s, spaced %s)`. | **20** | **13–16** | Layout, focus, copy, repeated editor coverage. Keep 245 and 284 for actual protected-source access. Source preservation already has `latexCorpus.scient.test.ts:21,39,59`, macro layouts 183,207,270 and clipboard 377. TikZ execution admission has the stronger actual-request check in `LatexTikzView.browser.test.tsx:157`. Move the distinctive labelled-array and punctuation source fixtures into the drawing unit table before deleting their browser versions. |
| [latexMacroLayouts.test.ts] | **20 → 6 declarations.** Extend 39 `keeps source outside each edited field byte-identical, including row macros and the preamble` with 22 `reads headings, notes, inline labels and tabularx rows from their declarations`.<br>Fold 53 `keeps a reading-list title editable and its link target intact` · 100 `keeps the local array stretch and custom column types on a grouped table` · 116 `edits the calling arguments of forwarded layouts without expanding authored macros` · 143 `composes nested styles and paragraphs in one source-owned colored panel` · 166 `isolates grouped styles it cannot display without swallowing the paragraph` · 256 `allows line breaks in a letterhead while keeping the wrapper` · 302 `edits around a protected note containing a source comment and leaves it byte exact` · 315 `keeps later local declarations protected while editing a nested abstract` into one source-replacement table.<br>Fold 66 `retains the cross-container guard when one transaction spans different macro fields` + 80 `refuses field reordering instead of moving text between arguments`.<br>Fold 76 `does not turn consecutive inline arguments into a heading` · 89 `leaves unrecognized rows and reordered or repeated arguments in source` · 128 `rejects cyclic, shadowed and computed forwarding paths` · 242 `leaves unproved and malformed panels protected` · 289 `does not infer placement slots from a name alone` into one rejection table.<br>Fold 207 `edits only an argument in %s and preserves the exact layout on reopen` + 270 `edits only the body of %s, keeping nested metadata`. Keep 183 separately. | **14** | — | The same projection, mutation and exact-source comparison is repeated. Preserve distinct grammar and ownership rows. Drop CSS weight, family and colour expectations. |
| [mathReadingNodeView.browser.test.tsx] | **Fold five into one** 124 `inserts an immediate key once at the clicked denominator, before another frame` · 150 `publishes an aliased fraction edit without expanding %s` · 184 `keeps the optional call and original definition for %s` · 232 `edits a diagram object without changing its arrow or label` · 306 `edits the second row of %s in place`. Keep five representative mounted inputs as specified below.<br>**Delete** 813 `keeps display ink, accessible labels and keyboard entry` · 908 `isolates passive twin styles, geometry and readiness across roots`.<br>**Extend unit coverage** with 866 `does not substitute a preamble preview for the same spelling under a body definition` in `latexVisualDefinitions.scient.test.ts:70`, and 1017 `renumbers a surviving display without reparsing its formula` in `latexEquationReferences.test.ts:206`. Drop the DOM identity expectations. | **8** | **14–20** independently of the five assigned deletions | Repeated mounted admission through the same click/key path. Keep real hit testing and publication. Macro spelling already has `mathMacroEditing.browser.test.ts:8`, environment patches have `latexDisplayMathEnvironments.test.ts:151–245,441`. Activation 644 tests actual first input. The shadow stylesheet mutation at 928 is cosmetic and artificial. |
| [latexReadingBlock.scient.test.ts] | **Eight → two tables.** Accepted literal runs from 4 `keeps unrecognized calls literal among recognizable text, verbatim, and math` · 17 `reads a protected heading and a literal example without interpreting commands` · 39 `keeps complete documentation calls and compound arguments literal %#` · 48 `keeps the optional argument out of the prose reader` · 59 `shows complete code boxes as inert source including wrappers`. Rejected input from 25 `falls back to exact source for unsupported or ambiguous text %#` + 64 `refuses incomplete or ambiguous calls %#`. Delete 74 `keeps documentation shorthand literal even around nested commands` except its unsafe unclosed-input row. | **6** | — | One reader, two outcomes. Remove decorative layout and obscure documentation spellings. Retain refusal of executable or malformed content. |
| [latexLocalSource.scient.test.ts] | **Three → one** 83 `binds literal arguments by spelling and occurrence without expanding macros` · 106 `keeps independent macro fields editable beside protected expressions` · 124 `offers only writable macro arguments outside protected targets`.<br>**Five → two** 51 `preserves %s while editing adjacent prose` · 157 `preserves wrappers, notes, comments and endings, refusing control flow or literal clients` · 215 `protects exact %s spelling even alongside a valid body edit` · 235 `permits relation edits after escaped percent and keeps mixed endings through the inverse` · 247 `protects the %s count while editing cells`. Use a replacement-admission table and a mixed-ending inverse table. | **5** | — | Same literal-slot and replacement boundaries. Keep locks, malformed edits, inverse bytes, forbidden control flow, and physical Apply ownership independently. |
| [latexDisplayMathEnvironments.test.ts] | **Fold** 24 `patches objects and labels in a rectangular diagram without rewriting the arrows` + 53 `patches a diagonal label past an empty cell and refuses crossing arrows or missing endpoints`.<br>**Four → one** 151 `changes cells in fixed grids and refuses to replace the grid structure` · 178 `patches a single alignment within subequations and keeps both levels of labels` · 196 `edits grouped %s with both labels` · 221 `preserves whitespace and row spacing in a grouped %s`.<br>Extend 395 `edits beside a comment and keeps later numbers` with 245 `keeps comments outside editable equation array cells`. | **5** | — | Same document-to-math-source edit pipeline. Preserve diagram locks, distinct column grammars, group-label rejection, row ownership and comment placement. Keep 441 separately. |
| [latexMathFieldEdit.scient.test.ts] | **Delete file after migration.** Extend `latexMathFieldEdit.test.ts:173` with 8 `maps a braced fraction inside a repeated alignment and checks the entire old grid` · 18 `publishes both edited matrix cells without rewriting macros, row spacing or repeated cells` · 32 `keeps a %s edit local to the second occurrence` · 43 `maps a standalone compact field spelling back to the exact braced digit fraction` · 54 `keeps both levels of the authored numeric fraction across inner expansion and undo`. Keep one projection-level declaration for 70 `keeps nested braces and a single physical digit edit`. | **5** | — | Five direct calls to `narrowMathFieldEdit` belong in its existing suite. Keep forward, inverse, stale-input and ambiguous-edit rows. The final physical-source projection is a distinct boundary. |

### Additional consolidation

| File | Action and exact titles at head | Cases saved | Estimated seconds saved | Keep-bar reason |
|---|---|---:|---:|---|
| [latexProjectRanges.scient.test.ts] | **Fold** 28 `round trips the exact include, counting a surrogate pair and CRLF as four code units` · 42 `includes exact edges, excludes synthetic EOF and refuses to infer insertion affinity` · 115 `maps adjacent fragments only when both coordinates are continuous`. Fold 57 `keeps known selection ownership but refuses a repeated range in either direction` + 67 `refuses a second included path bound to the same live document`. Extend `chapterNavigation.scient.test.ts:6` with 129 `does not silently clip a source line around an expanded input`. | 4 | — | One coordinate conversion API and one ambiguity contract. Preserve unique read/write permission and stale-snapshot checks. |
| [latexStableOpening.scient.browser.test.tsx] | **Fold** 24 `advances through pending previews and rechecks earlier retries before opening` + 50 `checks replacements and parked hosts even when the waiting position disappears`. Extend 438 `resumes a hidden opening and refreshes equal-width running marks` with 75 `refreshes reference targets when only the project's completeness changes`, toggling completeness on the same editor. Extend pagedGlue 466 with 288 `keeps a settled page plan for a short edit and reflows a changed line count`. Extend 178 `opens once with complete pages and local ink, keeps focus outside until clicked and stays open through edits` with the useful staging assertions from 350 `batches a second concealed measurement when the layout configuration changes`. | 4 | 4–7 | Reuse the existing edit and staging lifecycles. Keep actual hidden opening, failed worker, complete reveal and no premature publication. Remove duplicate full-document mounts. |
| [latexVisualEditReadings.scient.test.ts] | **Four → one** 51 `compares every accepted source with a fresh reader` · 161 `keeps a counter command beside an edit` · 166 `normalizes neither internal repeated spaces nor the original mixed line endings` · 176 `edits again after adopting a submitted copy`. Extend `latexVisualDefinitions.scient.test.ts:19` with 143 `rechecks the outer binding and the shadow on source replacement and undo`. | 4 | — | Same fresh-reader comparison. Preserve cloned input, exact whitespace and indirect definition lookup. See the weak oracle at 121–123 below. |
| [latexProjectMapping.scient.test.ts] | **Four → one routing table** 79 `keeps ordinary edits valid in small and large assemblies` · 85 `binds only the shifted second denominator` · 99 `refuses an edit once the included file's bytes changed` · 129 `refuses physical aliases`. Extend existing `latexProjectVisual.test.ts:193` with the distinct different-offset rejection from 107 `routes only consistent edits of repeated appearances, once`. | 4 | — | Same planner and fixture. Existing 174 and 193 already verify applying once and rejecting conflicting inserts. Keep the large-assembly row where indexing differs. |
| [latexComponentEditing.test.ts] | **Six → two tables.** 18 `edits a printed heading while retaining its independent PDF bookmark` · 39 `edits a reference while retaining its header and original keys` · 59 `patches AASTeX heading, caption and formula cells without replacing table markup`. Then 75 `maps repeated paths to distinct arguments of a two-panel image command` · 103 `requires a literal caption formatter and a standard figure float` · 129 `edits figure fields while retaining the image wrapper, macro %s`. | 4 | — | All already use the same `edit` helper. Use source, mutation and expected source/null rows. Keep independent bookmark bytes, image identity and invalid wrappers. |
| [mathMacroEditing.browser.test.ts] | **Four → one** 76 `keeps a numeric fraction call when a denominator grows past one digit` · 84 `edits a slot in %s without expanding the call` · 96 `preserves a single-argument %s wrapper` · 113 `preserves the original coordinate call at slot %i`. Prune repeated equivalent macro spellings in 8 `keeps the macro spelling when editing %s at %s`. | 3 | 0–0.4 | Same `withPair`, position, insert and value check. Keep real MathLive for editable slots, leaving a call, restored fields, ambiguous arguments and built-in adapters. |
| [latexSourceOnlyBlocks.test.ts] | **Fold** 28 `edits around endnote, code and label wrappers without expanding them` · 45 `reads margin notes as a retained call and edits the nearby paragraph` · 105 `keeps a closed page setup with its dimension while editing what follows`. Fold 73 `accepts paired heading helpers only with the correct saved target and star` + 91 `reads a section with a literal style and unchanged title grammar`. | 3 | — | Shared `edit` helper and wrapper-preservation contract. Keep explicit source-piece Apply at 36 and theorem title protection at 50. |
| [latexDocumentRedefinitions.test.ts] | **Fold** 643 `keeps a skipped, unbalanced dedication together and does not draw material after document end` + 686 `respects %s after recovering a skipped group`. Fold 661 `bounds font declarations only when used as a complete metadata field` · 673 `requires a closed, non-escaping group for local syntax changes` · 696 `tracks private helpers and literal starred environments to the first use`. | 3 | — | Common safe/unsafe projection outcomes. Keep executable effects and unmatched scopes. Remove redundant unsafe spellings within the same branch. |
| [latexProjectContext.test.ts] | **Four → one setup table** 15 `scopes the APS comparison commands to REVTeX and respects local overrides` · 24 `only reads optional defaults and conditionals with an exact supported template` · 50 `copies a known macro at the point of a literal let and allows an explicit reset` · 64 `keeps unknown, conditional, recursive and unresolved aliases opaque`. | 3 | — | Same macro scanner. Preserve supported, unsupported and shadowed results. Keep the independent visual locking and missing-include tests. |
| [fileSurfaces/latexSurfaceImports.scient.test.ts] | **Delete** 11 `starts both imports before either resolves and joins the same loads` and 70 `respects explicit modes, stored Split side, legacy choices and source reveals`. Fold 41 `allows demand to retry a failed preload, joined %s` + 57 `does not retry failed speculation on its own or repeatedly retry demand`. | 3 | — | Speculative-import scheduling and preference matching are implementation-level. Keep the failed-preload recovery that can prevent opening. |
| [mathFieldMountQueue.browser.test.ts] | **Four → one** 32 `yields passive previews after composer input without delaying a direct click` · 54 `admits a preview even during continuous adjacent input` · 71 `keeps FIFO ties, cancellation and newly visible work within a burst` · 86 `reorders queued hosts on observation changes and removes explicitly flushed work`. Keep click priority, eventual progress and cancellation. Remove exact 149/150 and 249/250 boundaries and full queue ordering. | 3 | 0–0.2 | Threshold and ordering tweaks. Preserve the no-starvation regression. |
| [protectedTables.scient.browser.test.tsx] | **Delete browser file, retain one unit table** from 15 `rejects unknown drawing definitions and incomplete or unsupported coordinate pictures` · 24 `reads double rules, partial rules and a protected multirow without executing commands` · 52 `sketches bounded numeric graph loops, rejecting partial or unbounded drawings` · 68 `draws static named vertices and rejects incomplete or unsupported paths`. | 3 | 0.2–0.8 | `drawingPreview` and `coordinateSketch` return a result or null without mounting. Preserve unsafe-command, bounded-loop and invalid-path rejection. Drop screenshots, border styles, circles and line positions. |

### Two-case savings

| File | Action and exact titles at head | Cases saved | Estimated seconds saved | Keep-bar reason |
|---|---|---:|---:|---|
| [markdownEditor/persistence/markdownPersistenceRegistry.test.ts] | **Extend recovery 214** with the exact bytes and pending-state assertions from 101 `shows a locked TeX write as pending and saves the exact bytes on explicit retry`. Fold 775 `keeps both versions of %s on restart and binds both choices to a fresh read` + 888 `holds a waiting TeX conflict through retry and rejects stale choices` into a conflict table with live/reopened and local/disk resolution rows. | 2 | — | The two retry fixtures classify their injected failure as terminal. Recovery 214 additionally checks pagehide durability and cleanup. Preserve both conflict-resolution outcomes and restart. |
| [latexEquationReferences.test.ts] | **Three → one** 352 `uses first citation order across files, hiding comments, literals and uncited entries` · 364 `updates the visible metadata, excludes ambiguous keys and sorts plain by author` · 373 `uses the compiler's printed list while it covers the cited keys`. | 2 | — | Same `make` and `read` fixture. Retain citation-order, ambiguity and compiled-list fallback branches. |
| [latexProjectVisual.test.ts] | **Fold** 1062 `keeps the root manuscript when an included header opens another document` + 2130 `keeps a header that hides the document boundary out of the manuscript and watches it for repair`. Delete 2066 `reads the generated bibliography beside a .%s root`. | 2 | — | Same root-boundary rejection and repair. The `.bbl` helper is a one-line extension substitution. |
| [latexNaturalMeasurement.browser.test.ts] | **Delete** 11 `reads the winning glyph only once on an uncached line break` and 70 `preserves the combined skip when remeasuring a proof without its preceding theorem`. | 2 | 0–0.2 | Synthetic `getClientRects` call counts and CSS margin positioning. Keep 33's real warm/cold comparison across remount and resize. |
| [latexPagedGeometry.test.ts] | **Fold pairs** 10 `agrees with the full scan for overlaps, ties, empty lines and gaps` + 27 `looks up a page without visiting all earlier ranges` · 44 `matches source-order scans across columns, equal tops, midpoints and empty ranges` + 74 `defers the top index, shares it across lookups and respects remapped positions`. | 2 | — | One correctness and complexity guard per lookup API. Keep sublinear access bounds. |
| [ScientLatexSurface.session.browser.test.tsx] | **Delete** 678 `keeps the editor mounted on dock changes and calls the latest handlers` and 725 `keeps the new document's file actions when replacing a keyed surface`. Keep 754 `protects typing before the header paints without remounting Visual`. | 2 | 0–0.5 | Mocked child props and callback registration checks. 754 exercises actual pending-input bookkeeping. |
| [feedback.scient.test.ts] | **Three → one** 4 `bounds mounting under sustained adjacent input, then restores normal growth` · 18 `limits the first slice after a slow handler outlasts the quiet period` · 24 `yields once to a queued key before dispatch without starving either pass`. | 2 | — | One scheduler. Keep eventual progress and recovery. Avoid pinning every intermediate time. |
| [latexMacroComposition.test.ts] | Extend 24 `maps and edits only banner argument %i when both spellings match` with the source assertions from 8 `draws the helper's bold paragraph and keeps the outer banner as the source`. Move 54 `declines the banner layout when $reason` into the `latexMacroLayouts.test.ts:128` rejection table. | 2 | — | Same composition reader. Keep repeated-argument location and helper shadowing. Drop bold styling. |
| [latexProgressiveLoading.test.ts] | **Delete** 5 `caps a slow opening slice even near the end of a large document` and 25 `sizes a reopened block once and rechecks a replacement at the same position`. Retain 15 `shares parsed nodes only between the same schema and immutable projection`. | 2 | — | Exact scheduling constants and `JSON.stringify` invocation counts. Schema separation has a real correctness consequence. |
| [latexSelectionSession.browser.test.ts] | **Delete** 75 `hands selection to a nested field without restyling the whole paper`. Fold 248 `does not reuse a stale native anchor on a stationary click across an object` + 262 `ignores a slight wobble but keeps a deliberate drag after reversing direction`. | 2 | 0–0.3 | CSS attributes, overlay coordinates and movement threshold. Retain stationary selection and deliberate reversal. Strengthen 248 as described below. |
| [liveLayout.scient.test.ts] | **Delete file** 12 `uses the mesh body measure after geometry, retaining local group scope` · 20 `lets later geometry and explicit paragraph settings take precedence`. | 2 | — | Exact Visual margins, paragraph gaps and dimensional conversions. Neither exercises writing source or compiling a PDF. |
| [liveReflow.scient.test.ts] | **Delete file after extending** `latexPagedFlowReuse.scient.test.ts:17` with 10 `reuses converged sheets across split and join with shifted indices`, and existing `latexPagedFlow.test.ts:92` with 24 `releases the page's shrink budget when deleting the tail`. | 2 | — | The same planner already has incremental-versus-fresh and tail-deletion guards. Preserve the `shrink` row alongside the existing `gapShrink` row. |

### Remaining cuts and row pruning

| File | Action and exact title at head | Cases saved | Estimated seconds saved | Keep-bar reason |
|---|---|---:|---:|---|
| [LatexVisualEditor.pagedGlue.browser.test.tsx] | Delete 302 `reserves a page footnote after a passive macro in the same line`. Extend 466 with the stable-opening short-edit assertion above. | 1 | 0–0.4 | DOM placement. Existing `latexPagedFlow.test.ts:155` covers footnote reservation. Keep 373's hit-position and exact undo regression. |
| [sourceSessionHistory.scient.test.ts] | Fold 98 `rejects a skipped or unsafe version %o` + 114 `refuses pending input, ambiguous owners, wrong paths, stale projections and ABA`. | 1 | — | One eligibility contract. Retain checks both before recording and before taking an inverse. Preserve all different owners, versions and paths. |
| [latexMathFieldEdit.browser.test.tsx] | Extend `mathReadingNodeView.browser.test.tsx:426` with 376 `hands the keyboard to the mounted field in the pointer task`. Observe synchronously at pointerdown, before the next input. | 1 | 0–0.5 | Current standalone case checks focus only. The two-open-formula test proves the actual key reached the correct formula. Preserve synchronous timing there. |
| [LatexVisualEditor.experience.browser.test.tsx] | Delete 253 `shows one footer return after a reference jump and dismisses it on the next click`. | 1 | 0–0.4 | Footer visibility, focus and dismissal. Actual destination tracking has `useLatexReferenceState.browser.test.tsx:48`. |
| [mathReadingPreview.test.ts] | Delete 12 `warms one idle seed without posting work or recreating it for input`. | 1 | — | Counts fake document appends and fake worker messages. Retain cancelled-subscriber and bounded queue delivery at 65,216,237. |
| [visualProcessing.test.ts] | Extend 78 `uses the warming worker only for the latest uncancelled request` with the no-document-before-demand assertion from 67 `warms one idle worker without posting a document and retires it`. | 1 | — | One worker lifecycle. Drop the artificial 30-second retirement assertion. Keep malformed reply and cancellation recovery. |
| [latexCorpus.scient.test.ts] | Fold 39 `keeps a drawing grid out of cell math without changing its source during nearby edits` + 59 `exposes the complete drawing source while retaining adjacent editable math`. Add the protected drawing fixtures removed from the browser suite. | 1 | — | Same literal drawing preservation and adjacent edit. This is the lowest useful layer. |
| [latexScientificStructure.scient.test.ts] | Extend `latexLabelInventory.test.ts:22` with 40 `lists a reference whose label is missing`. | 1 | — | Inventory behavior belongs beside its existing new-key check. Keep manual bibliography insertion and refusal separate. |
| [latexScientificSymbols.test.ts] | Fold 41 `edits around quantities and discretionary breaks while retaining exact spelling` + 56 `keeps styled symbols as single, source-preserving glyphs`. | 1 | — | Both use `checkFormula`. Retain unsupported-symbol refusal. Remove exact rendering substitutions. |
| [fileSurfaces/chatPendingGuards.browser.test.tsx] | Use one fixture with independent Chat and Panel children for 31 `keeps chat still while a live document blocks close and global navigation` + 97 `shows pending and attention in the panel while close waits`. | 1 | 0–0.2 | Same registry publications. Keep surface, path and global navigation guards and refusal to close after attention. |
| [latexFigureCaptions.scient.test.ts] | Fold 27 `keeps a subreference and drawing verbatim when editing the second panel` + 40 `edits only the caption lead and keeps the original panel target`. | 1 | — | Identical fixture and patch API. Keep both allowed edits and every distinct protected-target rejection. |
| [latexMathFieldEdit.test.ts] | Extend 173 `saves %s, spelled %s, edited to %s` with expected-null rows from 201 `refuses a wrapper whose place in the source is not certain`. | 1 | — | Same three input strings and result contract. Keep the new fraction, limit, script, inverse and ambiguous-wrapper behaviors. |
| [latexPagedFlowReuse.scient.test.ts] | Extend 17 `reuses placement across owner replacement, split, join, wrapping and breaks` with 41 `retains placements for unchanged geometry and matches fresh flow after wrapping`. | 1 | — | Same lookup and fresh-flow oracle. Preserve fresh owner binding, wrapping and bounded visited units. |
| [latexProjectContextMatch.scient.test.ts] | Delete 50 `deduplicates agreeing edits and refuses competing appearances`. | 1 | — | Direct duplicate of `latexProjectVisual.test.ts:174,193`, which also reassembles the project and checks the root remains unchanged. |
| [latexScientificParts.scient.test.ts] | Fold 4 `keeps %s in its own source range` + 20 `keeps nested captions and refuses mismatched environments`. | 1 | — | Same source-range classifier. Keep a nested range and mismatched end, with one example per distinct structural role. |
| [liveIncremental.scient.test.ts] | Fold 44 `keeps both neighbouring nodes through a longer denominator` + 50 `widens on a changed declaration and a scoped redefinition`. | 1 | — | Both use `compare`. Preserve the narrow edit and widening rows, offsets and unchanged protected source. |
| [components/files/FilePreviewPanel.scient.browser.test.tsx] | Delete 969 `starts Visual imports only during an authorized pending workspace TeX open`. | 1 | 0–0.3 | Observes a mocked speculative import. The operation being checked imports client code. It does not establish permission to read or publish a document. |
| [latexDocumentLayoutSettings.test.ts] | Delete 120 `reuses an exact layout prefix without trusting a partial or commented opener`. | 1 | — | Cache identity and Visual margin calculation. No authored bytes or build result under test. |
| [latexLibraryCitationTyping.browser.test.tsx] | Delete 109 `shares the opening read across fields and reads again after a Library update`. | 1 | 0–0.2 | Mock invocation count. Existing 170 `offers a source added to the Library while the document is open` actually verifies the new citation candidate appears. |
| [latexTableEditingGuides.browser.test.ts] | Delete file, 4 `keeps unchanged table guides on scroll and refreshes them after a resize`. | 1 | 0.1–0.5 | Scroll/resize styling, SVG attributes and measurement calls. |
| [mathEquationNumbers.batch.browser.test.ts] | Delete file, 4 `measures sibling displays before moving tags and drops a cancelled display`. | 1 | 0.1–0.4 | Exact percentages and internal measurement/write ordering. Use performance evidence for this optimization. |
| [useLatexSourceRecovery.browser.test.tsx] | At 174 `recovers one interrupted %s over changed disk`, keep only the fraction payload with the mixed endings and opaque suffix. At 214 `retains a failed save through retry until the exact source is acknowledged`, absorb registry 101's byte and pending assertions. Strengthen 233 `does not reopen a superseded denominator after undo and an immediate twin edit (%s)`. | 0 | 0–0.2 | Recovery treats the payload as opaque text. Keep all three publication orderings, concurrent-window replacement, genuine external change and in-flight undo. |
| [LatexVisualEditor.statementLabel.browser.test.tsx] | At 80 `edits the body and label after moving a theorem titled %s`, retain only `Group $C_n$`. Keep 150 `undoes a new bold paragraph above a labelled theorem`. | 0 | 0.4–2 | One moved-label interaction, with the more demanding title. The undo regression exercises a different lifecycle. |

**Arithmetic check:** 20 + 14 + 8 + 6 + 3×5 + 5×4 + 7×3 + 12×2 + 21×1 = **149**. Two further files save runtime without reducing declarations.

## 2. The three slowest browser files

### A. `mathReadingNodeView.browser.test.tsx` — reported +36.6 s

This is the first file I would tackle.

Its 24 added declarations expand to **47 individual invocations**, including the five assigned failing tests.

The cost comes from:

- Lines 1037–1090 mount a full React/Tiptap editor, set a viewport, wait for every preview and await fonts before switching to fake timers.
- Lines 52–60 unmount, inspect recovery and query IndexedDB receipts on every fixture.
- Lines 408–424 wait for an actual browser `IntersectionObserver` callback.
- Lines 150, 184 and 306 alone mount **20 editors** for formula variations.
- The `600` and `4000` admission-clock advances are fake time. Removing those numbers is unlikely to yield corresponding wall-clock savings.

**Cheapest structural change:** replace the five positive click-and-publish declarations named in the table with one input table containing five actual browser rows.

| Keep mounted | Why |
|---|---|
| Ordinary display fraction | Immediate physical click and first key |
| Aliased fraction inside a grouped alignment | Alias survives real admission and serialization |
| Nested optional call | MathLive places input in the right nested argument |
| Diagram object | Diagram-specific hit coordinates and arrow preservation |
| Second row of a labelled alignment | Physical row selection |

Move the other spellings into `mathMacroEditing.browser.test.ts`, `latexDisplayMathEnvironments.test.ts`, `latexMathFieldEdit.test.ts` and `latexScientificSymbols.test.ts`, using their existing declarations.

Keep the independent live matrix case at 262. It verifies a second key after publication while the field is still active.

Keep the receiver races at 360 and 426, the Alt+= insertion at 471, both outcomes at 494, composition/paste at 536, the distinct unplaced-input paths at 617, visible-range deletion at 753, exact twin undo at 785 and composition across refresh at 880.

I would also remove the `heldInk` mock at lines 725–739 once the other builder removes its only delayed-result experiment. It currently wraps the preview implementation for the entire file.

**Expected result:** about 21 added browser invocations instead of 47 after both sets of cuts. The remaining tests mutate admission and ownership state, so I would avoid sharing their editor across independent tests.

### B. `latexCorpus.scient.browser.test.tsx` — reported +21.8 s

The 33 declarations expand to **47 invocations and approximately 51 editor mounts**. The helper at lines 42–87 creates React state, a complete visual owner, DOM container and editor on each call. Several tests reopen an editor or iterate over two documents. Many then wait for real rendering and dispatch keyboard or CDP events.

**Cheapest structural change:** remove the redundant drawing and layout mounts first. Retain one exact float-source interaction and one protected code-source interaction. If combining their read-only checks, put both objects in the same document and restore selection between them.

Then prune the large existing tables:

| Declaration | Current rows | Recommended rows |
|---|---:|---:|
| 452 `places a caret after %i nearby independent single clicks` | 2 | 1 |
| 645 `selects math across the prose boundary %s (display %s)` | 7 | 3 |
| 830 `pastes the labelled transition matrix (%s)` | 5 | 2 |
| 878 `pastes a copied reference with its display between words (%s, spaced %s)` | 4 | 2 |

For selection, retain an inline boundary, a display boundary and a drag from active math. Assert clipboard contents and unchanged source. Remove overlay rectangle positioning.

For matrix paste, retain one fresh plain-text paste and one collision with an existing label. For reference paste, retain custom MIME with spacing and plain text without spacing, preserving exact undo. The two formats and the two spacing outcomes remain exercised.

The pure rectangle helper at 593 has **no browser dependency in the tested function**. Its malformed input, locked cell and input immutability checks belong in unit tests.

Keep the compound insertion/undo case at 507, phantom undo at 568, immediate key at 615, and inline math ownership in a macro grid at 914. Those are useful browser boundaries.

### C. `latexStableOpening.scient.browser.test.tsx` — reported +9.7 s

This new file loads the full editor and stylesheet graph. Six tests mount editors. The expensive fixtures include:

- Line 178 constructs 36 distinct formulas, awaits complete rendering, then drives math, prose and table edits.
- Line 350 constructs 30 explicit pages and 30 formulas, observes DOM mutations, waits for all previews, triggers a second layout and checks the resulting geometry.
- Line 288 forces a new line count after an ordinary edit.
- Line 438 waits for a hidden host to become visible and then updates running marks.

The production [opening hook] waits for fonts, pagination, previews and three stable frame observations. Repeated mounts therefore have a genuine browser cost. The 15–20 second polling limits are ceilings, not mandatory sleeps.

**Cheapest structural change:** use a single staged document for the complete-reveal and concealed-invalidation assertions. Reduce the repeated formulas to the smallest fixture that actually traverses the staged-loading path. Keep one deliberate second measurement and confirm no surviving staging copy, no publication and one reveal.

Keep the worker-construction failure at 125 independent. Its fallback is a realistic failure to open. Keep the hidden-host resumption and toggle the completeness prop on that same mounted editor, so the reference invalidation still proves a same-editor transition.

The cursor tests at 24 and 50 could ultimately move to unit level with a small live-collection fixture. That is optional. Their direct DOM operations are cheap compared with the full editor mounts, and duplicating browser collection semantics in a mock would bring little benefit.

## 3. Totals and exception

| Stage | Net declarations |
|---|---:|
| Verified current head | 357 |
| Proposed trims | −149 |
| **After this list** | **208** |
| Separately assigned failing-test removals | −11 |
| **Before remaining feature cleanup** | **197** |
| Gate | 100 |

I have not credited an exact additional count for the two feature removals. In particular, the current Fit width declarations replace two existing base declarations. Restoring those base tests and deleting them altogether have different net effects.

### Timing estimate

| File group | Last reported added time | Estimated saving |
|---|---:|---:|
| Math reading node view, including already-assigned deletions | 36.6 s | 17–24 s |
| Corpus | 21.8 s | 13–16 s |
| Stable opening | 9.7 s | 4–7 s |
| Statement labels | 2.0 s | 0.4–2 s |
| Other files combined | 12.7 s | 0–3 s |
| **Total** | **82.8 s** | **34.4–52 s** |

**Projected remainder: approximately 31–49 seconds.** This is a planning estimate from mount counts and fixture structure. The individual small-file savings should not be summed as guaranteed gate credit.

The gate charges an existing file only above 2.5 times its recorded weight. For example, the recorded weight for `mathReadingNodeView.browser.test.tsx` is 2.252 s, so its noise threshold is 5.63 s. For `LatexVisualEditor.statementLabel.browser.test.tsx` the weight is 0.725 s and the threshold is about 1.81 s. Removing a single expensive row there could remove its entire measured growth contribution.

I would leave `LatexVisualEditor.pendingFields.browser.test.tsx:161,265` intact despite its reported +2.6 s. Explicit save, background conversion and superseded prose checkpointing protect different ways that unpublished author input can disappear.

### What the remainder protects

The retained cases protect exact authored LaTeX across physical file ownership, macro and equation edits, protected source, clipboard transformations, checkpoint recovery, outside changes, publication conflicts and undo. The remaining browser coverage exercises real MathLive input, selection, editor readiness and persistence handoffs where pure source transformations cannot establish that the author's input reached the intended document.

Suggested PR description line:

> Test growth: LaTeX Visual adds source-preserving editing across equations, macros and included files, with focused regressions for lost input, stale writes, recovery, conflicts, exact undo and PDF-sensitive source changes.

The required owner label is `test-growth-ok`.

## 4. Weak assertions and mock-driven tests

I found **no whole retained test that I can confidently demonstrate is mathematically incapable of failing**. I did find several assertions that cannot establish the behavior claimed by their titles.

| Location | Problem | Recommendation |
|---|---|---|
| [latexSelectionSession.browser.test.ts:248–259] | `does not reuse a stale native anchor on a stationary click across an object` begins with an empty editor selection and asserts an empty selection plus unchanged document after synthetic pointer events. A no-op implementation can satisfy those assertions. | Seed an actual stale native anchor, establish that the editor and DOM selections differ, then assert the exact resulting position. Fold with the drag case. |
| [latexVisualEditReadings.scient.test.ts:121–123] | The emptied-paragraph expected source comes from another call to `apply` on the same mutation. Both paths can lose the same text and agree. | Supply the expected source literally. Keep the independent fresh-reader comparison. |
| [useLatexSourceRecovery.browser.test.tsx:265–273] | The coalesced and second-undo variations use the product's current draft as the expected disk value. A wrong draft that saves consistently could pass. | Derive the expected value from the test's `twin`, `original` and typed `278` inputs. Assert both the lease and disk against it. |
| [latexLocalSource.scient.test.ts:48] | `raw.replace("sample", "other")` changes nothing in most rows. The assertion repeats the read-only check on identical input. | Only run it for fixtures containing `sample`, or supply an explicit changed string per row. |
| [latexCorpus.scient.browser.test.tsx:862] | The equation-only branch checks `result` contains `"A"`. That does little to prove preservation of the left paragraph. | Assert the exact left and right text or full source after the split. |
| [latexCorpus.scient.browser.test.tsx:988–1021] | The poster and slide titles claim placement and width preservation. Their assertions check text, source and panel existence. They never measure the claimed placement. | Delete these browser declarations. Preserve the exact wrapper edits in the existing macro layout table. |
| [latexLibraryCitationTyping.browser.test.tsx:109–119] | Only verifies the number of calls to a mocked Library reader. The returned entries could be ignored. | Delete. Existing line 170 checks the newly added entry is actually offered. |
| [ScientLatexSurface.session.browser.test.tsx:678–751] | One case manually invokes captured mocked-child callbacks. The next checks callback shapes after changing the React key while supplying the same lease and disk source. Neither verifies an actual new document's file action. | Delete both. Retain the real pending-state protection at 754. |
| [mathReadingPreview.test.ts:12–27] | The fixture replaces MathLive, Worker and document. The asserted append count proves an implementation choice about the fake DOM. | Delete the warm-seed case. Keep the protocol and cancellation cases. |

One further qualification concerns the locked-write test at [registry line 101]. Its fixture maps every non-conflict error to `terminal` at line 71. Consequently, injecting an error with the message `EBUSY` does not exercise the production classification of a locked file. The proposed consolidation preserves its actual retry guarantee.

I would retain the worker-error, duplicate gesture, quota failure and stale-revision tests despite their use of controlled failures. They exercise production decisions after the injected error and assert recoverable bytes, publication refusal, ownership or continued operation.

**Qualification:** this was a pinned, read-only source audit. I made no changes, ran no tests, builds, type-checks or apps, and accessed no GitHub write operations. The declaration counts are verified. The timings remain estimates requiring CI confirmation.

PR https://github.com/ScientFactory/scient-desktop/pull/1676, head 72f4cf497c847b0bd0a195435ff8c15884466b84, checks and reviews not queried, prior test-growth failure supplied in the brief.
