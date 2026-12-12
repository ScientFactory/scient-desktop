---
name: check-reported-numbers
description: Check every number in my abstract, text, tables and figure captions against the project's CSVs, notebook outputs, logs or analysis tables; find mismatches and numbers with no source. Use statistics-review for methods and conclusions, references for other papers' numbers, and workspace-readiness-review for project reproducibility.
---

# Check reported numbers

Show whether the analysis outputs support each reported number in scope. Propose corrections and edit the draft only when asked. For a request to check both numbers and statistics, load `statistics-review` too. Cover both the values and the choice of tests in one report. Finish in this turn and put questions at the end.

**For derived numbers, run the comparison in code, even for a short check.** Use `scient_compute_run` or a local calculation to return the draft value, recomputed value and match status together. Base your verdict on that output. If you cannot verify a value, mark it unchecked and say why.

## Inventory first

Go through the draft section by section (abstract, text, tables, captions, supplements in scope) and list every reported number, counting repeats separately: counts, percentages, means and spreads, estimates and intervals, p-values, durations, units. Count them before matching anything, so the coverage you report is a count, not an impression. The inventory is done when every section in scope has been read and every number in it has a row. Numbers that aren't results (citation years, section numbers, external facts) can be grouped and counted rather than traced.

## Trace each number

Find where each number comes from: a file and row or cell, a notebook output (`scient_notebook_read` shows saved outputs without rerunning), a log line. If the project uses Scient linked results, `scient_results_check` reports values that are out of date or edited. Match by meaning, not by resemblance: the same measure, population, time point and adjustment. When several outputs could be the source, prefer the one the methods describe and the run record supports; if they disagree and nothing says which is final, report a source conflict rather than picking the closest value. A file being newer or named "final" is a hint, not proof.

Recompute percentages from source counts and denominators, totals, differences and unit conversions. Use full-precision source values where they exist and round the result to the draft's precision; when only rounded inputs exist, carry their rounding bounds through and call a mismatch only when the draft value falls outside them. No blanket tolerance. Check against the outputs as they stand: a number that appears only after refitting a model or changing a filter has no source.

Give each result occurrence exactly one status (matches, mismatch, source conflict, no source found, source stale or unreadable, or not checked with the reason). A stale value may agree with the draft without verifying it. A missing source leaves the number unsupported, not necessarily wrong.

## Report

Lead with discrepancies that could change a conclusion. Show the draft and source values, both locations and the proposed correction. Group repeated findings without losing their individual ledger rows.

Reconcile the ledger with the inventory before reporting. Restore any missing rows. The total found equals exclusions plus all result occurrences. The status counts must sum to those occurrences. Count only matches and mismatches as checked against a usable source. Give the counts and full ledger for a complete audit.

Honor the requested format and destination. Answer brief checks in chat. Save a single report for a full audit, combining related checks. Before linking it, reopen the saved file and verify it contains the requested findings. For a standalone audit use a new file such as `<draft-stem>.numbers-check.md`. Keep private files outside known shared or synced folders. Check Overleaf links offline with `scient_overleaf_status` when relevant. If the whole project is shared and no private destination is known, use chat.
