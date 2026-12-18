/**
 * Agent Plugins (agent-plugins.org) packages, read from a bundle snapshot with the spec's failure
 * boundaries: a bad `plugin.json` rejects the plugin; a bad `mcp.json` or `hooks.json` (or a
 * mismatched `$schema` version) disables that component; a bad entry is skipped. Each non-fatal
 * problem is reported.
 */
import { ExtensionsError } from "@t3tools/contracts";

import type { BundleFile } from "./BundleSnapshot.ts";

export const AGENT_PLUGIN_MANIFEST_FILE = "plugin.json";
export const AGENT_PLUGINS_SCHEMA_ORIGIN = "https://agent-plugins.org/schemas/";
/** The Agent Plugins versions Scient reads. 1.0.0 has no hooks component. */
export const AGENT_PLUGIN_SPEC_VERSIONS = ["1.0.0", "1.1.0"] as const;
export type AgentPluginSpecVersion = (typeof AGENT_PLUGIN_SPEC_VERSIONS)[number];
export const AGENT_PLUGIN_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;

const NAME_PATTERN = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/u;
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SERVERS = 50;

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
  readonly problems: ReadonlyArray<string>;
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
  | { readonly specVersion: string; readonly name?: string; readonly displayName?: string }
  | undefined => {
  const value = parseJson(bytes);
  if (!isRecord(value)) return undefined;
  const specVersion = schemaVersion(value.$schema, "plugin");
  if (specVersion === undefined) return undefined;
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const displayName = typeof value.displayName === "string" ? value.displayName.trim() : "";
  return {
    specVersion,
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

/** A plugin-relative path (`./…`) that stays inside the package, or `undefined` when it escapes. */
export const pluginRelativePath = (value: string): string | undefined => {
  if (!value.startsWith("./")) return undefined;
  const segments = value.slice(2).split("/");
  if (value.includes("\\") || segments.some((segment) => segment === "..")) return undefined;
  return segments.filter((segment) => segment !== "" && segment !== ".").join("/");
};

/** A single executable token: a bare name, or a contained plugin-relative path. */
const isCommandToken = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim() !== "" &&
  (value.startsWith("./")
    ? pluginRelativePath(value) !== undefined && pluginRelativePath(value) !== ""
    : !value.includes("/") && !value.includes("\\") && !/\s/u.test(value));

const PLACEHOLDER_ROOTS = ["${PLUGIN_ROOT}", "${PLUGIN_DATA}"] as const;
const isValidCwd = (value: string): boolean => {
  if (value.startsWith("./")) return pluginRelativePath(value) !== undefined;
  const root = PLACEHOLDER_ROOTS.find(
    (placeholder) => value === placeholder || value.startsWith(`${placeholder}/`),
  );
  if (root === undefined) return false;
  const rest = value.slice(root.length + 1);
  return !rest.split("/").some((segment) => segment === "..") && !rest.includes("\\");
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

const readServer = (
  name: string,
  value: unknown,
  version: AgentPluginSpecVersion,
): AgentPluginServer | string => {
  const where = `MCP server '${name}'`;
  if (!isRecord(value)) return `${where} is not an object.`;
  const extensionKeys = version === "1.0.0" ? [] : ["extensions"];
  if (value.extensions !== undefined && (version === "1.0.0" || !isExtensions(value.extensions)))
    return `${where} has an invalid 'extensions' field.`;
  if (value.type === "stdio") {
    if (!allowedKeys(value, ["type", "command", "args", "env", "cwd", ...extensionKeys]))
      return `${where} has a field stdio servers do not take.`;
    if (!isCommandToken(value.command))
      return `${where} needs 'command' to be one program name or a './' path inside the plugin.`;
    if (value.args !== undefined && !isStringArray(value.args))
      return `${where} has 'args' that are not all text.`;
    if (value.env !== undefined && !isStringRecord(value.env))
      return `${where} has 'env' values that are not all text.`;
    const env = value.env ?? {};
    if (Object.keys(env).some((key) => ["PLUGIN_ROOT", "PLUGIN_DATA"].includes(key.toUpperCase())))
      return `${where} sets PLUGIN_ROOT or PLUGIN_DATA, which the client provides.`;
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || !isValidCwd(value.cwd)))
      return `${where} has a 'cwd' outside the plugin or its data folder.`;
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
    if (!allowedKeys(value, ["type", "url", "headers", ...extensionKeys]))
      return `${where} has a field remote servers do not take.`;
    const url = validRemoteUrl(value.url);
    if (url === undefined)
      return `${where} needs an https address (http only on this computer), without a user or fragment.`;
    if (value.headers !== undefined && !validHeaders(value.headers))
      return `${where} has invalid or repeated headers.`;
    return { type: value.type, name, url, headers: value.headers ?? {} };
  }
  return `${where} has an unknown 'type'.`;
};

const fileAt = (files: ReadonlyArray<BundleFile>, path: string) =>
  files.find((file) => file.relativePath === path);
const isDirectory = (files: ReadonlyArray<BundleFile>, path: string) =>
  files.some((file) => file.relativePath.startsWith(`${path}/`));

/** Reads `mcp.json`; a problem with the whole file disables MCP for the plugin. */
const readServers = (
  files: ReadonlyArray<BundleFile>,
  version: AgentPluginSpecVersion,
  problems: string[],
): ReadonlyArray<AgentPluginServer> => {
  const file = fileAt(files, "mcp.json");
  if (file === undefined) {
    if (isDirectory(files, "mcp.json")) problems.push("mcp.json is not a file; MCP is off.");
    return [];
  }
  const value = parseJson(file.bytes);
  if (!isRecord(value)) {
    problems.push("mcp.json is not a JSON object; MCP is off.");
    return [];
  }
  const declared = schemaVersion(value.$schema, "mcp");
  if (declared !== version) {
    problems.push(
      declared === undefined
        ? "mcp.json has no Agent Plugins $schema; MCP is off."
        : `mcp.json targets Agent Plugins ${declared}, not ${version} like plugin.json; MCP is off.`,
    );
    return [];
  }
  if (!allowedKeys(value, ["$schema", "mcpServers"]) || !isRecord(value.mcpServers)) {
    problems.push("mcp.json must hold only $schema and an mcpServers object; MCP is off.");
    return [];
  }
  const servers: AgentPluginServer[] = [];
  for (const [name, definition] of Object.entries(value.mcpServers)) {
    if (servers.length >= MAX_SERVERS) {
      problems.push(`mcp.json lists more than ${MAX_SERVERS} servers; the rest are left out.`);
      break;
    }
    const server = readServer(name, definition, version);
    if (typeof server === "string") problems.push(server);
    else servers.push(server);
  }
  return servers;
};

/** Reads `hooks.json` (1.1.0 and later); a problem with the whole file disables hooks. */
const readHookEvents = (
  files: ReadonlyArray<BundleFile>,
  version: AgentPluginSpecVersion,
  problems: string[],
): ReadonlyArray<string> => {
  // Agent Plugins 1.0.0 defines no hooks component, so its packages' hooks.json is not one.
  if (version === "1.0.0") return [];
  const file = fileAt(files, "hooks.json");
  if (file === undefined) {
    if (isDirectory(files, "hooks.json")) problems.push("hooks.json is not a file; hooks are off.");
    return [];
  }
  const value = parseJson(file.bytes);
  if (!isRecord(value)) {
    problems.push("hooks.json is not a JSON object; hooks are off.");
    return [];
  }
  const declared = schemaVersion(value.$schema, "hooks");
  if (declared !== version) {
    problems.push(
      declared === undefined
        ? "hooks.json has no Agent Plugins $schema; hooks are off."
        : `hooks.json targets Agent Plugins ${declared}, not ${version} like plugin.json; hooks are off.`,
    );
    return [];
  }
  if (!allowedKeys(value, ["$schema", "hooks"]) || !isRecord(value.hooks)) {
    problems.push("hooks.json must hold only $schema and a hooks object; hooks are off.");
    return [];
  }
  const events: string[] = [];
  for (const [event, handlers] of Object.entries(value.hooks)) {
    if (!(AGENT_PLUGIN_HOOK_EVENTS as ReadonlyArray<string>).includes(event)) {
      problems.push(`Hook event '${event}' is not an Agent Plugins event; it is skipped.`);
      continue;
    }
    if (!Array.isArray(handlers) || handlers.length === 0) {
      problems.push(`Hook event '${event}' needs a nonempty list of handlers; it is skipped.`);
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
        problems.push(`A '${event}' hook handler is invalid; it is skipped.`);
      }
    }
    if (valid > 0) events.push(event);
  }
  return events;
};

const readSkillDirectories = (files: ReadonlyArray<BundleFile>, problems: string[]) => {
  if (fileAt(files, "skills") !== undefined) {
    problems.push("skills is not a folder; skills are off.");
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

/**
 * Decode an Agent Plugins package. Fails only when `plugin.json` itself is invalid or targets a
 * version Scient does not read, the spec's plugin-level failure.
 */
export const readAgentPluginPackage = (
  files: ReadonlyArray<BundleFile>,
): AgentPluginPackage | ExtensionsError => {
  const manifestFile = fileAt(files, AGENT_PLUGIN_MANIFEST_FILE);
  if (manifestFile === undefined) return invalid("The folder has no plugin.json.");
  if (manifestFile.bytes.byteLength > MAX_MANIFEST_BYTES)
    return invalid("plugin.json exceeds 64 KiB.");
  const value = parseJson(manifestFile.bytes);
  if (!isRecord(value)) return invalid("plugin.json is not a JSON object.");
  const declared = schemaVersion(value.$schema, "plugin");
  if (declared === undefined)
    return invalid(
      `plugin.json needs "$schema": "${schemaUrl("1.1.0", "plugin")}" to be an Agent Plugins package.`,
    );
  if (!isSupported(declared))
    return invalid(
      `This plugin targets Agent Plugins ${declared}; Scient reads ${AGENT_PLUGIN_SPEC_VERSIONS.join(" and ")}.`,
    );
  const version = declared;
  const problems: string[] = [];
  const known = MANIFEST_FIELDS[version];
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) problems.push(`plugin.json field '${key}' is not standard; ignored.`);
  }
  const name = value.name;
  if (typeof name !== "string" || name.length > 64 || !NAME_PATTERN.test(name))
    return invalid(
      "plugin.json needs a 'name' of 1–64 lowercase letters, digits, '-' or '.', starting and ending with a letter or digit.",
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
    problems.push("plugin.json field 'extensions' is not an object; ignored.");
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
