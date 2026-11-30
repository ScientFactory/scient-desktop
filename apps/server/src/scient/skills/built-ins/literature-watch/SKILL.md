---
name: literature-watch
description: >-
  Follow new papers on a topic over time ("keep me posted on new work about…", "alert me weekly
  to papers on…"): set up, change, pause or run a literature watch. Use systematic-review for a
  one-off systematic search and references for a manuscript's citations.
---

# Literature watch

## Set up or change a watch

Record the topic and exclusions in `request` and what to report per paper (methods, sample size, code…) in `details`. Ask only if the topic is unclear. Write one query for each service that covers the field, broad enough that a specialist would call it complete: screening removes noise, but nothing recovers a paper the query missed.

- PubMed (biomedicine, psychology): `[tiab]` or `[ti]` terms, truncation such as `hippocamp*`, quoted phrases, `AND`/`OR`/`NOT`. Use MeSH `[mh]` only alongside text terms; new records get MeSH weeks later.
- OpenAlex (every field): title and abstract terms, quoted phrases, uppercase `AND`/`OR`/`NOT`, no commas.
- arXiv (CS, ML, maths, physics, quantitative biology): `cat:cs.LG`, `abs:"phrase"`, `ti:`, `AND`/`OR`/`ANDNOT`.

Save with `scient_watch_save`, `everyDays: 7` unless asked otherwise. The first run looks back 30 days; runs need Scient open. On creation, say whether the first run started (`firstRunStarted`) and that briefings appear in Library → Watches. To change a watch, read it with `scient_watches` and send its whole definition with `watchId`, including the details to keep.

## Run a watch

The run is done only when `scient_watch_publish` returns a `briefingId`. Publish even when nothing fits.

1. Read the watch with `scient_watches`. Apply its request, its details and any preference the person stated in a `recentTriage` note. A Keep or Dismiss alone only records what they filed.
2. Call `scient_watch_run` with the `watchId`, then pass its `runId` on every later call. Check each service's status. Screen every title on the page for recall: keep anything that could be on topic, including `noAbstract` ones. While `allTitlesRead` is false, call again with `offset` set to `nextOffset`.
3. Read the kept candidates with `abstractsFor` (up to 30 ids a call). A paper without an abstract can still be picked on its title. arXiv records carry the authors' `comment`, which often links code.
4. Publish picks in order of importance; the first 8 are the briefing. For each:
   - `why`: one specific line on why it matters to this watch, not the title restated. Call a result new or first only when the text says so.
   - `details`: one line per thing the watch asks about, only from text you read, such as `Code: released (github.com/…)`. For a missing detail write `not stated in the abstract`, `not in the excerpt` when `abstractCut` marks the abstract cut short, or `not stated in the title` for a title-only pick. Never estimate numbers.
   - `evidence`: what you actually read.
5. End with one line: papers screened and picked, any service that failed or was partial, and that the briefing is in Library → Watches. If publishing fails and cannot be retried, say the run is unfinished and why.
