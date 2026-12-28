# Scient rich Markdown editor

Status: Draft
Owner: Yaacov
Created: 2026-08-23
Last updated: 2026-12-22
Purpose: Markdown editing authority, implemented behavior, limitations, and qualification.
Doc type: Current implementation

Main's 2026-08-30 reconciliation recorded the architecture and product contract
as accepted. That recorded acceptance is retained; Draft identifies this updated
current-implementation reconciliation, not a withdrawal of the contract.

This document owns the Markdown editor's architecture, implemented source model,
and qualification boundaries. The paired views, history, rendering and recovery
sections describe the Markdown continuity change. The previous full review
was on 2026-11-10 against `8006e7bbdab5d2a724a628a2f3c4d3c6d81821ea`. Historical foundation
research and required outcomes are identified separately. Requirements below are
obligations, not blanket claims that every interaction or platform has passed.
The [document architecture](./scient-documents.md)
connects this format owner to other engines; [saving workspace files](./scient-file-saving.md)
owns publication and recovery details, and [Markdown Help](../user/markdown.md)
owns user workflows.

## Current capability and boundaries

Writable `.md` and `.markdown` files have a rendered ProseMirror editor
and the ordinary Source editor, leasing one accepted-source persistence owner.
A complete read-only document in Files uses the same controller in read mode for
selection and reveal in chat, without opening a save session. MDX and truncated
previews use other read/source paths. Formatting chrome can be collapsed without making a
writable rendered document read-only. The controller's internal `read`/`write`
mode names are not a second public four-mode switch.

Rich prose, headings, lists/tasks, GFM tables, links/wiki links, images, footnotes,
citation syntax, math, code, scientific fences, and exact-source islands exist.
Citation keys are not a claim of bibliography resolution or LaTeX citation parity.
The editor reads local font sizes and families from `<span style="font-size:12pt">` and
`<span style="font-family:'Name'">`. Names come from the shared font catalogue.
It also reads `<u>`, `<sub>`, `<sup>` and `<span style="font-variant:small-caps">`.
The tokenizer rule `scient_style_tag` reads all these tags; which pairs count is decided by
`readMarkdownStyleTagPair` in `packages/scient-markdown/src/styleTags.ts`, shared with the
source ledger. A block containing a style tag pair that cannot be read faithfully, such as
nested spans of the same kind or content that leaves `*`, `~`, `_`, a bracket or a link
destination open across the tag, remains editable as source.
A block nested deeper than `MARKDOWN_NESTING` (49 lists) also stays source, because markdown-it
drops what lies below its limit.
Whole-document font choices use the `fontsize` and `mainfont` keys in YAML front matter.
Mark rank is `link`, `font_size`, `font_family`, then `underline`, `subscript`, `superscript`,
`small_caps`, then `em`, `strong`, `strike`, `code`. None of the HTML-tag marks is `mixable`,
so the writer nests them in that order and an emphasis delimiter never touches a tag inside a word.
Both editors share caret-word targeting, selection values and size steps in `writing/fontTarget.ts`.
At a change of style, the live Markdown document and writer apply the same whitespace rule
in `unstyleBoundaryWhitespace`. Links and code retain their whitespace. The writeback
guard checks the reopened text and marks. Font commands skip inline code and ignore
whitespace-only text when reading a selection. Shared menus, math commands, renderers and footer components
do not merge the Markdown and LaTeX grammars, document models, or undo histories.

Source preservation is bounded. Unchanged ledger ranges are reused exactly;
changed blocks may normalize, and representability checks can refuse a rich edit.
The refusal retains live input in memory and blocks publication until corrected
or undone. It does not protect that input against restart. Whole-document semantic
fidelity is an acceptance target. The 2026-10-23 issue audit's real-parser model probes reproduced
duplicated adjacent numbered or bullet lists becoming one list after reparse.
The image-completion transaction can also replace a neighboring selectable raw
or math atom at an insertion gap. These are historical model-level reproductions, not fresh runs at this baseline; complete
mounted command/upload/save flows remain unqualified. Focused equation, citation
and footnote fields show outside changes and map their caret. The mounted tests
cover an outside edit during composition and the next keystroke after an update.

## Outcome

The accepted direction is a file-native scientific writing surface in which the rendered document is
the editor. Opening the formatting controls or placing a caret must not replace the document,
change its layout, serialize its contents, or write the file. Markdown files on disk remain
authoritative, agent-editable, and portable outside Scient.

The finished experience must be suitable for sustained scientific writing rather than only
demonstrating that plain text can round-trip through a rich-text component.

## Keyboard integration

Keyboard settings and context dispatch follow
[the shared keyboard contract](./scient-keyboard.md). ProseMirror handles rendered
transactions, including edits from math input tools. The document session owns
undo and redo for accepted edits across Rendered and Source.

## Product principles

1. **The file is the document.** No opaque database or vendor service owns canonical content.
2. **Reading and writing are one surface.** The rendered document is directly editable in place.
3. **No action means no mutation.** Opening, previewing, focusing, switching presentation, or
   closing an untouched file cannot change its bytes or revision.
4. **Preserve what Scient did not change.** User transactions patch the smallest safe source
   ranges; untouched Markdown, whitespace, delimiters, comments, and front matter remain intact.
5. **Rich when possible, source when necessary.** Unsupported syntax becomes an editable source
   island. It never disables rich editing for the rest of the document.
6. **Minimal chrome, complete behavior.** Ordinary writing needs a caret and contextual controls,
   not a permanent ribbon. Advanced commands remain discoverable through selection, slash menus,
   and keyboard shortcuts.
7. **Local, ownable, and durable.** Runtime editing has no paid API, hosted SDK, or network
   dependency. Dependencies must use permissive licenses and be replaceable behind Scient-owned
   adapters.
8. **Remote-safe and conflict-honest.** Use the same typed operations across local and remote
   connections and preserve external edits. Current publication and history limits are recorded
   in [saving workspace files](./scient-file-saving.md); this principle does not establish atomic
   compare-and-swap against arbitrary external programs.
9. **Scientific content is first-class.** Math, code, tables, figures, citations, diagrams,
   visualization specifications, RTL, and mixed-direction text are part of the core contract.
10. **Upstream stays recognizable.** Scient logic lives under owned modules; inherited T3 files
    contain only narrow mounts and typed wiring protected by seam tests.

## Required user experience

### Document states

The historical Read/Write/Source/Split proposal is retired. The file panel exposes two
presentations:

- **Rendered (eye on):** the rich live-preview surface, always editable on click. No state to
  enter or leave; editing controls appear only while a separate chrome toggle is on.
- **Source (eye off):** the inherited text-file editor. No second Markdown session or
  Markdown-specific source mode exists behind it.

The eye preference is global (`t3code.renderMarkdown`) and a line reveal still wins
over it, since the revealed line only exists in source. There is no split pane and no second
Markdown source editor; exact-syntax work happens in the inherited source view or an inline source
island. Presentation controls never create a document transaction, and switching the eye or
formatting controls preserves scroll and selection where the surfaces allow.

### Switching while editing

A writable file has one accepted source and edit version. The panel asks
the switch to show a view. The current view owns input until the other one
can represent that version. If the writer edits during preparation, the
switch checks the new version before transferring focus. A cancelled switch
leaves the original view in charge. An unfinished composition or refused
rich edit stays in the view that owns it. No disk round trip is required.

Selections travel through UTF-16 offsets in the original source. A line
reveal takes precedence over a stored scroll position. For a code fence,
equation or standalone image caption, verify the field text against its
source before transferring the caret. A CRLF pair in the file occupies one
position in a textarea. If the exact mapping is ambiguous, keep a position
at the node or the start of the code field. Never search the document for
a matching phrase to choose between identical paragraphs.

### Minimal interaction model

- The file header keeps `main`'s eye toggle contract (the source/rendered control and
  `t3code.renderMarkdown` preference). Formatting controls live in the rich surface and remain
  collapsed until the user opens them or begins editing.
- The editing controls provide text formatting, lists, headings, links, and an overflow home for
  block insertion and less common actions. The row, its buttons, menus and overflow are the shared
  kit in `apps/web/src/scient/writing/dockChrome.tsx` (styles in `dockChrome.css`), which the LaTeX
  Visual editor also uses. Command names and icons that both editors offer come from
  `writing/commandNames.ts` and `writing/commandIcons.tsx`. Insert is the shared
  `writing/InsertMenu.tsx`; Markdown supplies its own items and arrangement. Find and replace
  is the shared `writing/ScientFindBar.tsx`, shown under this row. **Document** is the last menu and ends with
  **Keyboard shortcuts**, which opens the writing shortcuts dialog. Shortcut presentation helpers
  live in `apps/web/src/scient/keyboard/presentation.ts`.
- A thin footer (`ui/ScientMarkdownFooter.tsx` over the shared `writing/DocumentFooter.tsx`) is
  always present under the document: one 28px line, so selecting something never moves the
  document. Its left side holds the options of the selected object, which today means a table.
  Its right side shows where the caret is ("Heading 2", "Table · row 3, column 2") and the word
  count ("1,284 words", or "12 of 1,284 words" while text is selected).
- Table insertion opens the existing nested-menu surface with a compact 8-by-8 visual size picker.
  Pointer hover and two-dimensional keyboard focus preview the selected rectangle without touching
  the document. Approaching an edge expands that axis progressively, up to 15-by-15. The card grows
  normally toward its initially chosen side, which is locked for that open session. When that side's
  available inline space is exhausted, the card stays still and only the grid scrolls horizontally,
  automatically revealing each new column. Rows always expand the card and never enter a vertical
  picker scroller. A popup initially placed to the left mirrors its trigger-facing origin and
  physical arrow movement. Pointer movement may continue selection for two-and-a-half cell pitches
  beyond the bottom or horizontal growth edge, so a fast pointer can reveal crossed rows or columns
  without waiting for every new cell to mount. This continuation is movement-driven and bounded:
  it stops immediately when the pointer stops or leaves that narrow region. Activation inserts the
  chosen size as one normal editor transaction. The ordinary `table` and slash commands retain the
  stable 3-by-3 default.
- In Rendered, ordinary and wiki links open with primary click after the pointer interaction is
  known not to be a drag or double-click; Command/Ctrl-click opens immediately. Both remain
  drag-selectable. Right-click/two-finger click selects the exact link and opens the app context
  menu. **Copy link** preserves the authored destination; resolvable workspace links also expose
  **Copy full path** without performing navigation. The edit action reuses the ordinary-link
  editor or searchable wiki-link picker. Wiki links also expose that picker after an exact
  selection or double-click.
  The selection-toolbar picker replaces selected prose with a link to a chosen project file.
  The Insert-menu and slash `wiki-link` commands are different: the controller runs the ordinary
  command, which inserts `[[Untitled]]`; those entry points do not open the target picker.
- An active editable table keeps one quiet, out-of-flow corner handle. Primary click selects the
  complete table. Right-click/two-finger click on that handle, or on an unselected table cell,
  opens the app table menu and reuses the existing row, column, alignment, direction, selection,
  and deletion commands. Link menus take precedence inside cells, while selected prose retains
  the platform text menu. Opening or cancelling the table menu cannot alter source or save state.
- Internal-link activation checks the exact workspace entry through a server-owned directory
  operation. When that entry is unavailable, the shared file resolver can recover a moved
  destination or route an ambiguous result to the file panel's choices. Unresolved files,
  malformed paths, failed checks, and missing same-document headings keep the current document
  open with compact feedback anchored to the link. An ordinary link outside the workspace can
  open the host file in Files. External web/mail links keep the established
  shell-opening path.
- Mermaid, Vega-Lite, and Plotly cards own their normal hover, pointer, wheel, drag, and
  double-click behavior in both the preview and rendered editor. Source editing is an explicit
  authoring action in the card's More menu or native right-click/two-finger menu; it never follows
  from ordinary chart interaction.
- Escape moves outward through nested editors and popovers in a predictable order. Enter on a
  keyboard-selected citation, math, footnote definition, or raw source island moves the caret into
  its field, so every source-like atom is reachable without a pointer. One-line citation and math
  fields leave through their physical arrow boundaries, Enter, or Escape. Field and surrounding
  prose directions are resolved independently, so mixed RTL/LTR atoms retain physical continuity;
  Backspace removes an already-empty inline atom. IME composition publishes one source transaction
  only after composition ends.
- An ordinary code block is one persistent CodeMirror surface in both read and write modes. A
  click selects that block while CodeMirror performs native caret placement in the already-mounted
  surface; selection never replaces the DOM, changes the block geometry, or requests a scroll.
  Multiline literal HTML, YAML, TOML, and unknown raw blocks reuse that source surface with an
  explicit source label; they preserve exact text and never execute HTML. Reference definitions
  remain compact one-line fields because they are not code blocks.
  Mermaid, Vega-Lite, and Plotly keep their shared rendered visual and open a separate source
  surface only through their explicit authoring action.

The persistent rendered editor owns a scoped presentation layer that tracks the established
`FileMarkdownPreview` measure, inset, type scale, rhythm, contrast, links, quotes, code, images,
and table separators. It does not mount `ChatMarkdown`, swap DOM trees, or import the global
`.chat-markdown` class: selection, caret geometry, editable tables, exact-source islands, and
source-preserving transactions remain editor-owned. Narrow parity tests read both presentations
so an upstream preview change becomes an explicit review instead of silent visual drift.

Editing-specific exceptions are intentional and bounded: authored spaces remain caret-visible;
tables stay fully editable instead of gaining the preview's collapsed-cell truncation; and
selection, source, and formatting controls appear only while interacting. These exceptions may
not alter Markdown source unless the user performs an editing command.

### Cite selected text

Rendered workspace Markdown extends the inherited composer citation workflow,
not the Sources library or the file-edit review-comment system. Assistant and
file quotes have distinct contracts and wire formats. They share the inline
composer node, optional comment UI, selection-action lifecycle, and the single
provider-input expansion boundary; assistant v1 links remain compatible.

Capture reads the live ProseMirror document and current projected source ranges.
Nested code selection belongs to CodeMirror and is translated to its containing
ProseMirror code node. This includes a rich fence only while its source editor is
visibly selected; native selections crossing a rendered diagram never substitute
the diagram's hidden source. No capture, comment, or highlighting action may
serialize, save, or replace the editor document or undo history. A quote stores
the exact selected text, original environment/workspace/path, draft-or-saved
provenance, snapshot SHA-256, and enclosing source blocks/lines. ProseMirror
positions are an optimization for that exact snapshot only. Changed-source
navigation uses conservative text/context matching; an ambiguous match must not
be highlighted.

Rich capture supports text selections, not whole non-text objects. Source mode
has its own [`SourceCitationActions`](../../apps/web/src/scient/fileSurfaces/SourceCitationActions.tsx)
adapter: it captures exact source offsets, lines, text/context and a source hash,
and marks the quote with `sourceSelection`. The Files panel also mounts that
adapter for static read-only text. Reopening those quotes selects Source and
verifies the source selection independently of ProseMirror positions. Rendered read-only Markdown in Files uses the rich selection adapter.
The separate `EnvironmentFilePreview` does not. None of these paths creates a persistent annotation store.

File navigation reuses scoped thread routes and the existing pending-save guard
before switching file panels, never a basename search in the active project.
If the original thread has moved worktrees, its captured absolute file opens
through the existing host-file path, without pretending to highlight
a matching file in the new worktree. The rendered reveal is transient and does not alter the global eye
preference. Quote payloads are persisted only with the prompt/message; the panel
does not retain a second copy across app restarts. The server expands references
once as quoted data before all provider adapters; it does not read a path supplied
by a citation or grant new workspace permissions.

### Node behavior

| Node                          | Rendered-editor behavior                                                                                         | Markdown authority                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Paragraph and heading         | Direct rich editing with stable typography; headings hold math and citations                                     | Preserve original marks and delimiters until edited                     |
| Bulleted, numbered, task list | Rich list editing; Enter/Tab/Shift-Tab change structure                                                          | Preserve bullet/delimiter style for untouched items                     |
| Table                         | Editable cells; contextual row, column, and alignment actions                                                    | GFM table with one header row; preserve cell content on save and reopen |
| Link and `[[wiki link]]`      | Underlined label; click follows, while drag/double-click selects for editing                                     | Keep explicit, reference, GFM-autolink, relative, and wiki syntax       |
| Code block                    | One persistent syntax-highlighted CodeMirror surface; write mode enables it                                      | Preserve fence marker, length, language, and metadata when untouched    |
| Inline/display math           | Typeset while inactive; compact TeX editor when selected                                                         | Preserve `$…$`, `$$…$$`, `\(…\)`, or `\[…\]` when edited                |
| Image/figure                  | Selection, alt/source details, title-backed caption, replacement and viewing controls; no width/height authoring | Use portable relative paths and ordinary Markdown where possible        |
| Citation                      | Bracketed label while reading; one always-present inline field while writing                                     | Preserve citation keys and source syntax                                |
| Footnote                      | Numbered marker navigates to one directly editable definition with backlinks                                     | Keep generated labels internal and preserve repeated-reference binding  |
| Mermaid/Vega/Plotly           | Preview-identical interactive card; explicit menu action opens source                                            | Retain the last valid render during invalid intermediate input          |
| Reference definition          | Hidden while reading; compact exact-source disclosure while authoring                                            | Preserve the complete definition verbatim until explicitly edited       |
| Other raw/unknown construct   | Persistent labeled CodeMirror source; no duplicate preview or HTML execution                                     | Preserve the complete original source verbatim until explicitly edited  |

Recognized scientific fences remain `code_block` nodes for source fidelity, selection, and nested
CodeMirror editing. Their NodeView is presentation-neutral while inactive: the same shared
Mermaid/Vega-Lite/Plotly renderer used by the established preview owns spacing, typography, and
visual chrome and receives the pointer events inside the rendered card. Only an explicit **Edit
source** action selects the node and opens the nested code surface; the rendered visual remains
mounted alongside it. The same editor-owned command backs both the More-menu item and the native
context menu, so those entry points cannot drift into separate editing behavior.

Footnotes are one paired document feature rather than an ordinary hyperlink or an editable label.
The Insert menu and `/footnote` command create a collision-free reference plus its definition in
one undo step, then focus the definition body. Reader-facing numbers follow first reference order;
repeated labels share a number and receive individual return backlinks. The definition body is its
only text surface and edits directly in place without a second box. Clicking a marker scrolls to
and focuses the definition without moving the caret into that field; clicking the body edits it.
Return backlinks expose a visible **Back to text** tooltip. The marker's
native context menu is limited to
footnote navigation, copying the internal fragment, removing that occurrence, and deleting the
definition only with its final reference. Missing definitions remain visibly non-dead and removable.

Top-level link definitions remain raw source-ledger nodes because their exact spelling is part of
the document authority. They are omitted from read presentation, as in the established Markdown
preview, and appear as compact collapsed rows in the authoring surface. Expanding a row edits the
same exact source field; there is no copied form model or definition reserialization layer.

### Image authoring

Image NodeViews keep selection, explicit details drafts, live caption input, and
asset loading independent. Selecting an image does not open metadata or write
source. An unmodified click on a standalone, locally owned image selects its node
and focuses the existing caption field without scrolling. Direct caption focus
selects the same node; one inset outline encloses the figure in both cases.
Keyboard node selection remains available without entering the caption.
A pane-constrained details panel applies changed attributes together as
one history transaction; cancellation is presentation-only. Captions use the
existing optional Markdown title and publish completed input through attribute
transactions, so the normal save, conflict, and departure machinery owns them.
The mounted native caption field retains its caret, composition, and native undo;
document-level undo of attribute input is per transaction. A native undo publishes
its resulting input normally, so a later document undo can reverse it. Clearing a focused
caption retains the field until exit. An empty caption never deletes the image.

Standalone figures reuse shared Scient viewing controls and the existing viewer.
The image figure plugin separates native text input, paste, and composition at
standalone image boundaries into adjacent paragraphs. A transaction fallback
covers DOM and programmatic text insertions; history restores original structure
without normalization. Selecting or leaving a caption does not edit source.
An explicit caption action can isolate an unlinked paragraph image from surrounding
prose, then transfer focus to the current NodeView's caption after the split.
Inline, linked, and table images retain compact layout; linked-image activation
retains ordinary link navigation. File-preview captions are opt-in and do not
change ordinary chat images. Viewing actions and load/retry state never create
save intent. Byte actions obtain fresh rooted capabilities while preserving the
native PNG clipboard and original-byte download behavior.
Shared visual utility controls expose Expand and More without a framed toolbar.
Menu-owned positioning uses a temporary handle and returns keyboard focus after
menu closure. Plotly's exploration toolbar retains its separate presentation;
Vega-Lite reset remains directly accessible alongside authored chart interactions.
Loaded inline pixels survive capability renewal; expanded viewing obtains its
own fresh URL and keeps load failures and retries local to the viewer.

Reference alt text is occurrence-local. Shared source/title changes navigate to
the actual parser-owned definition or require explicit independence. Definition
navigation follows normalized labels and first-definition precedence, including
nested definitions; nested owners use the inherited source-line reveal and
pending-save guard. Reference refresh uses attribute/node-mark updates so derived
consumer changes preserve selection. Complete alt semantics survive changed-block
serialization, while unchanged source-ledger ranges remain byte-for-byte intact.

Replacement retains the old image until validated upload completes and rechecks
the live NodeView, editor mode, operation generation, and exact immutable target
at its mapped position. Deletion, source adoption, or target edits cancel stale
completions; document removal never deletes an asset or shared definition.

### File lifecycle

- **Documents → Markdown** creates at the project root. The Files bar's
  **New** menu and a folder's **New document here → Markdown** use the
  selected folder. All call `useCreateNewDocument`, then the existing placement
  and new-document owners; no separate Markdown creation form is mounted.
- An available `untitled.md` starts with `# ` and a one-time title-based naming
  session. Saved source and focus state admit the rename; collisions are numbered.
  Further heading edits do not continuously rename the file.
- Creation, move and rename retain server path/revision authority; changing a
  heading is not permission to overwrite an existing destination.
- Image upload validates bytes/type server-side, then inserts a relative asset
  path through the rich transaction. A successful upload alone does not prove
  its selected insertion boundary is safe.
- Autosave begins after authored changes. The shared coordinator retries failed
  saves and handles outside revisions as described below; routine saves stay quiet.
- Server file history keeps replaced content. The file header's retained-version
  menu can review it and make a separate copy. Old retained-inode records and
  history copies have different mutability/compatibility boundaries; the
  [saving owner](./scient-file-saving.md) governs publication.
- Leaving the file uses renderer guards. Ordinary native app quit
  does not establish the same editor flush. The open file owns one undo history
  for accepted Markdown edits. Server file history keeps earlier saved versions.

## Architecture decision

### Historical foundation selection (2026-08-23)

This historical investigation reviewed 120 then-current search results across editor foundations, Markdown-native
editors, source-preservation behavior, and scientific rendering. The primary documentation,
repositories, licenses, release state, and relevant round-trip reports of the serious candidates
were then read directly. Stars are not an architectural criterion; they are useful only as a weak
signal of ecosystem size.

The decisive distinction is between **semantic round-trip** and **source round-trip**. Most rich
editors can parse Markdown into a document tree and serialize an equivalent document. That does
not preserve the file: semantically equivalent output may change list markers, emphasis
delimiters, soft breaks, table whitespace, entity spelling, fences, comments, or unsupported
extensions. Scient requires semantic editing plus exact reuse of every source range the user did
not change.

| Candidate                                                                                   | License and current state                                            | What it gives us                                                                                             | Decision for Scient                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [ProseMirror](https://prosemirror.net/docs/guide/)                                          | MIT; modular core maintained at its new upstream forge               | Mature schema, transactions, persistent view, NodeViews, selection mapping, tables, accessibility primitives | **Adopt the core**, behind a Scient adapter. Its normal Markdown serializer is not the file-authority layer.                                                                                                                                                                                     |
| [CodeMirror 6](https://codemirror.net/docs/guide/)                                          | MIT; modular and actively maintained at its new upstream forge       | Excellent source editor and nested code/config editor                                                        | **Adopt** for editable code blocks. It is not the product's rich document model or a parallel Markdown save path.                                                                                                                                                                                |
| [Lexical](https://github.com/facebook/lexical)                                              | MIT; active, large ecosystem                                         | Strong React integration, immutable state, accessibility, custom nodes, Markdown import/export               | Keep where inherited UI already uses it, but do not use its tree as Markdown authority. The promising [mdast package](https://lexical.dev/docs/packages/lexical-mdast) now retains several syntax choices, but is explicitly experimental and still does not preserve arbitrary untouched bytes. |
| [Tiptap](https://github.com/ueberdosis/tiptap)                                              | MIT core; active; optional commercial/cloud suite exists             | Polished headless ProseMirror extension ecosystem and useful interaction references                          | Do not add the abstraction layer. It does not solve exact source authority, and Scient needs direct transaction and serialization policy. No paid or hosted Tiptap component is required.                                                                                                        |
| [Milkdown](https://github.com/Milkdown/milkdown)                                            | MIT; active; ProseMirror plus remark                                 | The strongest Markdown-oriented framework reference, plugin architecture, polished Typora-like interactions  | Reference and selectively port ideas. Its parse-to-tree/serialize path does not establish unchanged-byte preservation.                                                                                                                                                                           |
| [MDXEditor](https://mdxeditor.dev/editor/docs/diff-source)                                  | MIT; active; Lexical-based                                           | Rich Markdown/MDX editing, source and diff modes, extensible visitors                                        | Reference its source/diff UX. Source is a separate mode and export still crosses a document model; it does not meet Scient's byte contract.                                                                                                                                                      |
| [Slate](https://github.com/ianstormtaylor/slate)                                            | MIT; active but explicitly beta with breaking APIs                   | Highly customizable React editor primitives                                                                  | Reject as the foundation: not Markdown-native, table/science behavior would be largely ours, and its API stability warning is material.                                                                                                                                                          |
| [Remirror](https://github.com/remirror/remirror)                                            | MIT; active ProseMirror React toolkit                                | React bindings and extension conventions                                                                     | Reference only; another policy layer without a source-preservation solution.                                                                                                                                                                                                                     |
| [BlockNote](https://github.com/TypeCellOS/BlockNote)                                        | Primarily MPL-2.0 with separately governed XL packages; active       | Excellent Notion-style block interactions and a ready-made UI                                                | UX reference only. Its block model is not Markdown authority, MPL obligations are less clean than the selected permissive stack, and XL licensing complicates the ownership boundary.                                                                                                            |
| [MarkText](https://github.com/marktext/marktext) / [Muya](https://github.com/marktext/muya) | MIT; MarkText active, standalone Muya repository archived            | Mature desktop interaction reference and real-time rich preview                                              | Do not embed. Muya's documented Markdown-to-HTML-to-Markdown pipeline necessarily normalizes source, and the reusable standalone repository is archived.                                                                                                                                         |
| [Vditor](https://github.com/Vanessa219/vditor)                                              | MIT; active                                                          | WYSIWYG, instant-rendering, and split modes in one package                                                   | Strong interaction/test reference. It is a large opinionated editor and provides no evidence of exact unchanged-byte preservation.                                                                                                                                                               |
| [TOAST UI Editor](https://github.com/nhn/tui.editor)                                        | MIT; repository open, latest published editor release found was 2023 | Established GFM Markdown/WYSIWYG editor with plugins                                                         | Reject as a new foundation because of release staleness, dual-mode conversion, and weak fit for our scientific/source contract.                                                                                                                                                                  |
| [Cherry Markdown](https://github.com/Tencent/cherry-markdown)                               | Apache-2.0; active                                                   | Broad Markdown features, extensible engine, split and rich modes                                             | Useful compatibility reference, not the foundation; it brings a full editor policy and no exact-source guarantee.                                                                                                                                                                                |
| [coflat](https://github.com/chaoxu/coflat)                                                  | MIT; created in 2026, three stars when reviewed                      | Interesting CodeMirror 6 Typora-style experiment including math/citation editing                             | Watch and borrow ideas only. It is far too new and small to become a core dependency.                                                                                                                                                                                                            |

The package maintenance and release descriptions above are historical observations, not a current
dependency-health audit. The durable decision is direct ProseMirror plus Scient-owned source
preservation, with nested CodeMirror.

Several newer projects and demos were also inspected and filtered out because they were thin app
shells, lacked evidence of file fidelity or accessibility, used copyleft/unclear licensing, or
were too immature to place beneath an authoritative scientific file editor.

### Scientific rendering components

The scientific preview stack is also fully local and ownable:

- [KaTeX](https://github.com/KaTeX/KaTeX) is MIT and provides fast self-contained TeX rendering.
- [Mermaid](https://github.com/mermaid-js/mermaid) is MIT and remains a text-authoritative diagram
  renderer.
- [Vega](https://github.com/vega/vega) is BSD-3-Clause and
  [Plotly.js](https://github.com/plotly/plotly.js) is MIT; both can render local declarative
  visualization specifications without a hosted service.
- Table editing follows useful structural ideas from Zettlr (GPL, concept reference only), while
  keeping table cells in the selected ProseMirror document and implementing row, column,
  and alignment commands in Scient-owned modules. Merge/split, arbitrary header-cell toggles,
  and width resizing are not enabled: GFM cannot represent them. A richer representation must
  be designed and round-trip qualified before those controls are enabled.

These renderers remain behind Scient widget adapters. Their input text stays in the Markdown
file, rendering runs locally, invalid intermediate edits retain the last valid visual, and no
renderer is allowed to rewrite the document.

### Answer to rich editing without losing the preview

This is feasible, but it requires separating the rich interaction model from file authority.
Scient presents one persistent ProseMirror document while a source ledger retains the original
Markdown ranges. A user transaction serializes only the changed block or applies a bounded inline
patch; every untouched range is reused from the source ledger. Unsupported constructs remain raw
source nodes instead of being dropped or normalized.

The eye switch and a source-line reveal in the same document transfer input
between two views of the current draft. They do not flush the publisher. Tab
departure and route navigation still use the pending-save guards.

Only the active view can originate edits. Before transferring focus, finish
composition, check for retained input and bring the destination to the current
draft version. An obsolete parse, a replaced document or a cancelled switch
cannot activate a stale view. Keep the origin usable during preparation.
Transfer selection and reading position using offsets in the exact source.
Keep the first visible line at the same vertical position where possible. If the
writer could see the caret, adjust the scroll just enough to keep it in view.
If the writer scrolled away from the caret, preserve the reading position.
Stop adjusting when the writer clicks, scrolls or types. A position in
formatting syntax can land at the nearest editable position in Rendered.

If a view fails after taking focus, its peer must catch up to the latest
accepted version before taking input. Cancelling another switch or replacing
the editor during recovery must resume that work. If the peer cannot catch up,
rebuild it from the document. If a requested Source editor fails to attach
within 20 seconds, discard that mount and offer Retry. The deadline only
covers a missing Source editor. Parsing and composition have no such limit.

The shared cache of parsed blocks can outlive a document. Its keys and
values must own their text. A short substring in a node or a link title
can otherwise keep the entire source alive. The cache holds up to 4,096
entries and evicts by estimated size as well. Its 12 MiB budget estimates
the cost of strings and objects. Actual heap use varies with the engine.

### Selected foundation

Use ProseMirror as the rich document and transaction layer, behind Scient-owned schema,
projection, NodeView, and controller adapters. The rich schema uses `markdown-it`; the
Scient-owned source ledger uses mdast/micromark extensions to retain bounded source ranges.
Those parser configurations are distinct and need explicit compatibility tests.
Use one persistent CodeMirror surface inside
each ordinary code block and multiline raw source island, read-only in document read mode and
editable in write mode; it remains a nested source editor and never becomes a second Markdown
authority.

Scient dock menus execute editing commands after their close-complete lifecycle. The command
owns its destination focus (document, nested editor, or picker); Escape keeps normal trigger
focus. This composition is local to the rich editor, not a change to T3's menu primitives.
Ordinary code mounts its nested editor synchronously and keeps that same surface for viewing,
selection, and editing, eliminating activation-time replacement and layout movement. Rich visual
fences remain lazy because their rendered chart or diagram is the primary interaction surface;
their source editor is created when source becomes visible. Mermaid's error/disclosure source
slot mounts the same NodeView-owned CodeMirror surface before the first click, so native pointer
placement never swaps or moves the source box. Focus retains that slot through rendering and
validation; an unresolved error keeps it visible after Escape. Mode changes update the same
editor's editability. Plotly and Vega-Lite retain their explicit source action below the chart;
chart gestures stay renderer-owned. Read-only documents do not receive authoring actions.

In Rendered, Command+Up and Command+Down (Control+Home and Control+End elsewhere)
move to the document boundaries, skipping leading front matter. Beside an equation,
code block or diagram at either boundary, the outer editor uses a gap cursor. Typing
there creates a paragraph and preserves the block. Shift extends the selection between
writable text positions, so neither endpoint lands inside a nested code editor.
A focused nested editor keeps its own keyboard behavior.

GFM table cells contain inline content directly. The Scient table-navigation adapter handles
cell-edge arrows, since the upstream table handler expects a paragraph inside each cell.
Enter inserts a hard break within the current cell using the existing `<br>` serialization;
it does not create a paragraph or another table row. Shift-Enter keeps the same line-break behavior.
It reuses ProseMirror's boundary detection, table map, selections, and caret scrolling; movement
within a cell stays native. Row nodes disallow gap cursors between cells; gap cursors remain
available outside the table. Arrow navigation must not mutate source, recreate the table, or
insert toolbar rows. Cursor/selection decorations are positioned outside document flow, and
wide tables scroll within their existing wrapper. Keep this adapter limited to inline cells;
paragraph-based cells should use the upstream handler.

The active table has a small, out-of-flow select button only in write mode, plus the same action
(**Select whole table**) in the footer's **More table actions** menu. While the caret is in a
table, the footer shows the common add-row, add-column, and alignment controls, followed by that
menu with the remaining row, column, alignment and delete actions. The dock has no table group
and does not expand when the caret enters a table. Both table
selection actions create the upstream `CellSelection` spanning every cell: selection
does not modify source, create an undo step, or start a save. The chrome wraps `TableView` without
replacing its content or column machinery. The handle and unselected table cells also open one
native context menu whose items call these same commands; the menu is not another table model or
save path. Direction belongs to the table as one block (including
when invoked from a cell) and uses the existing `<div dir="ltr|rtl">` Markdown convention. Auto
removes that wrapper and derives column order from the dominant strong script across the complete
table, not only its header. An explicit table direction overrides that structural inference, while
each cell derives text flow from its own dominant strong script and falls back to the automatic
table direction only when tied or neutral. A manual table direction therefore changes column order
without changing cell punctuation flow. GFM left, center, and right column alignment remains
physical and does not flip with cell direction. Cell direction is decoration only: no cell-level
HTML format or second table model is introduced. Explicit document commands begin separate undo
steps, even when invoked in quick succession.

One renderer-scoped registry owns a persistence coordinator per exact environment, workspace,
and relative path. Rich and source views lease that same owner; neither owns a save queue.
Releasing a view never flushes, resets, or clears a persistence failure. It does release that
view's composition deferral so another mounted view or the retained owner can proceed. Dirty, failed, and conflicted
entries survive remounts and hot reload; unused clean entries have bounded retention.
Queued reads retain the reconnect subscription just like active reads; idle eviction
does not poll an operation that cannot yet finish. Bootstrap shares an ordered read,
then creates the entry and acquires its first lease synchronously before any clean sweep.

The coordinator observes authored draft transitions and retains the immutable
in-flight attempt separately from newer typing. Save failures retry after
250 ms, 1 s, 3 s, 10 s, then every 30 s without exhausting a retry budget.
An explicit save does not wait out that delay. Before retrying over newer typing
or undo, the coordinator verifies what landed. Read retries have a separate
bounded path; the save ladder does not imply unbounded read retries.

Watcher/reconnect events are freshness hints, not publication receipts. Ordered
reads establish verified revision/byte baselines. A late read cannot adopt a
cached presentation as save authority or silently replace intervening typing.
Markdown's bounded three-way reconciliation still handles unambiguously separate
blocks. On an ordinary live conflict that cannot merge, the default
`keepLocalOverConflicts` path publishes the local version against the observed
revision; the server keeps replaced bytes in history and the notice offers
**Use the other version**. The old explicit keep-local/use-disk dialog is not the
ordinary document-save UI. A restored earlier-session draft is held for
**Keep my draft / Use the file**; typing counts as keeping it, except in a draft that
waited for another window ([Saving workspace files](scient-file-saving.md#in-the-editor)).

Large drafts require a bounded proof of independent edits. Ambiguous changes
or an exhausted work budget use the same live conflict policy. Extending the
size of documents eligible for a merge must not allow unbounded diff work on
the renderer.

External rich projection uses non-history transactions and retains unaffected
NodeViews and selections where mapping is safe. The coordinator maps local
undo steps through outside changes and drops steps it cannot safely reapply.
A retained rich edit or an unfinished composition keeps input in the originating
view. Retrying a save cannot turn unrepresentable input into accepted source.

Paired Source uses the document's undo history and leaves no closed text in
Pierre's session cache. It remembers positions for up to 100 documents. On
reopen, it restores selections when the draft length and fingerprint match.
If the text changed, it restores one collapsed caret. It maps that caret
through the change log when the starting fingerprint matches. Otherwise it
uses the old line and column, clamped to a valid position in the new text.
The panel restores vertical scroll separately.
The renderer owns file/panel/route guards. Native quit currently does not flush
all editors through these guards; `DesktopLifecycle.ts` and the separate
`EditorFlush` integration define that boundary.

Local checkpoints are not server file history or successful saving. Markdown
keeps ordinary draft copies; every document format can retain exact publication
intents through the shared writer, while LaTeX has additional recovery owners.
The registry still requires `flushPublication` before `transport.write`.
`MarkdownDraftCheckpointWriter.flushPublication` is strict: quota, record/size
limits, failed compare-and-swap or unavailable/retired ownership can refuse
transport admission. The local journal shares identical source material and
stores changes against a recoverable base. Compaction must preserve the text
of each in-flight publication and the latest accepted draft in the same atomic
update. The journal reads earlier full checkpoints and converts them on the
owner's next successful write. The head and its records share one IndexedDB
transaction. Numeric record IDs keep them separate from the string IDs used
by input checkpoints. A build that predates the journal refuses to read or
overwrite a journal head. Resolve the draft in a journal-aware build before
downgrading. Clearing local storage can discard the only copy of those edits.

The store allows 32 checkpoints. Each journal reserves space as it grows.
The per-checkpoint budget ranges from 4 MiB to 400 MiB and the combined journal
budget is 1 GiB. Browser quota can be lower. A successful transaction uses
the browser's default durability policy.

Admission failures show immediately and the coordinator schedules retries.
A lost checkpoint CAS sets the writer's `disabled` flag; its later publication attempts refuse. The
writer-reset/reopening journey has not been qualified by this documentation
update, so neither retrying nor closing another window is promised to repair it.

Background-copy diagnostics must not be generalized to the strict publication
or rename journal. Records are local
to the app/browser origin; memory-only refused rich input is outside the accepted
source checkpoint. A crash before a checkpoint commits can lose the newest input.
A file can be readable while too large for its complete recovery record. The
[shared saving owner](./scient-file-saving.md) describes ordinary server history,
plain publication, older-build finishing and separate Overleaf conflicts.

Controller callbacks forward to current host bindings without remounting the rich editor. The
file adapter keys controller ownership by environment, workspace root, and relative path. The
pending-surface adapter reads current departure state when a link or host control invokes it.

NodeViews that depend on state outside the document register with one controller-owned
presentation channel. Workspace-index changes retry unresolved images and refresh wiki-target
status; appearance changes refresh shared rich-fence visuals, code header icons, and persistent nested code
editors through the same controller event. Neither path creates a transaction or save, and the
number of code blocks does not multiply document-level theme observers.

Ordinary code headers reuse `CodeBlockTitle` with chat, including language icons,
filename metadata, and the plain-text fallback. Header refreshes keep the same
Wrap/Copy component state and never replace the nested editor. CodeMirror uses
the Pierre semantic palette, supplemented by its TextMate colors for HTML tags,
attributes, operators, and punctuation. The shared code border token and
`scient-content-scrollbar.css` keep code and math presentation consistent across
chat and the editor without changing other application scrollbars.

Plotly and Vega-Lite fence aliases use the JSON highlighter in the same nested
editor. Mermaid uses the preview's cached Shiki grammar and Pierre palette as
CodeMirror decorations, retaining source, selection, and undo ownership in the
existing editor. Grammar loading failure leaves the source editable without
colors. Math source remains plain text.

Document direction is also presentation state. The controller derives stable block directions
from visible prose while technical nodes remain LTR. In an RTL prose block, only standalone
right-flow arrow glyphs are mirrored with decorations; code, math, links, source bytes, copied
text, undo history, and save state remain unchanged.

The selected ProseMirror and CodeMirror editor packages are MIT-licensed. The rich surface remains isolated behind the Markdown
file mount; expensive nested source and scientific renderers load only when their surfaces are
needed, so the ordinary chat path does not initialize them.

Scientific-fence validation shares the existing near-viewport activation policy with the
visual cards: validating Mermaid renders it, so an unvisited fence must not start that work
eagerly. The first viewport activation and later theme changes are immediate.
Mermaid source edits wait for a short quiet window, with at most one active render and one newest
pending candidate; obsolete intermediate keystrokes never enter Mermaid's global render queue.
Validation retains the last valid preview during invalid edits, and stale asynchronous results
cannot replace newer source or publish an obsolete error. Plotly and Vega-Lite validation remains
immediate. This is first-visit deferral, not suspension of previously visited blocks or
whole-document virtualization.

If an ordinary nested code editor cannot initialize, its rendered source stays visible and no
document edit is dispatched. A local notice offers Retry and points to the existing Markdown
source mode. A raw source island falls back to its exact-source textarea instead. Failure must not
escape as an unhandled rejection; a successful ordinary-code retry removes the notice without
creating another editor.

Milkdown, MDXEditor, Vditor, MarkText, Muya, and newer Typora-like projects remain interaction
and test references, not runtime foundations. Their useful ideas may be reimplemented through
Scient-owned modules; their serializer behavior is not the file-authority contract.

### Amendment record (2026-08-30): one product editor

A dev-only CodeMirror live-preview spike was evaluated after early ProseMirror interaction
failures. Its source-buffer model remained technically interesting, but it did not reach feature
or interaction parity with the repaired rich surface. Shipping both paths would create two save,
conflict, command, and accessibility implementations selected by hidden local state. The spike
and its runtime gate were therefore removed. This document records the product architecture that
actually ships: ProseMirror plus the source ledger, with CodeMirror limited to code-block source
islands. Reconsidering the substrate requires a separate measured replacement, not another
in-product toggle.

### Why the previous Lexical pass is not the base

The previous branch rebuilds a separate rich editor when Write is selected and listens to every
Lexical update. It then serializes the entire editor tree and forwards the result to autosave.
Consequently, import normalization during mode entry can be mistaken for user authorship. The
observed result included removal of a table and flattening of a nested list without typing.

Useful interaction components and backend tests from that branch may be ported only after their
behavior is revalidated against this contract. Its import/export bridge and whole-document
autosave design must not be reused.

### Implemented product shape

The rendered view is directly editable and provides revision-bound serial autosave,
external-conflict handling, rich formatting/lists/tasks/tables, math, highlighted nested code
editing, images, wiki links, citations/footnotes, Mermaid/Vega/Plotly previews, raw source islands,
find/replace, outline navigation, structural block operations, create/rename, and secure asset
insertion. The inherited eye switch exposes the ordinary source editor when precision editing is
needed. The rich editor claims plain Markdown (`.md` and `.markdown`) only; MDX remains on T3's
ordinary rendered/source preview because MDX fidelity has not been established.

Changes to that shape require proportional evidence for unchanged-source reuse, CRLF and Unicode,
malformed input, composition safety, RTL block direction, last-valid scientific rendering,
presentation-safe links, collision-safe file operations, save recovery, and representative
large-document latency.

### Module boundaries

```text
packages/scient-document/
  session.ts       Baseline, draft, revision, and explicit save intent (format-neutral)
  persistenceCoordinator.ts  Serial publication, ordered verification, retry and recovery,
                   with reconciliation injected by the document format
  documentHistory.ts, sourceChange.ts  Undo groups and exact text changes between versions
  testing/         Randomized persistence scenarios that any document format can run

packages/scient-markdown/
  sourceLedger.ts, ledgerParse.ts  Map Markdown syntax to exact source ranges
  ledgerWindow.ts, incrementalLedger.ts  Verify boundaries and reparse changed regions
  reconciliation.ts  Markdown block-level three-way merge for the coordinator
  session.ts, persistenceCoordinator.ts  Markdown names and wiring for the shared session

apps/web/src/scient/markdownEditor/
  host/          Switch views, transfer input, route history and apply outside changes
  parsing/       Schedule and cancel background parses
  prosemirror/   Schema, source projection, commands, plugins, session, controller
  nodes/         Owned math, code, image, reference, raw, task, and wiki NodeViews
  persistence/   Renderer registry, leases, ordered transport, watcher/cache adapters
  ui/            Formatting, footer, lifecycle, exceptional recovery, and wiki-link controls
  assets/        Authenticated image-upload client
  *.tsx          File/workspace lifetime adapters

apps/web/src/scient/writing/
  dockChrome.tsx, dockChrome.css  Bar row, buttons, menus and overflow shared with LaTeX
  commandNames.ts, commandIcons.tsx  One name and icon per command both editors offer
  InsertMenu.tsx, ScientFindBar.tsx, DocumentFooter.tsx  Shared Insert menu, find and replace
                   bar, and footer

apps/web/src/scient/keyboard/
  presentation.ts  How a shortcut is shown next to a command

apps/server/src/scient/workspace/
  WorkspaceFileMutations.ts  Shared create/write/rename/delete and publication authority
apps/server/src/scient/assets/
  WorkspaceImageFiles.ts     Image validation and asset publication
apps/server/src/scient/markdown/
  http.ts                    Typed HTTP image-ingestion handlers

packages/contracts/src/scientMarkdown.ts
packages/client-runtime/src/state/scientMarkdownHttp.ts
```

### T3 upstream seams

Quality behavior stays in Scient-owned modules; inherited files only compose it with the host.
These are the intentional overlaps to inspect during every bounded T3 alignment:

| Inherited seam                                                     | Why it remains                                                                              | Composition rule                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FilePreviewPanel.tsx`                                             | The host owns file loading, source preview, breadcrumbs, and save notices.                  | Keep one lazy rich-editor mount for `.md`/`.markdown`; retain T3's ordinary MDX renderer; do not move parser or save policy here.                                                                                                                   |
| `FileBrowserPanel.tsx`                                             | The inherited file toolbar is the discoverable create location.                             | New (Files bar and folder menu) comes from `useScientFolderActions`; documents are created through `useCreateNewDocument`, whose writes refresh Files views. Keep only marked calls in the host.                                                    |
| `FileBreadcrumbNavigator.tsx`                                      | Rename belongs on the visible current filename.                                             | Preserve only the generic optional current-file control slot; the rename operation remains owned.                                                                                                                                                   |
| `ChatView.tsx`                                                     | It owns route and right-panel lifecycle, the points that can unmount a dirty file.          | Call the Scient pending-departure adapter before activation, close, panel, and route actions. `RightPanelTabs` mounts the owned tab strip through marked calls into `scient/rightPanel`; see `UPSTREAM.md`.                                         |
| workspace contracts, RPC composition, and `WorkspaceFileSystem.ts` | Remote clients and filesystem authority must use the host's authenticated project boundary. | Extend the existing typed operation and path authority; never create a Markdown-only filesystem root or client-authoritative path.                                                                                                                  |
| package manifests and lockfile                                     | The lazy rich bundle still needs local parser/editor dependencies.                          | Keep only runtime dependencies used by the selected product path.                                                                                                                                                                                   |
| `ChatMarkdown.tsx` and `FileMarkdownPreview.tsx`                   | The editor's code header and figure captions must match the established preview exactly.    | The code-block title and copy/wrap actions live once in `scient/presentation`; when T3 changes that header, port the change there instead of re-inlining it. `imageCaptions` is an opt-in prop; chat rendering keeps its defaults.                  |
| `index.css`                                                        | Chat, file preview, and editor share one quiet code-card surface and table separators.      | Additive only: the two `--markdown-code-block-*` tokens sit beside `--code-background`, and every override lives in the trailing Scient block after the inherited rule it refines. Never edit inherited rule bodies; the style test pins the order. |
| `ui/menu.tsx` and `ui/popover.tsx`                                 | Editor popups anchor inside a scrolling document and must stay within its bounds.           | Pass optional Base UI positioner props (`collisionAvoidance`, `collisionBoundary`, `side`) through unchanged; keep upstream defaults when the prop is absent.                                                                                       |
| `media/MediaActions.tsx`                                           | Editor figures reuse the host's authenticated asset URL resolution for copy and save.       | Keep `useMediaActionUrl` as a thin extraction over the existing `useMediaActions`; URL policy stays in the owned `mediaActionUrl.ts`.                                                                                                               |

The static seam test records the UI mounts. The server tests cover containment, exclusive create,
revision-aware rename, atomic publication, and image validation. Scient-owned
`MarkdownTransportServerTests.ts` cases register through the shared `server.testkit.ts` harness in `server.workspace.test.ts`:
real authenticated WebSocket saves/renames and multipart HTTP uploads must preserve revisions,
typed failures, exact asset paths, and scope denial without writes. This loopback transport proof
does not replace remote-client acceptance. An upstream change that supplies equivalent behavior
should replace the seam only after those acceptance tests still pass.

The August/September 2026 branch alignments and their exact test receipts are historical
implementation records in Git and the original pull requests. They do not qualify the current
candidate. The seams above remain maintenance boundaries and must be rechecked after changes.

### Document session

The document session orders accepted source changes. Each edit addresses a
specific draft version and carries exact UTF-16 source ranges. Source uses the
original line endings to map editor offsets. Rendered translates a ProseMirror
transaction through the source ledger. Both edit the same draft.

```text
Source ranges ─────┐
                   ├─> versioned draft ──> recovery journal ──> revision-checked write
Rendered edits ────┘         │
                             └─> changes since the other view's version
```

Undo applies the inverse of the last local edit group as a new draft version.
A switch closes the current group. Receipts can advance the saved revision
without erasing later edits. Outside changes must never make an old inverse
patch apply to unrelated text.

Rendered asks the document for the next undo or redo step without moving
history. It prepares a projection of the result and checks the draft version
again before applying both changes in the same task. If the parser refuses
that text, Source takes the step after activation, subject to the same
version check. If a worker is needed, the current text stays editable.
Subsequent history commands queue while the worker runs. An accepted edit, or
an undo or redo from another view, cancels pending commands: a press never
takes a step other than the one it was made for.

Each Rendered editor has one owner of the updates it did not make itself
(`host/renderedUpdates.ts`). It runs one at a time, most urgent first, because
each kind is only valid once the one before it is done:

1. Show the accepted document, for a view switch or a shown view that is behind.
2. Take the writer's waiting undo and redo presses, in order.
3. Show a change made to the file.

Nothing is shown while the writer composes or more urgent work waits. Check
this when showing a result, not only when preparing it: the writer can start
composing or undo during a parse. The document shows an outside change in all
its editors at once, so one editor can hold a finished result while another
prepares its own. An editor that may not show it yet defers it, and has the
document ask again at its turn.

More urgent work that needs the worker interrupts a parse there. What was
interrupted, or waited for a composition, gets another turn. An outdated round
goes again after 100 ms and gives up after eight more in a row; an outside
change starts over each time the document asks for it again. Work that
throws ends with the error, so a view switch can offer Retry. While the
document keeps changing, showing it waits for a pause. New ways to update
Rendered belong in this order, not in a caller with its own retries.

The mounted rich surface owns its editor controller and projects the leased persistence snapshot. Save
acknowledgements update metadata without replacing ProseMirror state, selection, or undo history.
Ordered external updates enter through explicit coordinator transitions. A clean editor adopts
the new source; verified live divergence is reconciled or saves local text with the displaced version retained; restored-session divergence waits for a choice. Programmatic adoption,
selection, decoration, viewport, and remote-sync transactions do not create save intent.

### Source preservation

Preservation is range-based, not a claim that a semantic editor never serializes:

- Unchanged source-ledger blocks are copied byte-for-byte into the next draft.
- A bounded inline edit follows corresponding text nodes, not concatenated cell/list text.
  A candidate patch must parse to the intended node content and structure; otherwise it uses
  the changed-block serializer. Document-level reference definitions supply shared parse context.
  Editing/removing a definition refreshes only its derived consumer blocks, through mapped
  transactions outside undo history; the source change itself remains undoable. Rebind parsed
  baselines to the same context so unchanged reference syntax is not rewritten on the next save.
- Reference links and images retain their definition label alongside the resolved destination.
  Changed-block serialization emits a reference, not a frozen inline URL; changing display text
  cannot change the definition key. Image source/title editing requires an explicit
  **Make independent** choice or navigation to the shared definition; alt stays local.
  Link destination edits retain their existing explicit detachment behavior.
  This provenance is owned by the Scient parser/schema adapter, not the generic T3 renderer.
- Save acknowledgement updates only the persistence baseline. The source ledger stays paired
  with its parsed document and stable identities, including through repeated structural saves.
- A block is projected as rich content only when its parsed form keeps every source construct.
  Headings may hold inline math, citations, wiki links, and footnote references. A block the
  parser would drop or partly empty opens as an exact-source raw island instead, as does a quote
  or list holding nested source-only syntax (reference definitions, HTML blocks or inline HTML
  such as comments, display math, footnote definitions), a heading whose inline atom or link
  title spans lines, and a malformed or nested text-direction wrapper.
- Every rich source change is prepared before publication, including changed-block serialization,
  object fields, source islands and appended structural transactions. The guard is intended to make changed content reopen
  with the intended meaning; block-local checks do not establish all inter-block adjacency cases. Reference provenance and derived list spacing are distinguished from
  semantic content; existing in-progress boundary spaces remain permitted. Unicode surrogate halves
  must never be separated by emitted syntax. Source islands are verified in document context when
  their bytes or placement change, so an unfinished comment cannot consume neighbouring content.
- A structurally changed block is serialized from the edited ProseMirror node; normalization is
  confined to that changed block. Direct Source editing remains literal source authoring and does
  not require rich representability.
- If rich write-back is refused, the live editor keeps the input, selection and undo history while
  the accepted source remains unchanged. A nonmodal notice offers Undo and copying lossless
  recovery data. The file-session registry retains the interaction across view remounts and defers
  outside-source adoption, publication and departure until it is corrected or undone. Exactly one
  view owns that interaction and shows its notice, Undo and recovery data; competing views, even
  ones mounted at the same moment, stay read-only and cannot overwrite it. This pending interaction
  is held in memory, not in the acknowledged source checkpoint; it does not survive an application
  restart. The notice states that boundary. Resolving it resumes verification of current disk
  source before another write.
- Unsupported syntax is retained as an owned raw node and reuses its original source while
  unchanged.
- Invalid mappings, including Unicode boundary hazards, fall back to changed-block serialization
  rather than throwing or touching adjacent ranges.
- External changes are adopted while clean, safely reconciled for separate Markdown blocks,
  or handled by the live local-wins/history path. Restored drafts, nested field state and history have separate boundaries.

GFM tables retain exactly one header row and column-level alignment after structural edits.
Unsupported spans/width transactions are rejected rather than published lossily. Cell breaks use
the inert `<br>` form without enabling arbitrary HTML; literal text and boundary spaces are
escaped as needed to survive parsing. Link editing sets/removes a destination explicitly, and
ordinary URL destinations are decoded once at the filesystem boundary; raw wiki paths are not.

Golden and adversarial tests therefore assert that CRLF/LF, final newline state, Unicode and bidi
controls, front matter, HTML comments, reference definitions, fence length, list markers,
indentation, entity spelling, and whitespace remain unchanged outside the user's edited range.

## Server and security contract

The shared [file persistence owner](./scient-file-saving.md) owns revisions, publication,
history, recovery, rename, and older-build compatibility. The Markdown transport does not
create an independent filesystem authority. Authenticated project RPC handles text mutations;
HTTP image ingestion delegates to shared rooted asset operations.

`WorkspaceImageFiles.ts` validates decoded size, signatures, extension compatibility and image
policy before inserting a relative asset path. A successful upload is required before document
insertion, but upload success alone does not establish correct neighboring-block selection.
Workspace-entry refresh follows successful operations. Read-only/truncated previews cannot write
the partial source. Path containment and Files policy are separate: the text-write RPC checks
managed/owner paths, while rename/delete policy must be checked at their own server entry points.
Do not describe UI read-only affordances as an equivalent server mutation restriction.

## Upstream integration policy

- Feature work starts from current owned `origin/main`; official T3 commits enter only through a
  separate bounded upstream merge.
- All implementation lives under Scient-owned directories wherever possible.
- Inherited mounts contain no parser, serializer, save, or product-policy logic.
- Heavy editor code is lazy and does not alter `ChatMarkdown` or the chat composer.
- Every upstream-overlap file gets a seam test or a stable, easily recomposed mount.
- Before delivery, compare the candidate with current owned main, rerun relevant seam checks,
  inspect upstream overlap, and record adaptations. Follow branch ownership and AGENTS.md when
  choosing alignment; this document does not authorize rebasing shared history.

## Qualification requirements

Changes to the rich Markdown surface must prove the relevant rows below with current evidence.
Data-loss, accessibility, security, and file-conflict defects are release blockers. Automated
tests are necessary but do not replace proportional review in the real web/desktop surface.

## Verification matrix

| Requirement                | Required evidence                                                              |
| -------------------------- | ------------------------------------------------------------------------------ |
| No mutation on view switch | transaction spy, save spy, before/after SHA, repeated eye-toggle test          |
| Rich visual continuity     | same mounted view identity plus geometry and screenshot differential           |
| Source preservation        | golden and property tests showing only intended source ranges changed          |
| External edit safety       | randomized per-format stress, revision-conflict tests, and two-writer exercise |
| Lists and tables stay rich | interaction tests plus real-app keyboard exercise                              |
| Scientific nodes           | valid/invalid transition tests and visual/runtime evidence per node            |
| RTL and mixed direction    | Hebrew/English fixtures, caret/navigation checks, rendered screenshots         |
| Accessibility              | semantic inspection, keyboard map, focus order, screen-reader announcements    |
| Remote readiness           | authenticated HTTP tests and remote-connected client exercise                  |
| Performance                | recorded budgets on representative small, medium, and large fixtures           |
| Upstream isolation         | changed-path audit, seam tests, current-main relationship, overlap report      |
| Ownability                 | license inventory, no hosted dependency, offline runtime exercise              |

## Incremental work and embedded history

Each rich block has a source range in the ledger. A save updates the disk revision
and leaves this correspondence intact. A local source edit can reparse up to
8,192 UTF-16 code units, including any definitions it needs. If the surrounding
syntax could change beyond that window, prepare a full parse. A worker handles
large parses. If unavailable, the fallback yields between proven boundaries.
A single large paragraph or table still has to
parse as a unit. A time slice is a scheduling target, never a syntax boundary.

Match unchanged blocks by mapping their exact ranges through the edits and
checking their meaning at the new positions. Repeated text alone cannot identify
the block to keep. For many disjoint replacements, a single ProseMirror step
rebuilds the top-level list once and maps positions through each changed range.
Keep these external changes out of local undo history.

During a clean disk refresh, derive changes directly from the verified file.
For a dirty document, reconcile the draft with disk before preparing the view.
If preparation needs a worker, defer adoption and read again when the worker
finishes. Check the old and new text, draft version and editor document before
applying the result. An edit or a newer file outdates it; moving the caret does
not. The finished parse is kept, so preparing again does not repeat it. A
parser refusal hands the document to Source. If the document has already
accepted new text, for example after restoring a draft, keep Rendered
read-only while it prepares that text. The footer explains the pause until the
view shows the accepted version. This differs from an ordinary switch, where
the origin keeps taking input.

For rich edits, reuse unchanged nodes' source and check the changed blocks,
their separators and any affected reference definitions. Writeback runs
synchronously. When the change cannot be validated locally, it can require
a full ledger of the proposed source. Keep input that cannot be represented
faithfully in the rich editor until corrected or undone.

A one-row table text patch is validated by parsing that row in its original header/alignment
context and comparing the complete resulting row, with every other row unchanged. Multiline,
structural or ambiguous changes retain the whole-block validation/serializer fallback. Source
fidelity is still checked before accepting a patch; there is no unchecked Markdown fast path.

Embedded CodeMirror editors forward precise change ranges and route undo/redo through the
containing document. Standalone nested editors still have their own history. Incoming changes
use a bounded text replacement so unaffected selection and the persistent surface survive.
A native caption field keeps local text undo. Equation fields route undo and
redo through the owning editor so a change to TeX and a change to prose
can be undone in order.

The footer caches total word counts by immutable block. Count each text block
as a whole so a formatting change within a word cannot split the word.
A selection still counts the selected text directly.

Selection-only transactions skip document-wide footnote and image refreshes.
Transactions that edit text update direction, list and outline decorations
from the changed blocks. Long documents allow the browser to skip offscreen
paragraphs, headings and top-level lists. A list keeps its own formatting
context when visible so margins stay inside it as the writer moves in and out.
Leave quotes uncontained. Keep the full text in the DOM for selection,
composition, find and assistive technology.

The widget outlet renders into node-owned containers through React portals.
Widgets inherit localization from the application. Creating a widget must
never set the page's language or direction. Math, diagram and image views
defer expensive work outside the viewport and keep selected or focused
controls mounted. The editor preserves the source for each released view.
Math validation and presentation share a bounded HTML cache. Overflow checks
read geometry in a batch before changing styles, so mounting many formulas
does not force a layout per equation.

## Performance budgets

These are qualification targets. Benchmarks cover editing/projection work; first-viewport
painting, CPU-throttled interaction and physical lower-performance machines require separate
runtime evidence:

- Rich editor code is absent from the initial chat bundle and loaded on demand.
- Formatting-dock expansion does not remount or reparse the document and settles in one animation
  frame for an already loaded editor.
- Typing p95 stays below 16 ms for a 100 KiB representative document and below 32 ms for 500 KiB.
- Opening a 100 KiB document reaches an interactive first viewport within 250 ms on the
  qualification Mac after the lazy chunk is available.
- Heavy diagram activation remains near-viewport gated. Full math viewport deferral must preserve
  layout and focus before it can be qualified.
- Inactive Plotly and Mermaid nodes do not continuously animate or repaint.
- Repeated presentation switches and file changes show no unbounded listener, DOM, or heap growth.

Run the Markdown browser benchmark from `apps/web` in an isolated, otherwise idle window:

```sh
SCIENT_MARKDOWN_PERF_STRICT=1 pnpm exec vp test bench --run --project 'browser*' --fileParallelism=false --maxWorkers=1 src/scient/markdownEditor/prosemirror/performance.browser.bench.ts
```

The maintained [`test:performance`](../../apps/web/package.json) script also includes the
LaTeX performance fixtures. The final web shard runs it without the strict flag. Every run checks the
median keystroke: under 8 ms, or 16 ms for the 500 KiB source document. Pauses on a shared runner
move it far less than the p95. The strict flag adds the p95 targets, which need an idle machine;
CI allows four times as much.
The browser test project passes the runner's strict flag to Chromium at transform time. The ordinary correctness suite does not execute these `.bench.ts` fixtures.
The 100 KiB fixture mounts a real Chromium editor but times synchronous construction, mounting,
mode changes and dispatch; it is not an input-to-paint measurement. The 500 KiB, table and
reference fixtures measure session/projection work without a mounted document. The code-dense
fixture measures mounting 64 persistent code surfaces. The dense 100 and 500 KiB
fixtures measure transaction and decoration work in isolation, with an 8 ms p95 target.
Neither configuration establishes the first-viewport or native-input targets
above without the corresponding runtime evidence.

## Change acceptance

A rich Markdown change is reviewable only when every applicable matrix row has current evidence,
the candidate relationship to current owned main is understood, and the exact candidate has been
qualified in an isolated Scient development app. Passing narrow unit tests, completing a visual
shell, or demonstrating plain-text editing is not product acceptance.

## Search, spelling, and evidence boundaries

Rendered **Find & Replace** searches projected inline text, including table-cell prose, with
case and whole-word options. [`search.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/search.ts)
explicitly skips nested `code_block` nodes, and atom attributes such as TeX, image metadata,
citation fields and raw source are not a full-source search domain. Source view is the appropriate
surface for finding exact syntax. Shared `ScientFindBar` chrome does not give every editor the
same search scope.

Spelling uses the host's editable-text facilities. Desktop's
[`spelling`](../../apps/desktop/src/scient/spelling/) integration enables macOS automatic language
identification, or selects available Windows/Linux dictionaries from system languages and local
text samples. First-use dictionaries may download. Technical fields can opt out; raw source and
citation fields do so. Native suggestions come through
[`DesktopWindow.ts`](../../apps/desktop/src/window/DesktopWindow.ts). These facilities do not
rewrite source until the user accepts a correction, and do not promise grammar checking or
identical browser/native behavior.

The following are source-backed coverage pointers, not executed results for this documentation
change. Remaining scenarios must not be inferred from test filenames or a previous green run.

| Behavior                                            | Implementation and maintained coverage                                                                                                                                                                                                                                                                                                                                                  | Qualification boundary                                                                                                                                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exact reuse, changed-block validation, raw fallback | [`projection.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/projection.ts), [`projection.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/projection.test.ts), [`roundTrip.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/roundTrip.test.ts)                                                                                                   | The October issue audit reproduced neighboring duplicate lists merging with the actual parser; that run is historical; ordinary block checks are not a whole-document equivalence proof |
| Refusal, correction, undo and remount               | [`session.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/session.ts), [`ScientMarkdownWorkspaceSurface.browser.test.tsx`](../../apps/web/src/scient/markdownEditor/ScientMarkdownWorkspaceSurface.browser.test.tsx)                                                                                                                                                          | Pending rich input is memory-only; copy recovery data before restart                                                                                                                    |
| External source and history                         | [`externalProjection.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/externalProjection.test.ts), [`MarkdownSourceSurface.browser.test.tsx`](../../apps/web/src/scient/markdownEditor/persistence/MarkdownSourceSurface.browser.test.tsx)                                                                                                                                | Paired views share history. An outside edit can invalidate individual undo steps.                                                                                                       |
| Nested math/reference input                         | [`mathNodeView.tsx`](../../apps/web/src/scient/markdownEditor/nodes/mathNodeView.tsx), [`mathNodeView.browser.test.ts`](../../apps/web/src/scient/markdownEditor/nodes/mathNodeView.browser.test.ts), [`referenceNodeView.browser.test.ts`](../../apps/web/src/scient/markdownEditor/nodes/referenceNodeView.browser.test.ts)                                                           | Focused fields show outside changes; a selection survives only in its own field, else a caret. During composition the field waits, then the edit goes onto the new text                 |
| Upload and structural insertion                     | [`view.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/view.ts), [`images.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/images.test.ts), [`commands.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/commands.test.ts)                                                                                                                         | The October model probes replaced YAML/math/raw atoms through the insertion transaction; the mounted successful-upload path remains unqualified                                         |
| IME, nested keys and direction                      | [`view.keyboard.browser.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/view.keyboard.browser.test.ts), [`directionPresentation.browser.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/directionPresentation.browser.test.ts), [`tableNavigation.browser.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/tableNavigation.browser.test.ts) | Synthetic DOM composition and selection tests do not establish native IME, screen-reader or every mixed-script caret path                                                               |
| Find                                                | [`search.test.ts`](../../apps/web/src/scient/markdownEditor/prosemirror/search.test.ts)                                                                                                                                                                                                                                                                                                 | Rich text scope, not hidden/nested source                                                                                                                                               |
| Spelling                                            | [`preloadSampler.test.ts`](../../apps/desktop/src/scient/spelling/preloadSampler.test.ts), [`spellingLanguages.test.ts`](../../apps/desktop/src/scient/spelling/spellingLanguages.test.ts)                                                                                                                                                                                              | Dictionary selection/sample tests do not prove OS suggestions on each platform                                                                                                          |

The rich editor, read-only `ChatMarkdown` preview, source ledger/resource inspection, PDF page,
and Pandoc Word conversion use distinct parser configurations. Front matter, case-sensitive fence
aliases, math/image parsing, and raw HTML are explicit parity risks. Shared renderers do not
establish shared grammar. Export qualifications belong to
[document PDF export](./scient-document-pdf-export.md) and its linked conversion owners.
