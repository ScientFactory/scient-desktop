# Previous Visual behavior reference

This is the December 2026 record of the previous editor. Use it to look up
earlier interaction decisions and edge cases when investigating a regression.
Names of components, limits and claims of support below describe that version.
For the current code and verification requirements, see [Visual editing](scient-latex-visual.md).
The [placement record](../design/editing-commands-placement.md) owns menu decisions.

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
it before a new pointer choice in the paper. Dismissal must not insert a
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
package scans, including the shared lexer in `scient-document`, skip their payload.
`scanLatexLiterals` returns the masked source and flags inline code with no
known end in one pass. An uncertain span blocks label renaming and opening the
root file in Visual. An affected include stays in source and marks the project
incomplete. Inline `lstinline`/`mintinline` whose escapes are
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
For ordinary text insertion, `latexWritingKeys.ts` checks the live text endpoints
against the focused editor before the edit enters history. This lets Undo restore
the clicked position even when typing follows the click immediately. Composition
keeps its own selection.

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
