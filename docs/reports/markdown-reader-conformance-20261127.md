# Markdown reader conformance (2026-11-27)

A Markdown file is read by four separate parsers. Part 1 answers the question asked: should they share one parse? Part 2 lists the other defects found while measuring; each is independent of that answer.

Measured on `main` with the pinned Pandoc 3.11: the 50-case probe at `4b5d986421`; the repository test, the Word prototype and the corpora at `b381a2eede`, run on 2026-11-27 and 2026-11-29. Findings marked [run] were reproduced by running code; [code] were read in the code.

## Summary

- Core Markdown and the font forms Scient writes read the same in the editor, the PDF export and Word.
- **Part 1.** A prototype built the Word export from the PDF export's parse. It works: on the measured corpora, Word stays the same except for math, where it follows Scient's rules instead of Pandoc's, including two of their defects. But the gain is mostly math, and the character styles of the coming batches (underline, colours…) are written as HTML, which the PDF export reads after the shared step, so Word would still need its own pass for each of them. A targeted fix of Word's backslash math gives most of the gain for much less.
- **Part 2.** Four defects to fix whatever is chosen: editing a paragraph escapes unrecognised inline HTML; raw HTML is treated three ways; the PDF export rewrites `\(…\)` in some places; a unit such as `s$^{-1}$` is not read as math.
- Recommendation: fix the escaping and decide the raw-HTML policy before the colours batch; fix the PDF export's math defects; fix Word's backslash math directly; do not move Word to the PDF export's parse now; make the PDF export recognise style tags as the editor and Word do, once the raw-HTML policy is decided (not tested).

## The four readers

- **Rich editor**: markdown-it with 10 custom rules in `markdownEditor/prosemirror/schema.ts`.
- **Source ledger**, which finds block boundaries for source preservation: micromark with gfm, math and front matter (`packages/scient-markdown/src/sourceLedger.ts`).
- **PDF export**: it renders the document on a dedicated page that the desktop prints to PDF, reading the Markdown with remark and rehype, plus Scient's math, direction, font and alert steps.
- **Word export**: Pandoc `commonmark_x` reads the raw file, then Scient's passes (`applyScientStructure`, `pandocCitations`, `pandocDirection`, `pandocFont`, `pandocResources`, `pandocTableSpacing`) rework the AST before `-f json -t docx`.

The ledger already uses micromark with gfm, math and front matter, close to the PDF export's parse but without Scient's dollar and backslash rules; it only needs block boundaries, and it is checked against the editor's block count. The editor and the PDF export share Scient's dollar rules (`scientSingleDollarMath.ts`, a micromark extension) [code]. The font span shares one style parser, `fontSpans.ts`, but each reader matches the tag itself [code].

## Part 1. One parse for all readers?

### Where the readers disagree today [run]

1. **Math in Word.**
   - `\( … \)` and `\[ … \]` lose their backslashes: `(e^{i\pi}+1=0)`.
   - In `**Only with $name** keeps … its exact `$name`.` (`docs/user/composer.md`), Pandoc reads from the first `$` to the one inside the code span as math. Word prints the paragraph without its bold and code and adds "Could not convert TeX math" to its notes. Found in 3 of 339 repository files.
2. **Font span variants.**
   - A capital `<SPAN>`, a single-quoted `style` or an extra attribute is sized in the PDF export only.
   - A space after the colon, a trailing `;`, two declarations, `px`, `em`, `&quot;` quotes or an unknown font is source in the editor and plain elsewhere.
   - Same-kind nested spans are sized in the PDF export and in Word, and kept as a source block in the editor.
3. **Other Scient syntaxes.**
   - Wiki links: a link in the editor, literal `[[…]]` in the PDF export, plain text in Word.
   - Citations: an item in the editor, literal `[@key]` in the PDF export, and in Word too when the document has no bibliography.
   - GitHub alerts: plain text in the editor, an alert in the PDF export, a titled box in Word.
   - Single tilde: `~single~` is struck through in the PDF export, literal in the editor and in Word.
4. **What agrees.**
   - 24 of the 50 probe cases have identical inline text and styles in all three readers. Block structure, math content, link targets and checkbox state were not compared.
   - Agreeing: every form Scient writes (sizes, fonts, nesting, in bold, in links, around math, in Hebrew), emphasis, links, headings, lists, tables, quotes, escapes, `$…$` and `$$…$$` math, code blocks.
   - The ledger finds the same number of blocks as the editor in every case.

### A prototype: Word from the PDF export's parse [run]

**The idea.** The PDF export already parses the file into mdast. The Word export could build its Pandoc JSON from that tree instead of having Pandoc reread the file. Scient's passes, the reference document and the writer stay.

**The prototype** (local, about 230 lines) turns the PDF export's mdast into Pandoc JSON shaped exactly like Pandoc's own reader output: raw HTML as `RawInline` and `RawBlock`, task boxes, tables, alerts, wiki links, heading identifiers and YAML metadata. The converter's read step was patched locally to take this JSON.

**The measure.** For each file, Pandoc's own JSON was compared with the prototype's, whole document and metadata included. When the JSON is identical, everything after it is the same code, so the Word file is the same; on the first corpus, the real export confirmed it.

**Three corpora:**

1. **30 Scient-style documents**: 20 written for this test (thesis chapter with front matter and citations, Hebrew notes in direction divs, lab report, meeting notes, memo with font spans, agent output with raw HTML, bilingual glossary, lists, tables, images, alerts, headings with duplicate and Hebrew titles), one real test document written in Scient, and the 9 Word fixtures of `pandocWordFixtures.ts` (math, tables, Hebrew, code, images, footnotes, citations with a bibliography, a conversation export). Identical in 25. The 5 others differ only in math:
   - `\( … \)` and `\[ … \]` become math (3 documents);
   - the `$name` paragraph keeps its bold and code (1);
   - `\[not math\]`, written to escape brackets, becomes display math (1);
   - in one of the first three, `s$^{-1}$` becomes literal text, a regression (part 2, finding 4).

   The last two already read this way in the editor and in the PDF export.

2. **The 50 probe cases**: identical in 48; the two others are `\( … \)` and `\[ … \]`.
3. **339 Markdown files of this repository** (every `.md` over 2 KB in `docs/`, `packages/` and the READMEs), mostly developer docs: identical in 335; 3 are the dollar paragraphs (one also shows the code-span defect of part 2), 1 is the code-span defect alone.

The generator was adjusted while comparing on these corpora. 15 hand-written edge cases outside them found 4 more differences: two generator gaps (`1)` lists, emphasis in image alt text) and two readings where the PDF export and Pandoc differ (`~single~`, a trailing `_` in a bare URL). The prototype also does not pass on Pandoc's reader warnings, which feed Word's notes.

Not covered: LaTeX documents, which keep Pandoc's LaTeX reader; files opened in Word by a person; a large set of real user documents.

### What the shared parse would not share [code]

Scient writes character styles as HTML: font spans, and in the first editing batch `<u>`, `<sub>`, `<sup>` and a small-caps span. The PDF export recognises them after the Markdown parse, when it builds HTML (`documentFont.ts` and its sanitizer schema). In the tree Word would receive, they are still raw HTML, so Word keeps its own passes for them (`pandocFont`, and `pandocStyleTags` in the first batch).

For scale, in the code that reads and writes Markdown, the first batch changed (lines added plus removed, outside tests) 160 lines of shared definitions, 166 in the editor's parser and writer, 57 in the ledger, 22 in the PDF export and 92 in Word. Its commands and interface came on top, and no option changes them. A shared parse would at most save part of the Word and PDF export lines of each batch.

### Making the readers recognise the same style tags

There are two ways.

1. **Through a shared parse: not recommended.** A step added to the shared parse would turn Scient's tags into tree nodes, so the PDF export and Word receive ready-made styles. It complicates more than it saves:
   - it first needs the whole move of Word to the PDF export's parse (the second option below);
   - the step must pair opening and closing tags, which the Markdown parser leaves as separate pieces of raw HTML;
   - the editor keeps its own parser, so the rule would still be written twice instead of three times.

   A variant, building Word from the PDF export's later HTML tree, where the styles are already matched, is a larger rewrite of the Word passes: that tree also holds footnotes, math and alerts as rendered HTML.

2. **Without a shared parse: recommended.** The editor and Word already test the opening tag as written against shared definitions (`fontSpans.ts`, and `styleTags.ts` in the first batch). The PDF export does not. It checks only the `style` value of a `<span>`, after rehype-raw has built HTML elements: by then the tag name is lowercased, the quoting is gone and other attributes are ignored. This is why the font span variants listed above are sized in the PDF export only. `<u>`, `<sub>` and `<sup>` are not checked at all: the sanitizer lets them through in any form. If the PDF export tested the raw tag text with the same shared definitions, before building HTML, one rule would decide which tags are styles in all three readers, and each batch would define its tags in one place. Two limits remain:
   - the PDF export would also have to stop accepting these tags through the sanitizer and the `style` read, so this depends on the raw-HTML policy;
   - the editor and Word pair opening and closing tags differently (nesting, code or Markdown inside the pair), so one pairing rule must be chosen and followed by all three.

   Not tested.

### Options

1. **Targeted fix of Word's math.** Before Pandoc reads the file, rewrite `\( … \)` to `$…$` and `\[ … \]` to `$$…$$`, using the span detection of `normalizeScientMathDelimiters` (already shared with the conversation export) once finding 3 of part 2 is fixed. The pass must write `$…$` without inner spaces, because Pandoc does not read `$ x $` as math, and `\(x\)2` stays literal because Pandoc rejects `$x$2` [run]. `|` inside `\(…\)` in a table cell may need the protection the PDF export applies (`protectScientMathTablePipes`); not tested. Cost: small. The rare dollar misreads stay.
2. **Word from the PDF export's parse.** Fixes Word's backslash and dollar misreads and makes Word read Markdown like the PDF export, except where the generator imitates Pandoc (wiki links). Cost: moderate, in two parts: moving the PDF export's parse (about 850 lines in `apps/web`, plus `scientWordsMath.ts`, 402 lines, which it imports) to a package the server can use, and a tested generator. It also adds a hand-written Pandoc JSON format to check at each Pandoc upgrade, and moves parsing out of the bounded Pandoc process. Word would share the PDF export's defects (part 2, findings 3 and 4), and later each fix to the PDF export's Markdown parse, though not to its HTML steps, would fix Word too. It saves little on the coming batches.
3. **All readers from one parse.** The largest, mostly in the editor: its 10 rules would become micromark extensions and its source-preservation guarantees must be kept.

Costs are estimated from reading the code, not measured.

## Part 2. Defects to fix whatever is chosen

1. **Unrecognised inline HTML is rewritten on edit** [run].
   - Take `A <b>x</b> word.`, `A <span style="font-size: 18pt">x</span> word.` or `A <!-- note --> word.`. Typing one character elsewhere in the paragraph saves `A \<b>x\</b> word.!`.
   - Only the edited paragraph is affected, and the exact font form is kept.
   - The saved file loses its HTML for every reader. No test covers this yet.
   - Cause: the editor tokenizes with `html: false`, so the tags are plain text to it and are escaped when written back.
2. **Raw HTML has three policies** [run].
   - The editor shows it as source: an inline tag as literal text (`A <b>x</b> word.`), an HTML block as a labelled source block.
   - The PDF export renders the tags of GitHub's safe list, the default schema of rehype-sanitize (`<b>`, `<i>`, `<sub>`, `<sup>`, `<table>`, `<details>`, `<div>`, `<span>`…), without their `style` except Scient's font forms. It removes any other tag, keeps its text and adds an export note ("HTML <u> is not supported in exported documents and was left out.") [code]. `<u>` and `<mark>` are outside the list; a colour `style` on a `<span>` is removed without a note.
   - Word turns `<br>` into a line break and removes all other raw HTML, with a note except for comments. It keeps the text of inline tags, but an HTML block such as `<table>` disappears with its text.
   - Comments are literal text in the editor and hidden in the PDF export and in Word.

   **The decision.** It concerns HTML that is not one of Scient's own forms (font spans, and in the first editing batch `<u>`, `<sub>`, `<sup>` and the small-caps span). Whatever is chosen, the file keeps its HTML (finding 1). Each policy applies to all three readers:

   - **A. Source everywhere.** The editor is unchanged; the PDF export and Word print the tags as text. What is exported matches what the editor shows and nothing is lost, but exported documents show code, and what the PDF export renders today (`<b>`, HTML tables) would print as tags. Cost: small, in the two exports.
   - **B. One shared list of tags, rendered everywhere.** In the editor, each listed tag becomes formatting the author can edit, as the first batch does for `<u>`, `<sub>` and `<sup>`; Word maps each one to its own formatting, as the first batch also does. Inline pairs such as `<b>` and `<i>` can reuse the first batch's shared tag reader; blocks such as `<table>` or `<details>` need new editor blocks. Best rendering, but every listed tag must be supported in three readers, and one more choice is needed: when a paragraph holding `<b>` is edited, keep `<b>` or write `**`. Cost: moderate for inline pairs, large for blocks.
   - **C. Tags removed everywhere, text kept.** The PDF export and Word stay close to today (Word must keep the text of HTML blocks). The editor cannot remove tags without changing the file, so it keeps showing them as source and still differs from the exports. Formatting is lost, with a note. Cost: small.

   Recommended: B for a short list, C for every other tag. The list holds Scient's own forms plus `<br>`, `<b>` and `<i>`, which agents write and the first batch's mechanism can read. Any other tag stays a source island in the editor, as the editor principles require ("Rich when possible, source when necessary"), and the exports keep its text with a note. The readers then agree on everything they render, and nothing is lost without a note. One consequence: the PDF export stops rendering tags outside the list, so an HTML table prints as plain text with a note.

   Costs are estimated from reading the code, not measured.

3. **The PDF export rewrites `\(…\)` in some places** [run].
   - In ``Fences ` ```math ` and `\(x\)` here.``, the PDF export shows the second code span as `$$x$$`. The editor shows `\(x\)`. Seen in `docs/internals/scient-math.md` and `docs/user/math-in-chat.md`.
   - `Value \(x\)2 here.` shows `$$x$$2` in the PDF export, text the author never wrote. The editor shows math.
   - Cause: `normalizeScientMathDelimiters` rewrites `\(…\)` to `$$…$$` before parsing. Its code-span detection is confused by the earlier span, and in the second case Scient's dollar rules then reject the rewritten `$$x$$`.
4. **A unit exponent is not math** [run].
   - `Rates of $10^{-3}$ s$^{-1}$.` shows `s$^{-1}$` literally in the editor and in the PDF export: Scient's dollar rules do not read a `$` placed right after a letter as math (the exact guard was not traced). Word, through Pandoc, renders it as math today.

Fixes for findings 1, 3 and 4 will follow in separate PRs.

## Recommendation

1. **Before the colours batch, fix the escaping** (part 2, finding 1), on top of the first editing batch, which changes which tags the editor recognises. Each batch adds HTML that agents write with variants, so the risk grows with each one. The fix does not depend on the policy below: whatever the policy, the file keeps its HTML.
2. **Before the colours batch, decide the raw-HTML policy** (part 2, finding 2: three policies, B for a short list and C for the rest recommended).
3. **Fix the PDF export's math defects** (part 2, findings 3 and 4).
4. **Fix Word's backslash math directly** (option 1).
5. **Do not move Word to the PDF export's parse now.** Once Word's backslash math is fixed directly, its own gains are the rare dollar misreads and future fixes shared with the PDF export, for a moderate cost and a hand-written format to maintain. The prototype shows it would work, changing only math on the measured corpora, so it stays available if Markdown-level divergences grow.
6. **Before the colours batch, once the raw-HTML policy is decided, make the PDF export recognise style tags from the raw tag text, with the definitions the editor and Word already share**, so one rule decides which tags are styles in all three readers; then choose one pairing rule for all three. This needs no shared parse. Not tested.
7. **Add each batch's forms to the repository test**, so a new divergence between the editor and the PDF export shows at once.

## Repository test

`apps/web/src/scient/documentPage/markdownReaderConformance.browser.test.tsx` (browser project) reads 35 short sources with the Rich editor and the real page the PDF export prints, and compares inline text and styles. 18 differ today; `KNOWN_DIVERGENCES` pins both readings of each, including part 2's finding 3. It cannot see math content, inline versus display math, or part 2's finding 1, which needs an edit. When the first editing batch lands, its `html u` and `html sub and sup` entries may change; whichever PR merges second updates them.

## Reproducing

The Word probe, the prototype, its read patch and the corpora were local and are not in this PR. They can be added as integration tests if useful.

## Not covered

LaTeX documents, pasted content, documents opened in Word by a person, and the chat renderer.
