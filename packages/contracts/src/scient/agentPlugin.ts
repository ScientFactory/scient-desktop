import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/** A longer author or repository is recorded shortened, with a hash of all of it. */
export const AGENT_PLUGIN_AUTHOR_LENGTH = 500;
export const AGENT_PLUGIN_REPOSITORY_LENGTH = 2000;

/** What an Agent Plugins (agent-plugins.org) package's `plugin.json` says it is. */
export const AgentPluginIdentity = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The Agent Plugins version the package targets. */
  specVersion: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  author: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_PLUGIN_AUTHOR_LENGTH)),
  ),
  repository: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_PLUGIN_REPOSITORY_LENGTH)),
  ),
});
export type AgentPluginIdentity = typeof AgentPluginIdentity.Type;

const WHOLE_VALUE_HASH = / sha256:[0-9a-f]{64}$/u;
/** The shortened text of a value too long to record, told apart by the hash of all of it. */
export const shortenedAgentPluginValue = (whole: string, limit: number, sha256: string) =>
  `${whole.slice(0, limit - ` sha256:${sha256}`.length).trimEnd()} sha256:${sha256}`;

const folded = (text: string) => WHOLE_VALUE_HASH.exec(text)?.[0] ?? text.trim().toLowerCase();

/** One repository, however it is written: `git+https://…/x.git`, `http://…/x/`, `git@host:o/x`. */
export const comparableAgentPluginRepository = (text: string) =>
  folded(text)
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "")
    .replace(/^git\+/u, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/^[^/@]+@/u, "")
    .replace(/^([^/:]+):(?!\d+(?:\/|$))/u, "$1/");

/**
 * What two packages say of being the same plugin, in any version. Names are not globally unique:
 * only a shared repository, or a shared author when a repository is missing, shows `same`, and a
 * different one shows `different`. A package that names no maker leaves it `unknown`.
 */
export const compareAgentPlugins = (
  left: AgentPluginIdentity | undefined,
  right: AgentPluginIdentity | undefined,
): "same" | "different" | "unknown" => {
  if (left === undefined || right === undefined || left.name !== right.name) return "different";
  if (left.repository !== undefined && right.repository !== undefined)
    return comparableAgentPluginRepository(left.repository) ===
      comparableAgentPluginRepository(right.repository)
      ? "same"
      : "different";
  if (left.author === undefined || right.author === undefined) return "unknown";
  return folded(left.author) === folded(right.author) ? "same" : "different";
};

/**
 * Whether an agent's own copy of a package counts as Scient's. Nothing is replaced on this answer,
 * so packages of one name that name no maker count as one, and a server or hook is not run twice.
 */
export const isSameAgentPlugin = (
  left: AgentPluginIdentity | undefined,
  right: AgentPluginIdentity | undefined,
): boolean => compareAgentPlugins(left, right) !== "different";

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
   * connector was removed, or one the person added has the same address.
   */
  Schema.Struct({
    kind: Schema.Literal("server-not-connected"),
    server: NoteSubject,
    reason: Schema.Literals(["not-in-file", "no-connector", "already-connected"]),
    /** For `already-connected`: that connector's name. */
    connector: Schema.optional(NoteSubject),
  }),
]);
export type AgentPluginNote = typeof AgentPluginNote.Type;
