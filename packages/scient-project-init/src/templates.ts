const starters = {
  blank: {
    folders: [],
    guidance: "",
    purpose: "## Purpose\n\n*What do you want to accomplish?*",
    context: "## Context\n\n*Which materials, decisions or constraints matter for this work?*",
  },
  study: {
    folders: ["Courses"],
    guidance: `
- Adapt the workspace as the user's study goals, materials and ways of learning become clear. Suggest ways to organize or use those materials when helpful.
- When adding a course, reuse its existing folder or create one under \`Courses/\` with \`Materials/\` and \`Notes/\`. Create or update \`Course.md\` there and link it from \`PROJECT.md\`.
- Consult \`Course.md\` for course-specific work. Keep guidance for that course there and shared instructions here.`,
    purpose: "## Study goals\n\n*What are you studying, and what do you want to learn?*",
    context: `## Courses

*Which courses are you taking? You can ask your agent to add them here.*

## Shared context

*What applies across your courses?*`,
  },
  research: {
    folders: ["Notes", "Writing"],
    guidance: `
- Adapt the workspace as the research questions, materials and methods become clear. Suggest ways to organize the work so its reasoning and evidence are easy to follow.
- Keep the current questions and decisions in \`PROJECT.md\`. Record lasting instructions for working with the project's sources, data or analyses here as they become clear.`,
    purpose: "## Research question\n\n*What are you trying to understand or establish?*",
    context: `## Context

*Which sources, decisions and assumptions matter for this work?*

Use **Notes** for ideas and **Writing** for drafts. Keep papers you plan to cite in the Library.`,
  },
} as const;

export type StartingPoint = keyof typeof starters;

export function isStartingPoint(value: unknown): value is StartingPoint {
  return typeof value === "string" && Object.hasOwn(starters, value);
}

export function starterFolders(startingPoint: StartingPoint = "blank"): readonly string[] {
  return starters[startingPoint].folders;
}

export function renderProjectTemplate(
  title: string,
  startingPoint: StartingPoint = "blank",
): string {
  const sections = starters[startingPoint];
  return `# ${title}

*Start with what you know. You and your agent can update this overview as the project develops.*

${sections.purpose}

## Current focus

*What matters most right now?*

${sections.context}

## Open questions

*What still needs to be figured out?*

## Next steps

*What would help you pick up where you left off?*
`;
}

export function renderAgentsTemplate(startingPoint: StartingPoint = "blank"): string {
  return `# Agent guidance

These instructions are a starting point. Develop them with the user as the project takes shape. Keep them concise and revise or remove guidance when it no longer fits.

## Working on this project

- Read \`PROJECT.md\` before substantial work to understand the project's context and direction.
- Follow explicit user instructions and established project decisions. When something is unclear, reason from the intended outcome and avoid unsupported assumptions.
- Adapt to the project's goals, terminology, materials and working style. Do not impose a domain, methodology, workflow or output format.${starters[startingPoint].guidance}
- Do not invent facts, sources, results, decisions or requirements. Make consequential assumptions and uncertainty explicit.

## Keeping the project up to date

- Preserve user-authored context and instructions. Only change the structure when it helps the work.
- Actively develop \`PROJECT.md\` and this file from conversations and project materials. Record confirmed context and clear ongoing guidance without waiting for a separate request. Replace prompts as real information becomes available.
- Ask focused questions as useful background or guidance becomes relevant. Gather it gradually, even when the immediate task can proceed.
- Keep both files concise. Update them when something will matter for future work. Leave out activity logs and one-time requests. Clarify ambiguous preferences before treating them as lasting guidance.
`;
}
