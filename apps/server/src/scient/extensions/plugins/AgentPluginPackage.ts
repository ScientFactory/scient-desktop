// oxlint-disable effecttsgo/node-builtin-import -- Hashes manifest values, as the bundle snapshot does its files.
/**
 * Agent Plugins (agent-plugins.org) packages, read from a bundle snapshot with the spec's failure
 * boundaries: a bad `plugin.json` rejects the plugin; a bad `mcp.json` or `hooks.json` (or a
 * mismatched `$schema` version) disables that component; a bad entry is skipped. Each non-fatal
 * problem is reported.
 */
import * as NodeCrypto from "node:crypto";

import {
  AGENT_PLUGIN_AUTHOR_LENGTH,
  AGENT_PLUGIN_REPOSITORY_LENGTH,
  comparableAgentPluginAuthor,
  comparableAgentPluginRepository,
  ExtensionsError,
  type AgentPluginIdentity,
  type AgentPluginNote,
} from "@t3tools/contracts/scient/extensions";

import type { BundleFile } from "./BundleSnapshot.ts";

export const AGENT_PLUGIN_MANIFEST_FILE = "plugin.json";
const AGENT_PLUGINS_SCHEMA_ORIGIN = "https://agent-plugins.org/schemas/";
/** The Agent Plugins versions Scient reads. 1.0.0 has no hooks component. */
const AGENT_PLUGIN_SPEC_VERSIONS = ["1.0.0", "1.1.0"] as const;
type AgentPluginSpecVersion = (typeof AGENT_PLUGIN_SPEC_VERSIONS)[number];
const AGENT_PLUGIN_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;

const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;

/** The spec's plugin name rule (§5.5), exactly. */
export const isAgentPluginName = (name: string): boolean =>
  name.length >= 1 &&
  name.length <= 64 &&
  /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(name) &&
  !name.includes("--") &&
  !name.includes("..");

const MANIFEST_FIELDS: Readonly<Record<AgentPluginSpecVersion, ReadonlyArray<string>>> = {
  "1.0.0": [
    "$schema",
    "name",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "extensions",
  ],
  "1.1.0": [
    "$schema",
    "name",
    "displayName",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "privacyPolicyUrl",
    "termsOfServiceUrl",
    "keywords",
    "extensions",
  ],
};
const STRING_FIELDS = [
  "displayName",
  "version",
  "description",
  "homepage",
  "repository",
  "license",
  "privacyPolicyUrl",
  "termsOfServiceUrl",
] as const;

export interface AgentPluginManifest {
  readonly specVersion: AgentPluginSpecVersion;
  readonly name: string;
  readonly displayName?: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: { readonly name?: string; readonly email?: string; readonly url?: string };
  readonly homepage?: string;
  readonly repository?: string;
  readonly license?: string;
}

export type AgentPluginServer =
  | {
      readonly type: "stdio";
      readonly name: string;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
      readonly cwd?: string;
    }
  | {
      readonly type: "streamable-http" | "sse";
      readonly name: string;
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

export interface AgentPluginPackage {
  readonly manifest: AgentPluginManifest;
  /** Immediate children of `skills/` that hold a `SKILL.md`, as bundle-relative directories. */
  readonly skillDirectories: ReadonlyArray<string>;
  readonly servers: ReadonlyArray<AgentPluginServer>;
  /** Portable hook events with at least one valid handler (1.1.0 and later). */
  readonly hookEvents: ReadonlyArray<string>;
  /** Non-fatal problems: unknown fields, invalid components or entries. */
  readonly problems: ReadonlyArray<AgentPluginNote>;
}

const invalid = (message: string) => new ExtensionsError({ reason: "invalid-input", message });

type JsonRecord = Readonly<Record<string, unknown>>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJson = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
};

const schemaUrl = (version: string, component: "plugin" | "mcp" | "hooks") =>
  `${AGENT_PLUGINS_SCHEMA_ORIGIN}${version}/${component}.schema.json`;

/** The Agent Plugins version a `$schema` names, if it is one of the canonical identifiers. */
const schemaVersion = (
  value: unknown,
  component: "plugin" | "mcp" | "hooks",
): string | undefined => {
  if (typeof value !== "string" || !value.startsWith(AGENT_PLUGINS_SCHEMA_ORIGIN)) return undefined;
  const match = /^([^/]+)\/([a-z]+)\.schema\.json$/u.exec(
    value.slice(AGENT_PLUGINS_SCHEMA_ORIGIN.length),
  );
  return match?.[2] === component ? match[1] : undefined;
};

const isSupported = (version: string | undefined): version is AgentPluginSpecVersion =>
  (AGENT_PLUGIN_SPEC_VERSIONS as ReadonlyArray<string>).includes(version ?? "");

const unsupportedVersion = (declared: string) =>
  `This plugin targets Agent Plugins ${declared}; Scient reads ${AGENT_PLUGIN_SPEC_VERSIONS.join(" and ")}.`;

/**
 * Whether these `plugin.json` bytes declare an Agent Plugins `$schema` at all, supported or not.
 * Lets callers tell an Agent Plugins package from another app's `plugin.json`.
 */
export const agentPluginSchemaVersion = (bytes: Uint8Array): string | undefined => {
  const value = parseJson(bytes);
  return isRecord(value) ? schemaVersion(value.$schema, "plugin") : undefined;
};

/**
 * What a `plugin.json` says about itself before full validation: its Agent Plugins version and its
 * names, for offering it. `undefined` when it names no Agent Plugins `$schema`.
 */
export const agentPluginIdentity = (
  bytes: Uint8Array,
):
  | {
      readonly specVersion: string;
      /** Set when Scient does not read that version. */
      readonly unsupported?: string;
      readonly name?: string;
      readonly displayName?: string;
    }
  | undefined => {
  const value = parseJson(bytes);
  if (!isRecord(value)) return undefined;
  const specVersion = schemaVersion(value.$schema, "plugin");
  if (specVersion === undefined) return undefined;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const displayName = typeof value.displayName === "string" ? value.displayName.trim() : "";
  return {
    specVersion,
    ...(isSupported(specVersion) ? {} : { unsupported: unsupportedVersion(specVersion) }),
    ...(name ? { name } : {}),
    ...(displayName ? { displayName } : {}),
  };
};

const isStringArray = (value: unknown): value is ReadonlyArray<string> =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const isStringRecord = (value: unknown): value is Readonly<Record<string, string>> =>
  isRecord(value) && Object.values(value).every((item) => typeof item === "string");
/** `extensions`: namespaces mapped to objects. Unimplemented namespaces are never inspected. */
const isExtensions = (value: unknown) => isRecord(value) && Object.values(value).every(isRecord);

/** `relative` with its `.` and `..` resolved, or `undefined` when it leaves its root (§4.1). */
const containedPath = (relative: string): string | undefined => {
  if (relative.includes("\\")) return undefined;
  const resolved: string[] = [];
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") resolved.push(segment);
    else if (resolved.pop() === undefined) return undefined;
  }
  return resolved.join("/");
};

/** A plugin-relative path (`./…`) resolved inside the package; `undefined` when it escapes. */
export const pluginRelativePath = (value: string): string | undefined =>
  value.startsWith("./") ? containedPath(value.slice(2)) : undefined;

/** A single executable token: a bare name, or a contained plugin-relative path. */
const isCommandToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim() !== "" &&
  (value.startsWith("./")
    ? Boolean(pluginRelativePath(value))
    : !value.includes("/") && !value.includes("\\") && !/\s/u.test(value));

const PLACEHOLDER_ROOTS = ["${PLUGIN_ROOT}", "${PLUGIN_DATA}"] as const;
const isValidCwd = (value: string): boolean => {
  if (value.startsWith("./")) return pluginRelativePath(value) !== undefined;
  const root = PLACEHOLDER_ROOTS.find(
    (placeholder) => value === placeholder || value.startsWith(`${placeholder}/`),
  );
  return root !== undefined && containedPath(value.slice(root.length + 1)) !== undefined;
};

const isLoopbackHost = (hostname: string): boolean =>
  hostname === "localhost" ||
  /^127(?:\.\d{1,3}){3}$/u.test(hostname) ||
  hostname === "[::1]" ||
  hostname === "::1";

const validRemoteUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.username !== "" || url.password !== "" || value.includes("#")) return undefined;
  if (url.protocol === "https:") return value;
  return url.protocol === "http:" && isLoopbackHost(url.hostname) ? value : undefined;
};

const validHeaders = (value: unknown): value is Readonly<Record<string, string>> => {
  if (!isStringRecord(value)) return false;
  const seen = new Set<string>();
  for (const [name, headerValue] of Object.entries(value)) {
    const folded = name.toLowerCase();
    if (!HEADER_NAME_PATTERN.test(name) || seen.has(folded)) return false;
    // Field values: visible ASCII, spaces and tabs, without surrounding whitespace.
    if (!/^[\t\x20-\x7e\x80-\xff]*$/u.test(headerValue) || headerValue !== headerValue.trim())
      return false;
    seen.add(folded);
  }
  return true;
};

const allowedKeys = (record: JsonRecord, keys: ReadonlyArray<string>) =>
  Object.keys(record).every((key) => keys.includes(key));

type ServerProblem = Extract<AgentPluginNote, { kind: "server-skipped" }>["reason"];
type ComponentProblem = Extract<AgentPluginNote, { kind: "component-off" }>;

/** §9.2: a server that sets either of these exact names is invalid. */
const RESERVED_ENV = ["PLUGIN_ROOT", "PLUGIN_DATA"];

const readServer = (
  name: string,
  value: unknown,
  version: AgentPluginSpecVersion,
): AgentPluginServer | ServerProblem => {
  if (!isRecord(value)) return "not-an-object";
  const extensionKeys = version === "1.0.0" ? [] : ["extensions"];
  if (value.extensions !== undefined && (version === "1.0.0" || !isExtensions(value.extensions)))
    return "extensions";
  if (value.type === "stdio") {
    if (!allowedKeys(value, ["type", "command", "args", "env", "cwd", ...extensionKeys]))
      return "fields";
    if (!isCommandToken(value.command)) return "command";
    if (value.args !== undefined && !isStringArray(value.args)) return "args";
    if (value.env !== undefined && !isStringRecord(value.env)) return "env";
    const env = value.env ?? {};
    if (Object.keys(env).some((key) => RESERVED_ENV.includes(key))) return "reserved-env";
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || !isValidCwd(value.cwd)))
      return "cwd";
    return {
      type: "stdio",
      name,
      command: value.command,
      args: value.args ?? [],
      env,
      ...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
    };
  }
  if (value.type === "streamable-http" || value.type === "sse") {
    if (!allowedKeys(value, ["type", "url", "headers", ...extensionKeys])) return "fields";
    const url = validRemoteUrl(value.url);
    if (url === undefined) return "url";
    if (value.headers !== undefined && !validHeaders(value.headers)) return "headers";
    return { type: value.type, name, url, headers: value.headers ?? {} };
  }
  return "type";
};

const fileAt = (files: ReadonlyArray<BundleFile>, path: string) =>
  files.find((file) => file.relativePath === path);
const isDirectory = (files: ReadonlyArray<BundleFile>, path: string) =>
  files.some((file) => file.relativePath.startsWith(`${path}/`));

/**
 * A component document (`mcp.json`, `hooks.json`): present, JSON, and targeting the same
 * version as `plugin.json`. Any problem turns the whole component off.
 */
const readComponent = (
  files: ReadonlyArray<BundleFile>,
  component: "mcp" | "hooks",
  version: AgentPluginSpecVersion,
  problems: AgentPluginNote[],
): JsonRecord | undefined => {
  const off = (reason: ComponentProblem["reason"], declared?: string) => {
    problems.push({
      kind: "component-off",
      component,
      reason,
      ...(declared === undefined ? {} : { version: declared.slice(0, 200) }),
    });
    return undefined;
  };
  const file = fileAt(files, `${component}.json`);
  if (file === undefined)
    return isDirectory(files, `${component}.json`) ? off("wrong-kind") : undefined;
  const value = parseJson(file.bytes);
  if (!isRecord(value)) return off("not-json");
  const declared = schemaVersion(value.$schema, component);
  if (declared === undefined) return off("no-schema");
  if (declared !== version) return off("other-version", declared);
  return value;
};

/** Reads `mcp.json`; a problem with the whole file disables MCP for the plugin. */
const readServers = (
  files: ReadonlyArray<BundleFile>,
  version: AgentPluginSpecVersion,
  problems: AgentPluginNote[],
): ReadonlyArray<AgentPluginServer> => {
  const value = readComponent(files, "mcp", version, problems);
  if (value === undefined) return [];
  if (!allowedKeys(value, ["$schema", "mcpServers"]) || !isRecord(value.mcpServers)) {
    problems.push({ kind: "component-off", component: "mcp", reason: "bad-shape" });
    return [];
  }
  const servers: AgentPluginServer[] = [];
  for (const [name, definition] of Object.entries(value.mcpServers)) {
    // A connector, and what agents call it, needs a name.
    const server = name.trim() === "" ? "name" : readServer(name, definition, version);
    if (typeof server === "string")
      problems.push({ kind: "server-skipped", server: name.slice(0, 200), reason: server });
    else servers.push(server);
  }
  return servers;
};

/** Reads `hooks.json` (1.1.0 and later); a problem with the whole file disables hooks. */
const readHookEvents = (
  files: ReadonlyArray<BundleFile>,
  version: AgentPluginSpecVersion,
  problems: AgentPluginNote[],
): ReadonlyArray<string> => {
  // Agent Plugins 1.0.0 defines no hooks component, so its packages' hooks.json is not one.
  if (version === "1.0.0") return [];
  const value = readComponent(files, "hooks", version, problems);
  if (value === undefined) return [];
  if (!allowedKeys(value, ["$schema", "hooks"]) || !isRecord(value.hooks)) {
    problems.push({ kind: "component-off", component: "hooks", reason: "bad-shape" });
    return [];
  }
  const events: string[] = [];
  for (const [event, handlers] of Object.entries(value.hooks)) {
    const skipped = (reason: Extract<AgentPluginNote, { kind: "hook-skipped" }>["reason"]) =>
      problems.push({ kind: "hook-skipped", event: event.slice(0, 200), reason });
    if (!(AGENT_PLUGIN_HOOK_EVENTS as ReadonlyArray<string>).includes(event)) {
      skipped("unknown-event");
      continue;
    }
    if (!Array.isArray(handlers) || handlers.length === 0) {
      skipped("no-handlers");
      continue;
    }
    let valid = 0;
    for (const handler of handlers) {
      if (
        isRecord(handler) &&
        allowedKeys(handler, ["command", "args", "extensions"]) &&
        isCommandToken(handler.command) &&
        (handler.args === undefined || isStringArray(handler.args)) &&
        (handler.extensions === undefined || isExtensions(handler.extensions))
      ) {
        valid += 1;
      } else {
        skipped("invalid-handler");
      }
    }
    if (valid > 0) events.push(event);
  }
  return events;
};

/** The events a `hooks.json` or Claude Code's `hooks/hooks.json` lists, without validating it. */
export const declaredHookEvents = (value: unknown): ReadonlyArray<string> =>
  isRecord(value) && isRecord(value.hooks)
    ? Object.keys(value.hooks).flatMap((event) => event.trim() || [])
    : [];

const readSkillDirectories = (files: ReadonlyArray<BundleFile>, problems: AgentPluginNote[]) => {
  if (fileAt(files, "skills") !== undefined) {
    problems.push({ kind: "component-off", component: "skills", reason: "wrong-kind" });
    return [];
  }
  const directories = new Set<string>();
  for (const file of files) {
    const [top, child, leaf, ...rest] = file.relativePath.split("/");
    if (top === "skills" && child !== undefined && leaf === "SKILL.md" && rest.length === 0)
      directories.add(`skills/${child}`);
  }
  return [...directories].sort();
};

const shortened = (text: string, limit: number, comparable: (text: string) => string) =>
  text.length < limit
    ? { text, sha256: undefined }
    : {
        text: text.slice(0, limit).trimEnd(),
        sha256: NodeCrypto.createHash("sha256").update(comparable(text)).digest("hex"),
      };

/** What tells this package from another with its name. */
export const packageIdentityOf = (manifest: AgentPluginManifest): AgentPluginIdentity => {
  // A blank name says nothing about the author, so the email speaks for it.
  const statedAuthor = manifest.author?.name?.trim() || manifest.author?.email?.trim();
  const statedRepository = manifest.repository?.trim();
  const author =
    statedAuthor &&
    shortened(statedAuthor, AGENT_PLUGIN_AUTHOR_LENGTH, comparableAgentPluginAuthor);
  const repository =
    statedRepository &&
    shortened(statedRepository, AGENT_PLUGIN_REPOSITORY_LENGTH, comparableAgentPluginRepository);
  return {
    name: manifest.name,
    specVersion: manifest.specVersion,
    ...(author ? { author: author.text } : {}),
    ...(author && author.sha256 ? { authorSha256: author.sha256 } : {}),
    ...(repository ? { repository: repository.text } : {}),
    ...(repository && repository.sha256 ? { repositorySha256: repository.sha256 } : {}),
  };
};

/** The package files Scient reads: everything else in the folder is the package's own. */
export const isAgentPluginComponentPath = (relativePath: string): boolean =>
  [AGENT_PLUGIN_MANIFEST_FILE, "mcp.json", "hooks.json", "skills"].includes(
    relativePath.split("/", 1)[0]!,
  );

/**
 * Decode an Agent Plugins package. Fails only when `plugin.json` itself is invalid or targets a
 * version Scient does not read, the spec's plugin-level failure.
 */
export const readAgentPluginPackage = (
  files: ReadonlyArray<BundleFile>,
): AgentPluginPackage | ExtensionsError => {
  const manifestFile = fileAt(files, AGENT_PLUGIN_MANIFEST_FILE);
  if (manifestFile === undefined) return invalid("The folder has no plugin.json.");
  const value = parseJson(manifestFile.bytes);
  if (!isRecord(value)) return invalid("plugin.json is not a JSON object.");
  const declared = schemaVersion(value.$schema, "plugin");
  if (declared === undefined)
    return invalid(
      `plugin.json needs "$schema": "${schemaUrl("1.1.0", "plugin")}" to be an Agent Plugins package.`,
    );
  if (!isSupported(declared)) return invalid(unsupportedVersion(declared));
  const version = declared;
  const problems: AgentPluginNote[] = [];
  const known = MANIFEST_FIELDS[version];
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) problems.push({ kind: "field-ignored", field: key.slice(0, 200) });
  }
  const name = value.name;
  if (typeof name !== "string" || !isAgentPluginName(name))
    return invalid(
      "plugin.json needs a 'name' of 1–64 lowercase letters, digits, '-' or '.', starting and ending with a letter or digit, without '--' or '..'.",
    );
  for (const field of STRING_FIELDS) {
    if (known.includes(field) && value[field] !== undefined && typeof value[field] !== "string")
      return invalid(`plugin.json field '${field}' must be text.`);
  }
  if (value.keywords !== undefined && !isStringArray(value.keywords))
    return invalid("plugin.json field 'keywords' must be a list of text.");
  const author = value.author;
  if (
    author !== undefined &&
    !(
      isRecord(author) &&
      allowedKeys(author, ["name", "email", "url"]) &&
      Object.values(author).every((item) => typeof item === "string")
    )
  )
    return invalid("plugin.json field 'author' may hold only text 'name', 'email' and 'url'.");
  if (value.extensions !== undefined && !isExtensions(value.extensions)) {
    // 1.0.0 reports and ignores a malformed extensions field; later versions reject the plugin.
    if (version !== "1.0.0")
      return invalid("plugin.json field 'extensions' must map names to objects.");
    problems.push({ kind: "field-ignored", field: "extensions" });
  }
  const text = (field: (typeof STRING_FIELDS)[number]) => {
    const fieldValue = value[field];
    return known.includes(field) && typeof fieldValue === "string" && fieldValue.trim() !== ""
      ? { [field]: fieldValue.trim() }
      : {};
  };
  const manifest: AgentPluginManifest = {
    specVersion: version,
    name,
    ...text("displayName"),
    ...text("version"),
    ...text("description"),
    ...text("homepage"),
    ...text("repository"),
    ...text("license"),
    ...(isRecord(author) ? { author: author as AgentPluginManifest["author"] & object } : {}),
  };
  const skillDirectories = readSkillDirectories(files, problems);
  const servers = readServers(files, version, problems);
  const hookEvents = readHookEvents(files, version, problems);
  return { manifest, skillDirectories, servers, hookEvents, problems };
};

/**
 * Expand `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` once, without rescanning replaced text (§9.2).
 */
export const expandPluginPlaceholders = (
  value: string,
  paths: { readonly root: string; readonly data: string },
): string =>
  value.replace(/\$\{PLUGIN_(ROOT|DATA)\}/gu, (_match, which: string) =>
    which === "ROOT" ? paths.root : paths.data,
  );
