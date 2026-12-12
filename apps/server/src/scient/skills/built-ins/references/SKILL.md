---
name: references
description: >-
  References, citations or bibliography of a paper, thesis, grant, review or report, for the
  whole document or a passage, or the project Library's records. Check or verify references,
  fix citations and bibliography entries, find sources for claims, methods, instruments,
  software, data or guidelines, find better or newer references, and judge whether cited work
  supports the text. Use compare-sources for an evidence table of named papers and
  systematic-review for a database search and screening. Writing a literature review from
  scratch is a different task.
---

# References

The goal is a draft in which every citation points to a real work, described correctly, that still stands and supports the sentence citing it, and in which everything that needs support has it. The researcher owns the scholarship: find the problems, show the evidence, fix what is clearly wrong when asked, and leave real choices to them.

Match the check to the request. For a bibliography cleanup, repair the records and flag any claim problems you notice separately. A support check follows each claim to its source. A full review covers both. Finish the requested checks in this turn and say exactly what remains unresolved.

## What the tools cover

`scient_references_check` checks records against registries, one identifier per entry. Its coverage has limits that it doesn't always flag:

- `ledger` lists the entries it handled, including ones it could not check; read `notes` even when `complete` is true.
- It stops at 500 references and 300 findings (`omittedFindings`); a second run covers the same ground.
- It reads the named file and the bibliographies it finds. Check the returned `files` list for gaps such as LaTeX `\input` and `\include` files.
- Hand-typed citations in a Word file with reference-manager fields can be missing from it.
- It checks records only. A clean result says nothing about support.

`scient_references_resolve` applies a finding's `fix` as the check returned it; a stale fix means the file changed, so check again. Search the Library before anything else. Many computer-science conference papers and mathematics books have no DOI: use proceedings, publisher and zbMATH records for them, and the issuing body for editions of guidelines, manuals and software.

The writing calls are `scient_references_resolve`, `scient_paper_get` (saves a PDF and files it in the Library when permitted, unless you pass `addToLibrary: false`), `scient_sources_add`, `scient_sources_import_file` (adds a project's .bib, .ris or CSL-JSON file to the Library, skipping entries it holds), `scient_sources_cite` (can pin sources and update the bibliography) and `scient_sources_bibliography` (writes `references.bib` and `references.json`). Keep to the project folder, and leave `.scient` files to the tools.

## What to check

- **Records.** Run `scient_references_check` and read all of it before editing. Build your own inventory of the citations and reference list in scope and reconcile it with the ledger, so every reference ends up in your report. A difference is a lead, not a verdict: abbreviations, online and print years and indexing gaps all cause them. Find the record yourself for a reference without an identifier.
- **Support.** Grade each claim against each source cited for it. A paper may support one sentence and contradict the next. Typical failures: narrower than claimed (association as cause, mice as humans, healthy volunteers as patients, a lab feasibility study as home efficacy), the opposite or a null result, the wrong paper, a review cited for a primary finding, a different number. Grade it supports, partly supports (say which part), does not support, contradicts, or not assessed.
- **Not only findings.** Methods, instruments, statistical procedures, software, datasets, guidelines, criteria and figures about the world each need the source a reader would check: the original or standard reference for what was used.
- **Versions and currency.** Guidelines, reporting standards, scoring manuals, criteria and software have versions, and figures about the world date. Search for a later edition or estimate and record what you found. Keep the edition the work actually used. Flag newer editions or estimates for the author's decision.
- **Evidence against.** When a sentence states a general or strong effect, look at later work before calling it supported: replications and meta-analyses since the cited year, and papers citing the source. Report important contrary evidence.
- **Gaps and better references.** Sentences, including paragraph openers, that state a finding, number or trend, or use a named method, instrument or tool, with no citation; and better choices: primary over review, published over preprint, newer where the field has moved. For each gap, give at least one checked candidate, or say what you searched.

Read the abstract for each support judgement and the full text where the claim is specific or the abstract leaves it open. For a long document, take claims the argument rests on first, then numbers, then retracted or contested sources, then the rest.

For a full review, account for every reference with a record status, every claim–source pair with a support grade or reason it could not be assessed, and every gap with a candidate or search record.

## Evidence rules

- **Never cite from memory.** Every reference you add or suggest, in the draft or the report, comes from a scholarly record or publisher page found in this task, read far enough to judge support. Copy its details, every author included, from that record; give its DOI or other stable identifier when it has one, and mark any detail you could not confirm.
- **Report what you observed, and where:** "the DOI does not resolve", "none found in PubMed and Crossref". For each judgement, say whether it rests on full text (opened in this task), abstract or metadata. Say whether a page number is the PDF page or the printed page. Give confidence in words with a reason.
- **Missing from indexes is common** for books, manuals, reports, theses and proceedings. Search title, authors and venue before calling a reference likely fabricated.
- **No suitable source is a valid answer.** Propose narrowing the claim rather than attaching a weak citation.

## Changing the draft

For a check alone, leave the draft, bibliography and Library unchanged. Skip the writing calls. Read available Library text and open web text without saving it. Identify inaccessible papers and what you need to verify them.

Apply only the kinds of fixes requested.

- **Bibliography.** Use `scient_references_resolve` for verified fixes and the source record for other details. For a missing entry, use the sentence, key and year to identify the work. Confirm any new identifier resolves to it.
- **Citations.** Supply the citation for a named method, instrument, software, dataset, guideline or author. Correct a misattribution by tracing the claim to its actual source, including the primary study behind a review.
- **Claim revisions.** When asked to revise the prose, narrow overclaims to what their source shows in the author's own words where possible. Attribute contested findings ("X et al. reported …") and propose the contrary evidence. Otherwise suggest the wording in the report.
- **When the cited work can't be found** and its identifier belongs to a different paper, keep the entry as it is, report the work as not found and the claim as unsupported, and list it as a decision for the author.
- **A claim resting on a retracted, nonexistent or contradicting source** is always flagged. Propose a supported revision or removal for the author to decide. A newly found study is a separate evidence choice.
- **Propose, for the author to decide:** newly found studies as evidence, contrary evidence, new sentences, version changes, published versions of cited preprints, choices between alternatives, and anything that adds to or removes from the argument. The author must stand behind every sentence.
- **Keep what the author stated:** a venue, year or edition the records lack is marked unconfirmed; uncited bibliography entries stay and are listed; author lists stay complete; verification notes go in the report, not in bibliography fields.

Reread the edits and rerun `scient_references_check`. For LaTeX, check that new text escapes `_`, `&` and `%`, and build with `scient_latex_build` when in scope.

## Report

Honor the requested destination. Give standalone checks in chat. Combine related checks in one report. For substantial repairs, save and link a new report such as `main.references-check.md`. Keep private files outside known shared or synced folders. Check Overleaf links offline with `scient_overleaf_status` when relevant. If the whole project is shared and no private destination is known, use chat.

Put the most serious issues first, each with location, problem, evidence (a short quote with its location and what you read), fix applied or proposed, and confidence. Then the decisions for the user, then the references that were fine (one line each, or grouped for a long list).

Say plainly whether the check is complete, with the coverage: references checked out of the total, claims checked for support, and anything skipped (caps, unvisited files, papers not read). Check that any file you saved holds what you describe.
