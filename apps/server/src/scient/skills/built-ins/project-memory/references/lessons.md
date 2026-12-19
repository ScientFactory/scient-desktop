# Lessons

`LESSONS.md` keeps experience that should change how later work is done: mistakes that were caught, corrections from the user and approaches that failed.

Start a new file with this note:

```markdown
# Lessons

> Experience from earlier conversations. A lesson may not fit the current
> situation. Check whether its circumstances apply and reason from first
> principles before following it.
```

Write each lesson so a reader can judge whether it applies:

```markdown
### Count participants, not rows

What happened: row counts of the site B export overstated the cohort,
because the export lists some participants twice.
Do instead: check the unit of observation before computing cohort sizes.
Applies to: exports from the original collection system.
Evidence: Notes/data-validation.md.
```

Record a lesson once and refine it when it recurs. Remove it when the cause is gone, for example after the data is fixed. When a lesson keeps applying, it can become a rule in `AGENTS.md`. Remove it here once it's there.
