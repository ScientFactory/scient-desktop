---
name: statistics-review
description: Check the statistics in my results, table or analysis before I send it; are the tests, uncertainty and conclusions right? Use check-reported-numbers to match draft numbers to outputs, ml-evaluation-audit for model evaluation, and reporting-guideline-check for a journal checklist.
---

# Statistics review

Check each test and estimate in scope. Leave the draft and analysis unchanged unless asked to edit them. Finish the review in this turn and put questions at the end.

## Read

Read the results and whatever explains them: methods, table notes, the analysis plan or preregistration, and linked outputs or notebooks (`scient_notebook_read` shows saved outputs without rerunning anything). Work out the question, the design, the outcome, the comparison and the analysed population. Note what is missing instead of guessing it.

## Check

Keep a ledger of every reported test and estimate: where it is, the estimate with its uncertainty, n, the test statistic, df where the test has them, and the p-value. Then look for the problems that matter in practice:

- **Wrong test for the design.** Check that each test fits how the data were collected and what they look like. Identify the independent sampling or assignment unit (participant, animal, cluster) and check that the analysis handles clustering and repeated measurements; check each n against its stated unit, and df against the model and test.
- **Incomplete or inconsistent reporting.** An effect without its size or interval, spread and precision confused (SD, IQR vs SEM, CI), p-values printed as `.000` (should be `p < .001`), or a p-value that cannot follow from its statistic and df. Recompute what you can from the reported values. Call a mismatch only when the reported details (df, sidedness, corrections) determine the calculation and the result falls outside rounding; if a missing detail could explain the difference, say which detail is needed and mark the value unverified. Use Scient Compute for the arithmetic.
- **Multiplicity and selection.** Many outcomes, subgroups or analyses with no plan or correction, outcomes that differ from the plan, or selection that reuses the data being tested.
- **Conclusions the numbers don't support.** A difference claimed from one significant and one non-significant result without a test of the difference; non-significance read as no effect; causal claims without a design and stated assumptions that support them; statistical significance read as importance; post-hoc power used to explain a null.

Every number in the review comes from the draft, the outputs or your own recomputation. Give every ledger row a status (checked, problem, or not checkable and why).

## Report

Lead with the problems most likely to change a conclusion. Give the location, evidence, consequence and fix for each. Distinguish a demonstrated analysis error from an omission that prevents verification. Include the ledger, what to keep and any unresolved questions.

Honor the requested format and destination. Answer brief checks in chat. Save a single report for a full audit, combining related checks. Before linking it, reopen the saved file and verify it contains the requested findings. For a standalone audit use a new file such as `<draft-stem>.statistics-review.md`. Keep private files outside known shared or synced folders. Check Overleaf links offline with `scient_overleaf_status` when relevant. If the whole project is shared and no private destination is known, use chat.
