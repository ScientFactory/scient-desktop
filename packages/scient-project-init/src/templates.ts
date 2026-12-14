export function renderProjectTemplate(
  title: string,
  startingPoint?: "blank" | "study" | "research",
): string {
  const purpose =
    startingPoint === "study" ? "Study" : startingPoint === "research" ? "Research" : "";
  return `# ${title}

*Start with what you know. You and your agent can update this overview as the project develops.*

## Purpose

${purpose ? purpose + "\n\n" : ""}*What do you want to accomplish?*

## Current focus

*What matters most right now?*

## Context

*Which materials, decisions or constraints matter for this work?*

## Open questions

*What still needs to be figured out?*

## Continuation notes

*What would help you pick up where you left off?*
`;
}

export function renderAgentsTemplate(): string {
  return `# Agent guidance

These instructions are a starting point. Develop them with the user as the project takes shape. Keep them concise and revise or remove guidance when it no longer fits.

## Working on this project

- Read \`PROJECT.md\` before substantial work to understand the project's context and direction.
- Follow explicit user instructions and established project decisions. When something is unclear, reason from the intended outcome and avoid unsupported assumptions.
- Adapt to the project's goals, terminology, materials and working style. Do not impose a domain, methodology, workflow or output format.
- Do not invent facts, sources, results, decisions or requirements. Make consequential assumptions and uncertainty explicit.

## Keeping the project up to date

- Preserve user-authored context and instructions. Only change the structure when it helps the work.
- Actively develop \`PROJECT.md\` and this file from conversations and project materials. Record confirmed context and clear ongoing guidance without waiting for a separate request. Replace prompts as real information becomes available.
- Ask focused questions as useful background or guidance becomes relevant. Gather it gradually, even when the immediate task can proceed.
- Keep both files concise. Update them when something will matter for future work. Leave out activity logs and one-time requests. Clarify ambiguous preferences before treating them as lasting guidance.
`;
}
