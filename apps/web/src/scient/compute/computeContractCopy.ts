import { msg, type Msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/**
 * Contracts and the server describe languages and runtimes in English, because agents read the
 * same words. These tables put them in the app's language where the settings show them, keyed by
 * the contract's own text; anything else (a server failure, an origin a scan named) stays as sent.
 */
const LANGUAGE_GROUP_TITLES: Readonly<Record<string, string | Msg>> = {
  "Most used": msg({ context: "group of programming languages" })`Most used`,
  "Statistics and social science": msg({
    context: "group of programming languages",
  })`Statistics and social science`,
  "Life sciences and medicine": msg({
    context: "group of programming languages",
  })`Life sciences and medicine`,
  Mathematics: msg({ context: "group of programming languages" })`Mathematics`,
  "Physics and astronomy": msg({
    context: "group of programming languages",
  })`Physics and astronomy`,
  "Engineering and optimization": msg({
    context: "group of programming languages",
  })`Engineering and optimization`,
  "Computer science": msg({ context: "group of programming languages" })`Computer science`,
};

/** Whole status lines and the words a runtime line is built from. */
const RUNTIME_WORDS: Readonly<Record<string, string | Msg>> = {
  Ready: msg({ context: "a programming language's runtime status" })`Ready`,
  Found: msg({ context: "a programming language's runtime status" })`Found`,
  "Kernel found": msg("Kernel found"),
  "Needs setup": msg("Needs setup"),
  "Not found": msg({ context: "a programming language's runtime status" })`Not found`,
  "Couldn't check": msg("Couldn't check"),
  "Not set up": msg("Not set up"),
  "Set up Scientific Python or choose an existing runtime.": msg(
    "Set up Scientific Python or choose an existing runtime.",
  ),
  "Requires a licensed MATLAB installation on this server.": msg(
    "Requires a licensed MATLAB installation on this server.",
  ),
  "MATLAB connection failed": msg("MATLAB connection failed"),
  "Repair the connection helper.": msg("Repair the connection helper."),
  "Scient-managed runtime needs repair": msg("Scient-managed runtime needs repair"),
  "Scient adds its kernel the first time you run": msg(
    "Scient adds its kernel the first time you run",
  ),
  Automatic: msg({ context: "runtime choice, Scient picks one" })`Automatic`,
  "Scient-managed": msg({ context: "where a runtime comes from" })`Scient-managed`,
  "Custom path": msg({ context: "where a runtime comes from" })`Custom path`,
  "Project environment": msg({ context: "where a runtime comes from" })`Project environment`,
  System: msg({ context: "where a runtime comes from" })`System`,
  "Xcode tools": msg({ context: "where a runtime comes from" })`Xcode tools`,
  "Added location": msg({ context: "where a runtime comes from" })`Added location`,
};

function known(
  table: Readonly<Record<string, string | Msg>>,
  text: string,
): string | Msg | undefined {
  return Object.hasOwn(table, text) ? table[text] : undefined;
}

/** A language group's title in the app's language. */
export function computeLanguageGroupTitle(title: string, resolve: MessageResolver = m): string {
  const message = known(LANGUAGE_GROUP_TITLES, title);
  return message === undefined ? title : resolve(message);
}

/**
 * A runtime line from the contracts, such as "Not found" or "3.14.6 · System", in the app's
 * language. Versions, paths and origin names it does not know stay as they are.
 */
export function computeRuntimeText(text: string, resolve: MessageResolver = m): string {
  const whole = known(RUNTIME_WORDS, text);
  if (whole !== undefined) return resolve(whole);
  if (!text.includes(" · ")) return text;
  return text
    .split(" · ")
    .map((part) => {
      const message = known(RUNTIME_WORDS, part);
      return message === undefined ? part : resolve(message);
    })
    .join(" · ");
}
