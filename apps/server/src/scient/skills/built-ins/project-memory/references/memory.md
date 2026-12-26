# Memory

`MEMORY.md` keeps what a later conversation should know and would otherwise rediscover or get wrong. Leave out what the files already show.

Start a new file with this note so every reader weighs it correctly:

```markdown
# Memory

> Notes from earlier conversations. They can be incomplete, outdated or
> wrong. Check what matters before relying on it.
```

Add each section the first time it has an entry:

- **Decisions**: what was decided, by whom and why, and what would reopen it.
- **Facts and context**: confirmed facts that aren't obvious from the files, constraints, exceptions and how materials relate.
- **Lessons**: mistakes, corrections and failed approaches, with what to do instead and when it applies.

Write each entry as one line that ends with its source and date. The source is `user` for what the user said, or a file or URL. Example entries:

```markdown
## Decisions

- Exclude participants under 18, as the protocol requires ([protocol](Docs/protocol.pdf), section 4.2). [source: user; 2026-11-12]

## Lessons

- Count participants, not rows: the site B export lists some participants twice. Check the unit of observation before computing cohort sizes. [source: Notes/data-validation.md; 2026-11-20]
```

Keep the file under about 200 lines so it stays quick to read. When a topic grows, move its details into a linked note in the relevant folder, such as `Notes/cohort.md`, and keep one line here that points to it.

Before relying on an older entry that matters, check it again. When the evidence changes, correct or replace the entry rather than adding one that contradicts it. Remove a lesson once its cause is gone. When a lesson keeps applying, propose it as a working rule in `AGENTS.md`, and move it there once the user agrees.
