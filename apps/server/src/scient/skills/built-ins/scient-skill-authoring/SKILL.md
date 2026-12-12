---
name: scient-skill-authoring
description: Make, review, improve, simplify or test a Scient skill or SKILL.md. Turn a recurring workflow into guidance agents can reuse. Use connector-authoring when the work needs a new tool or service connection.
---

# Scient skill authoring

Start with a real request and what a good result looks like. What would a capable agent miss without this skill? That is the guidance worth keeping. A review ends with findings. A draft stays a draft until the user asks to save or install it.

## Write or revise

Read [Writing for agents](references/writing-for-agents.md) when drafting or reviewing. For an existing skill, check the examples, tests or history behind surprising rules before cutting them. Preserve the behavior they protect. If the evidence supports the current wording, say so and leave it alone.

The description helps an agent choose. Use language the user would use and distinguish the closest competing task. For a mode the user should choose deliberately, recommend explicit invocation in Settings.

The instructions should give the agent a goal, the facts and constraints it needs, and a way to recognize success. Give concrete actions where agents tend to stall or make mistakes. Leave other choices to their judgment. Move occasional detail into linked resources and say when it matters. Link restricted checklists instead of copying them.

## Save where requested

For a project skill, use `.scient/skills/<name>/SKILL.md` in the requested project. Check that Scient has initialized it. Without a valid `.scient/project.json`, the file can exist and still be invisible. Leave identity creation to Scient. Match the frontmatter `name` to the folder. Keep resources there and omit `scient.skill.json`. Leave unrelated files alone.

For a personal skill, use `scient_skill_read` before updating it. `scient_skill_save` replaces the whole folder, so include unchanged resources too. Check `status`, `active` and `message`. A name collision can leave a saved skill inactive.

For both kinds, activation and invocation are Settings choices. Verify availability in a fresh turn in the intended project. Seeing the file on disk proves only that it was written.

## Verify the result

Try the user's example and a nearby request that should skip the skill. Use disposable inputs for changes. Check the actual result, including what should stay untouched. When revising a rule, test the failure it was meant to prevent.

For a controlled comparison, give fresh sessions the same task with the old skill, the candidate and no skill. Keep expected answers outside the sessions. Record discovery separately from quality. If a version was skipped, try loading it explicitly to judge its instructions.

Report where the work lives, what changed and why, what you tested and what remains uncertain. Distinguish drafted, saved, active and observed in use. Only an unprompted load demonstrates automatic discovery.
