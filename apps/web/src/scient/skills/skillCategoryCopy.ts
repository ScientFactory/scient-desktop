import { msg, plural, part, type Msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/**
 * The categories of Scient's built-in skills in the app's language. Each skill's metadata names
 * its category in English, which agents also read; a category this table does not know keeps
 * the metadata's words. The skills' own descriptions stay English.
 */
const CATEGORY_COPY: Readonly<
  Record<string, { readonly title: string | Msg; readonly description: string | Msg }>
> = {
  "Workspace readiness": {
    title: msg({ context: "category of skills" })`Workspace readiness`,
    description: msg(
      "Review and improve a workspace so people and agents can understand it and work safely.",
    ),
  },
  "Skill creation": {
    title: msg({ context: "category of skills" })`Skill creation`,
    description: msg("Create and improve reusable guidance for Scient agents."),
  },
  "Connector creation": {
    title: msg({ context: "category of skills" })`Connector creation`,
    description: msg("Make and fix connectors that give agents tools for a service."),
  },
  "Document creation": {
    title: msg({ context: "category of skills" })`Document creation`,
    description: msg("Create polished documents and reliable final outputs."),
  },
  Research: {
    title: msg({ context: "category of skills" })`Research`,
    description: msg("Check, find and cite the literature."),
  },
  Analysis: {
    title: msg({ context: "category of skills" })`Analysis`,
    description: msg("Check research methods, results and manuscript reporting."),
  },
  "Planning and learning": {
    title: msg({ context: "category of skills" })`Planning and learning`,
    description: msg("Think a plan through, get expert input and learn new methods."),
  },
};

/** A skill category's name and description in the app's language. */
export function skillCategoryCopy(
  category: string,
  description: string,
  resolve: MessageResolver = m,
): { readonly title: string; readonly description: string } {
  const copy = Object.hasOwn(CATEGORY_COPY, category) ? CATEGORY_COPY[category] : undefined;
  return copy === undefined
    ? { title: category, description }
    : { title: resolve(copy.title), description: resolve(copy.description) };
}

/** "3 skills". */
export function skillCountLabel(count: number, resolve: MessageResolver = m): string {
  return resolve(
    msg`${plural({ count }, { one: part`${{ count }} skill`, other: part`${{ count }} skills` })}`,
  );
}
