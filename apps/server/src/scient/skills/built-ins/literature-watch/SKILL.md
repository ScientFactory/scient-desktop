---
name: literature-watch
description: >-
  Follow new papers on a topic over time ("keep me posted on new work about…", "alert me weekly
  to papers on…"): set up, change, pause or run a literature watch. Use systematic-review for a
  one-off systematic search and references for a manuscript's citations.
---

# Literature watch

## Set up or change a watch

Record the topic and exclusions in `request` and what to extract per paper (methods, sample size, code…) in `details`. Ask only if the topic is unclear. Write one query per relevant service, broad enough that a specialist would call it complete: screening removes noise, but nothing recovers a paper the query missed.

- PubMed (biomedicine, psychology): `[tiab]` or `[ti]` terms, truncation such as `hippocamp*`, quoted phrases, `AND`/`OR`/`NOT`. Use MeSH `[mh]` only alongside text terms; new records get MeSH weeks later.
- OpenAlex (every field): title and abstract terms, quoted phrases, uppercase `AND`/`OR`/`NOT`, no commas or pipes.
- arXiv (CS, ML, maths, physics, quantitative biology): `cat:cs.LG`, `abs:"phrase"`, `ti:`, `AND`/`OR`/`ANDNOT`.

**Always calibrate queries first** with `scient_watches({ probe: { queries, days: 30 } })`: verify there are no syntax errors, that counts are plausible (not 0 and not tens of thousands), and inspect sample titles. Adjust queries if needed before saving.

Create with `scient_watch_manage({ change: { action: "create", title, request, details, queries, everyDays } })` (`everyDays: 7` unless asked otherwise). The first run looks back 30 days; runs need Scient open. On creation, report the calibrated 30-day counts, whether the first run started (`firstRunStarted`), and that briefings appear in Library → Watches.

To update an existing watch, read it with `scient_watches({ watchId })`, then call `scient_watch_manage({ watchId, change: { action: "update", ifMatch: settingsVersion, patch } })` with only changed settings. Always probe and update database queries when the topic changes.

## Manage briefings and papers

Read briefing history from `scient_watches({ watchId })` and read a briefing's papers with `scient_watches({ watchId, briefingId, offset })`. To keep, keep-many, dismiss, clear a decision, or write a note at the user's request, call `scient_watch_manage({ watchId, change })`. Pause, resume, run-now, or delete (`confirmDelete: true`, only on explicit user request) with `scient_watch_manage`. Kept Library papers remain if a watch is deleted.

## Run a watch

The run is done only when `scient_watch_publish` returns a `briefingId`. Publish even when nothing fits.

1. Read the watch with `scient_watches({ watchId })` for its definition and any explicit preferences in `recentTriage` notes. A Keep or Dismiss alone is not a standing instruction. Scheduled rounds publish recommendations only.
2. Call `scient_watch_run({ watchId })`, then pass its `runId` on every later call. Follow `instructions.request` and `instructions.details`. Screen every title page for recall (including `noAbstract` papers) until `allTitlesRead` is true (`offset: nextOffset`).
3. Fetch abstracts for candidates with `abstractsFor` (up to 30 IDs per call). For any finalist whose abstract has `abstractCut: true` and may hold a requested detail, call `scient_watch_run` again with `abstractsFor` (up to 10 IDs) and `fullAbstract: true`. arXiv records carry `comment`, which often links code or venue.
4. Publish picks in order of importance (top 8 are featured):
   - `why`: one specific line on why it matters to this watch, not the title restated. Call a result new or first only when the text says so.
   - `details`: one line per requested detail, strictly from text read (e.g., `Code: github.com/…`). Write `not stated in the abstract`, `not in the excerpt` if still cut, or `not stated in the title` for a title-only pick. Never estimate numbers.
   - `evidence`: `"abstract"` only for papers whose abstract you actually read via `abstractsFor` (server-enforced), otherwise `"title"`.
5. When picks support it, write a concise cross-paper synthesis in `summary` citing exact picked candidate IDs like `[c1]` or `[c1, c3]`. Put the main takeaway first and limitations/comparisons in a second paragraph. Leave `summary` empty if no finding is supported.
6. End your reply with one line: papers screened and picked, any service that failed or was partial, and that the briefing is in Library → Watches.
