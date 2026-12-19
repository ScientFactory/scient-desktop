# Memory

`MEMORY.md` keeps what a later conversation should know and would otherwise rediscover or get wrong: decisions and their reasons, confirmed facts that aren't obvious from the files, constraints, exceptions and how materials relate.

Start a new file with this note so every reader weighs it correctly:

```markdown
# Memory

> Working knowledge from earlier conversations. It can be incomplete, outdated
> or wrong. Check it against the current situation and reason from first
> principles before relying on it.
```

Group entries by topic. Make the status of each one clear:

- **Decision**: who decided, why, and what would reopen it.
- **Fact**: the source, so it can be checked when it matters.
- **Observation** or **hypothesis**: what it rests on and how to confirm it.

Example entry:

```markdown
## Cohort

- Decision (user, 2026-11-12): exclude participants under 18, as the study
  protocol requires ([protocol](Docs/protocol.pdf), section 4.2).
- Observation: the site B export lists some participants twice. Checked for
  the 2026-11 export only.
```

Correct or remove an entry when the evidence changes rather than adding a contradicting one. Keep project-defining context in `PROJECT.md` and working rules in `AGENTS.md`.
