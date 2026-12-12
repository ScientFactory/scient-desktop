---
name: ml-evaluation-audit
description: "Audit whether I can trust this machine-learning score before submission: train/test splits, leakage, tuning, baselines, metrics and variation across runs. Use check-reported-numbers for score transcription, statistics-review for general inference, reporting-guideline-check for a checklist, and workspace-readiness-review for reproducibility."
---

# ML evaluation audit

Would this score hold up on new data in the intended setting? Audit existing runs without retraining or changing code, data, splits or project notes unless the user asks for that work. Finish the audit in this turn and put questions at the end.

## Read

Read the claim, the methods, the pipeline code and configuration, split files, predictions and run logs. Work out the intended use, the unit that must be independent between training and test (patient, subject, site, document, time period), how and when the label was determined, and which inputs would be available at the intended prediction time. Mark unknowns instead of guessing them.

## Check

- **Leakage across the split.** Where identifiers allow, compute how many test units also appear in training (count, denominator and percentage) rather than saying leakage is possible. Check duplicates and near-duplicates. Trace every fitted step (imputation, scaling, feature selection, resampling, encoding, learned representations) and confirm it was fitted on training data only, within each fold. Look for features that encode the label or arrive too late for prediction. A sample drawn before prediction may have a result that arrives later.
- **Tuning and selection.** Hyperparameters, features, thresholds, checkpoints and calibration chosen without touching the final test set; repeated test access or best-of-many runs reported as one.
- **Baselines and metrics.** Methods compared on the same cases and splits, with simple baselines. Metrics that suit the task and the claim: for a rare outcome, judge results against the prevalence and a trivial baseline, and report discrimination, precision-recall and calibration rather than accuracy alone (the chance level for precision-recall is the prevalence, for ROC AUC 0.5); for multiclass or regression, the averaging and the naive baseline.
- **Uncertainty.** Variation from training (seeds, splits) is different from sampling uncertainty on the evaluation population (an interval or resampling at the independent unit, keeping pairs when models share test cases). Say which of these the available runs and predictions can show; a single run reported without either is a finding.
- **Claims.** Generalisation, superiority and readiness for use, each against the evidence actually shown.

Do counts and metric checks in Scient Compute on the project's data, without saving intermediate files to the project. Read saved notebook outputs with `scient_notebook_read` and rerun notebooks only when asked. For linked results, use `scient_results_list` to trace the saved revision and `scient_results_check` to check values in the manuscript. Every run, count and interval in the audit comes from the project or your own computation. For each area in scope, identify a problem, give evidence that the practice is sound or explain why you couldn't check it.

## Report

Lead with what the score can support. For each problem give the location, evidence (including measured overlap or other counts), impact and proposed fix. Include what was sound and what couldn't be checked.

Honor the requested format and destination. Answer brief checks in chat. Save a single report for a full audit, combining related checks. Before linking it, reopen the saved file and verify it contains the requested findings. For a standalone audit use a new file such as `<draft-stem>.ml-evaluation-audit.md` or `ml-evaluation-audit.md` for code alone. Keep private files outside known shared or synced folders. Check Overleaf links offline with `scient_overleaf_status` when relevant. If the whole project is shared and no private destination is known, use chat.
