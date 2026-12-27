import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "../baseSchemas.ts";

/** The most of an author or repository that is recorded as text. */
export const AGENT_PLUGIN_AUTHOR_LENGTH = 500;
export const AGENT_PLUGIN_REPOSITORY_LENGTH = 2000;

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

/** What an Agent Plugins (agent-plugins.org) package's `plugin.json` says it is. */
export const AgentPluginIdentity = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The Agent Plugins version the package targets. */
  specVersion: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  author: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_PLUGIN_AUTHOR_LENGTH)),
  ),
  /**
   * Set when `author` is only the beginning of a long one: SHA-256 of all of it, in the form it is
   * compared in. A field of its own, so no author can be written to look like it.
   */
  authorSha256: Schema.optional(Sha256Hex),
  repository: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_PLUGIN_REPOSITORY_LENGTH)),
  ),
  /** The same for `repository`. */
  repositorySha256: Schema.optional(Sha256Hex),
});
export type AgentPluginIdentity = typeof AgentPluginIdentity.Type;

export const comparableAgentPluginAuthor = (text: string) => text.trim().toLowerCase();

/** One repository, however it is written: `git+https://…/x.git`, `http://…/x/`, `git@host:o/x`. */
export const comparableAgentPluginRepository = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "")
    .replace(/^git\+/u, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\//u, "")
    .replace(/^[^/@]+@/u, "")
    .replace(/^([^/:]+):(?!\d+(?:\/|$))/u, "$1/");

/** A stated author or repository as it compares. Only two of one kind can be equal. */
const AgentPluginMakerValue = Schema.Union([
  Schema.Struct({ text: Schema.String }),
  Schema.Struct({ sha256: Sha256Hex }),
  /** Stated, but an earlier version kept only its beginning: it equals nothing. */
  Schema.Struct({ cut: Schema.Literal(true) }),
]);
type AgentPluginMakerValue = typeof AgentPluginMakerValue.Type;

/** Who a package says made it. Empty for one that names no maker. */
export const AgentPluginMaker = Schema.Struct({
  author: Schema.optional(AgentPluginMakerValue),
  repository: Schema.optional(AgentPluginMakerValue),
});
export type AgentPluginMaker = typeof AgentPluginMaker.Type;

const makerValue = (
  text: string | undefined,
  sha256: string | undefined,
  limit: number,
  comparable: (text: string) => string,
): AgentPluginMakerValue | undefined => {
  if (sha256 !== undefined) return { sha256 };
  if (text === undefined) return undefined;
  return text.length >= limit ? { cut: true } : { text: comparable(text) };
};

export const agentPluginMakerOf = (
  identity: Omit<AgentPluginIdentity, "name" | "specVersion">,
): AgentPluginMaker => {
  const author = makerValue(
    identity.author,
    identity.authorSha256,
    AGENT_PLUGIN_AUTHOR_LENGTH,
    comparableAgentPluginAuthor,
  );
  const repository = makerValue(
    identity.repository,
    identity.repositorySha256,
    AGENT_PLUGIN_REPOSITORY_LENGTH,
    comparableAgentPluginRepository,
  );
  return {
    ...(author === undefined ? {} : { author }),
    ...(repository === undefined ? {} : { repository }),
  };
};

export const statesNoAgentPluginMaker = (maker: AgentPluginMaker) =>
  maker.author === undefined && maker.repository === undefined;

const compareMakerValues = (left: AgentPluginMakerValue, right: AgentPluginMakerValue) => {
  if ("cut" in left || "cut" in right) return "unknown";
  const same =
    "text" in left
      ? "text" in right && left.text === right.text
      : "sha256" in right && left.sha256 === right.sha256;
  return same ? "same" : "different";
};

/**
 * Whether two makers are one: they share a repository, or an author when a repository is missing.
 * `unknown` when nothing both state can be compared, as an author with a repository.
 */
export const compareAgentPluginMakers = (
  left: AgentPluginMaker,
  right: AgentPluginMaker,
): "same" | "different" | "unknown" => {
  if (left.repository !== undefined && right.repository !== undefined)
    return compareMakerValues(left.repository, right.repository);
  if (left.author === undefined || right.author === undefined) return "unknown";
  return compareMakerValues(left.author, right.author);
};

/** What two packages say of being the same plugin, in any version. Names are not globally unique. */
const compareAgentPlugins = (
  left: AgentPluginIdentity | undefined,
  right: AgentPluginIdentity | undefined,
) =>
  left === undefined || right === undefined || left.name !== right.name
    ? "different"
    : compareAgentPluginMakers(agentPluginMakerOf(left), agentPluginMakerOf(right));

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
