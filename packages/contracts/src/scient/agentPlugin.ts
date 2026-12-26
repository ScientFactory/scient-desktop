import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/** What an Agent Plugins (agent-plugins.org) package's `plugin.json` says it is. */
export const AgentPluginIdentity = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The Agent Plugins version the package targets. */
  specVersion: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  author: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  repository: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(2000))),
});
export type AgentPluginIdentity = typeof AgentPluginIdentity.Type;

const comparable = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "");

/** One repository, however it is written: `git+https://…/x.git`, `http://…/x/`, `git@host:o/x`. */
const comparableRepository = (text: string) =>
  comparable(text)
    .replace(/^git\+/u, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/^[^/@]+@/u, "")
    .replace(/^([^/:]+):(?!\d+(?:\/|$))/u, "$1/");

/**
 * Whether two packages are the same plugin, in any version. Names are not globally unique, so a
 * different repository, or a different author when a repository is missing, means another plugin.
 */
export const isSameAgentPlugin = (
  left: AgentPluginIdentity | undefined,
  right: AgentPluginIdentity | undefined,
): boolean => {
  if (left === undefined || right === undefined || left.name !== right.name) return false;
  if (left.repository !== undefined && right.repository !== undefined)
    return comparableRepository(left.repository) === comparableRepository(right.repository);
  return (
    left.author === undefined ||
    right.author === undefined ||
    comparable(left.author) === comparable(right.author)
  );
};

/** A name from a package file (field, server, hook event or skill), shown as written. */
const NoteSubject = Schema.String.check(Schema.isMaxLength(200));

/** Links in a package's folder that its copy leaves out, for one reason. */
export const AgentPluginLinkNote = Schema.Struct({
  kind: Schema.Literal("link-left-out"),
  reason: Schema.Literals(["outside", "broken", "loop"]),
  path: NoteSubject,
  /** How many more links were left out for this reason. */
  more: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type AgentPluginLinkNote = typeof AgentPluginLinkNote.Type;

/** Something in a package that Scient leaves out, and why. Clients write the sentence. */
export const AgentPluginNote = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("field-ignored"), field: NoteSubject }),
  Schema.Struct({
    kind: Schema.Literal("component-off"),
    component: Schema.Literals(["mcp", "hooks", "skills"]),
    reason: Schema.Literals(["wrong-kind", "not-json", "no-schema", "other-version", "bad-shape"]),
    /** For `other-version`: the Agent Plugins version the file targets. */
    version: Schema.optional(NoteSubject),
  }),
  Schema.Struct({
    kind: Schema.Literal("server-skipped"),
    server: NoteSubject,
    reason: Schema.Literals([
      "name",
      "not-an-object",
      "extensions",
      "fields",
      "command",
      "args",
      "env",
      "reserved-env",
      "cwd",
      "url",
      "headers",
      "type",
    ]),
  }),
  Schema.Struct({
    kind: Schema.Literal("hook-skipped"),
    event: NoteSubject,
    reason: Schema.Literals(["unknown-event", "no-handlers", "invalid-handler"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("skill-left-out"),
    skill: NoteSubject,
    reason: Schema.Literals(["duplicate", "invalid"]),
  }),
  /** Another skill has its name. It is used as soon as that one is gone. */
  Schema.Struct({
    kind: Schema.Literal("skill-name-taken"),
    skill: NoteSubject,
    /** Whose skill has the name: Scient's, one the person added, or another plugin's. */
    holder: Schema.Literals(["scient", "personal", "plugin"]),
    /** For `plugin`: that plugin's name. */
    plugin: Schema.optional(NoteSubject),
  }),
  AgentPluginLinkNote,
  /** Valid in the package, but Scient's connectors do not carry it. */
  Schema.Struct({
    kind: Schema.Literal("server-not-carried"),
    server: NoteSubject,
    reason: Schema.Literals(["sse", "same-address"]),
  }),
  /**
   * The page's servers and the connectors disagree: the installed `mcp.json` was edited, a
   * connector was removed, one the person added has the same address, or an update moved the
   * server and its new connector is still off.
   */
  Schema.Struct({
    kind: Schema.Literal("server-not-connected"),
    server: NoteSubject,
    reason: Schema.Literals(["not-in-file", "no-connector", "already-connected", "moved"]),
    /** For `already-connected`: that connector's name. */
    connector: Schema.optional(NoteSubject),
  }),
]);
export type AgentPluginNote = typeof AgentPluginNote.Type;
