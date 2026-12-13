---
name: compare-sources
description: >-
  Compare two or more papers or sources on a question (what each tested, on whom, how, what it
  found, its limits) as a table the user can check and reuse, or turn such a comparison into a
  cited paragraph or methods justification in a document they name. The papers can be in the
  Library or named by title, DOI or citation key. Use references to check a manuscript's
  references and systematic-review for a systematic review.
---

# Compare Sources

Make each cell traceable to what you read. Show how the papers differ and why, leaving the conclusions to the researcher.

Finish the comparison in this turn and state any gaps. For a chat-only comparison, give the evidence in the reply and leave files, Library pins and bibliographies unchanged.

## Find the sources

Compare the sources the user named. Find each in the Library (`scient_sources_list`, `scient_sources_get`) by title, citation key or source ID. When a name fits several sources, ask which one they mean. When it fits none, identify it by its DOI, PMID, arXiv ID, ISBN or publisher record (search first for a title). Ask only if you still can't tell which work is meant.

When the user asks you to fetch or add sources, or says to get what you need, use `scient_sources_add` for missing records and `scient_paper_get` with each record's `sourceId` for missing PDFs. Check that each PDF is attached before reading it through the Library. For downloads without Library changes, skip adding records, pass `addToLibrary: false` to `scient_paper_get` and read the saved files directly.

Without permission to download or add sources, use existing Library records and open text with a stable link. If the user asks you to write nothing, use existing citation keys and give the comparison in chat. Mark cells based only on the abstract.

## Choose the columns

Let the question set the columns. For empirical work without a specific question, compare design, population, intervention or exposure, comparator, outcome measurement, key results and risk of bias or limitations where relevant. State the focus and continue.

## Read

Read each paper with the Library tools: the abstract of every source, and the full text wherever a cell is specific (a number, population, measure, method or limitation). Record for each source whether its cells rest on full text (opened in this task), the abstract or metadata only. Identify any open full text used in place of a missing or unreadable PDF. Without full text, limit claims to the abstract or metadata you saw. If a number sits in a figure or table that text extraction garbles, look at the page image or mark the cell `Could not assess`.

## Write the comparison

Unless the user specifies a different format, save a standalone comparison as a new Markdown document such as `comparisons/<short-title>.md`. If you use project citation keys, point the front matter to the bibliography that defines them (`bibliography: ../references.bib` from `comparisons/`). Include the following in the requested output.

1. The question, and the sources compared.
2. The table, one row per source and one column per aspect.
3. One short section per finding worth using: what it is, which papers show it, and the citations.
4. Coverage: for each source, full text, abstract or metadata only, the pages read, and what was not read and why. Then the date.

Every cell:

- **Kind.** Reported (what the paper says); derived, with the derivation and units ("difference 4.2 percentage points: 12.1% vs 7.9%"); or interpretation, beginning "Interpretation:". The reader can always tell which.
- **Numbers.** Each result with its measure, the population or denominator, the time point, whether it was adjusted, and its uncertainty (confidence or credible interval, or standard error). An SD is the spread of the data, not uncertainty. Odds ratios, risk ratios, hazard ratios and mean differences are different measures, as are estimates of different quantities: keep them in their own terms, with no computed winner or pooled number. Say when a paper's primary outcome is not the outcome of the question.
- **Citation.** Cite every substantive cell with an existing project key or, if none resolves, a stable link or source identifier. Give the PDF page you checked and the printed page when visible (`[@smith2020, p. 1123] (PDF page 4)`). For unpaginated sources, give the section, table or figure. Use `scient_sources_cite` only when pinning sources and updating the managed bibliography are in scope. Even for an existing key it can write files. Report any warnings, including retractions.
- **Empty is never blank.** `Not reported` when you checked the relevant text and it doesn't say; `Could not assess` when its text was unavailable or unreadable; `Not checked` when you didn't look. A search that finds nothing is not proof of absence.
- **Quotes** are short, checked with `scient_sources_quote_check`, and copied from the text it returns.

Between the papers:

- Flag when two may report the same study or overlapping data (same trial, cohort, dataset, authors and period), when one pools the others (a meta-analysis that includes the trials beside it), or that you can't tell. One study counts once as agreement.
- Explain differences (population, setting, measures, outcomes, datasets, analysis) rather than declaring a winner, in terms of what you observed: "not reported in the full text", not "not done".

The comparison is done when every cell has content or one of the three empty labels, every substantive cell has a citation and locator, and the coverage section covers every source. Confirm each citation names the work you read. Link any saved comparison.

## Use it in the user's work

When the user asks, write a cited paragraph or methods justification from the comparison into the document they name, at the place they say. Use only claims supported by the comparison and follow the document's citation style. Reuse its keys where possible. If a citation cannot resolve within the requested edits, mark it and explain what is missing. Check the passage against the table and show what changed, including any bibliography updates.
