// oxlint-disable effecttsgo/node-builtin-import -- Bounded, read-only access to provider-owned plugin files.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { parseDocument } from "yaml";
import * as Schema from "effect/Schema";
import { pluginKeyHasSecretArgs, pluginKeyStdioServer } from "./PluginKeyStdioServers.ts";
import { pluginKeyHttpServer } from "./PluginKeyHttpServers.ts";
import { declaredPluginKeys, requiredServerKeys } from "./PluginRequiredKeys.ts";
import { extensionIconData } from "./ExtensionIconData.ts";
import { readOpenFileBounded } from "./LocalPluginFiles.ts";
import {
  AGENT_PLUGIN_MANIFEST_FILE,
  declaredHookEvents,
  packageIdentityOf,
  readAgentPluginPackage,
} from "./plugins/AgentPluginPackage.ts";
import { AGENT_PLUGIN_BUNDLE_LIMITS } from "./plugins/BundleSnapshot.ts";
import {
  ExtensionsError,
  type ExtensionPluginContents,
} from "@t3tools/contracts/scient/extensions";
import type { ServerProviderPlugin } from "@t3tools/contracts/server";

const MAX_BYTES = 256 * 1024;
/** Manifests and hooks get the package's own file limit, so a package that installs is also seen. */
const MAX_MANIFEST_BYTES = AGENT_PLUGIN_BUNDLE_LIMITS.fileBytes;
const MAX_ENTRIES = 200;
const Metadata = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  "user-invocable": Schema.optional(Schema.Boolean),
});
const decodeMetadata = Schema.decodeUnknownSync(Metadata);
const decodeRecord = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown));
const isExtensionsError = Schema.is(ExtensionsError);

function isPluginPathContained(root: string, file: string): boolean {
  const relative = NodePath.relative(root, file);
  return (
    relative !== ".." && !relative.startsWith(`..${NodePath.sep}`) && !NodePath.isAbsolute(relative)
  );
}

async function readContainedPluginBytes(
  root: string,
  file: string,
  maxBytes = MAX_BYTES,
): Promise<Buffer> {
  const realRoot = await NodeFSP.realpath(root);
  const realFile = await NodeFSP.realpath(NodePath.resolve(root, file));
  if (!isPluginPathContained(realRoot, realFile))
    throw new Error("The skill is outside this plugin.");
  const handle = await NodeFSP.open(
    realFile,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes)
      throw new Error(`This is not a file or exceeds ${maxBytes / 1024} KB.`);
    const bytes = await readOpenFileBounded(handle, stat.size, maxBytes);
    if (bytes.length > maxBytes) throw new Error(`The file exceeds ${maxBytes / 1024} KB.`);
    if (
      (await NodeFSP.realpath(realFile)) !== realFile ||
      (await NodeFSP.realpath(root)) !== realRoot
    )
      throw new Error("The plugin changed while reading it.");
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function readContainedPluginText(root: string, file: string): Promise<string> {
  return (await readContainedPluginBytes(root, file)).toString("utf8");
}

async function readPluginManifestText(root: string, file: string): Promise<string> {
  return (await readContainedPluginBytes(root, file, MAX_MANIFEST_BYTES)).toString("utf8");
}

export async function readContainedPluginIcon(root: string, file: string) {
  return extensionIconData(await readContainedPluginBytes(root, file));
}

async function entries(root: string, folder: string): Promise<string[]> {
  const realRoot = await NodeFSP.realpath(root);
  const realFolder = await NodeFSP.realpath(NodePath.join(root, folder)).catch(() => undefined);
  if (!realFolder || !isPluginPathContained(realRoot, realFolder)) return [];
  const directory = await NodeFSP.opendir(realFolder);
  const names: string[] = [];
  for await (const entry of directory) {
    names.push(entry.name);
    if (names.length >= MAX_ENTRIES) break;
  }
  return names.sort();
}

function skillMetadata(text: string, fallback: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const document = match ? parseDocument(match[1] ?? "", { uniqueKeys: true }) : undefined;
  if (document?.errors.length) throw new Error("Invalid skill metadata.");
  const metadata = document ? decodeMetadata(document.toJS({ maxAliasCount: 20 })) : {};
  return {
    name: metadata.name?.trim() || fallback,
    description: metadata.description?.trim() ?? "",
    ...(metadata["user-invocable"] === undefined
      ? {}
      : { userInvocable: metadata["user-invocable"] }),
  };
}

async function readLocalPluginMcpContents(root: string) {
  const servers = new Set<string>();
  const definitions = new Map<string, unknown>();
  const duplicateNames = new Set<string>();
  const requiredKeys = new Set<string>();
  let keysKnown = true;
  const addKeys = (names: ReadonlyArray<string>) => {
    for (const name of names) {
      if (requiredKeys.size < MAX_ENTRIES) requiredKeys.add(name);
      else if (!requiredKeys.has(name)) keysKnown = false;
    }
  };
  for (const file of [
    ".mcp.json",
    "mcp.json",
    ".claude-plugin/plugin.json",
    ".omp-plugin/plugin.json",
    ".codex-plugin/plugin.json",
    "plugin.json",
    // Antigravity plugins declare their servers here, as `mcpServers`.
    "mcp_config.json",
  ]) {
    const text = await readPluginManifestText(root, file).catch((error: unknown) => {
      if (!(
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        keysKnown = false;
      return undefined;
    });
    if (text === undefined) continue;
    try {
      const data = decodeRecord(JSON.parse(text));
      addKeys(declaredPluginKeys(data));
      const configured = data.mcpServers ?? (file.endsWith("mcp.json") ? data : {});
      if (Array.isArray(configured) && configured.length > MAX_ENTRIES) keysKnown = false;
      const sources = Array.isArray(configured) ? configured.slice(0, MAX_ENTRIES) : [configured];
      for (const source of sources) {
        try {
          const manifest =
            typeof source === "string"
              ? decodeRecord(JSON.parse(await readPluginManifestText(root, source)))
              : decodeRecord(source);
          const record = decodeRecord(manifest.mcpServers ?? manifest);
          if (Object.keys(record).length > MAX_ENTRIES) keysKnown = false;
          for (const [name, settings] of Object.entries(record).slice(0, MAX_ENTRIES)) {
            if (name.trim()) {
              if (definitions.has(name)) duplicateNames.add(name);
              definitions.set(name, settings);
              addKeys(requiredServerKeys(settings));
              if (servers.size < MAX_ENTRIES) servers.add(name);
              else if (!servers.has(name)) keysKnown = false;
            }
          }
        } catch {
          keysKnown = false;
          /* A missing or escaped server manifest contributes no names. */
        }
      }
    } catch {
      keysKnown = false;
      /* Invalid manifests do not provide server names. */
    }
  }
  return {
    definitions: [...definitions].filter(([name]) => !duplicateNames.has(name)),
    ...(keysKnown ? { requiredKeys: [...requiredKeys].sort() } : {}),
    mcpServers: [...servers].map((name) => ({ name })),
  };
}

export async function readLocalPluginContents(root: string): Promise<ExtensionPluginContents> {
  return contentsWith(root, await readLocalPluginMcpContents(root));
}

async function contentsWith(
  root: string,
  mcp: Awaited<ReturnType<typeof readLocalPluginMcpContents>>,
): Promise<ExtensionPluginContents> {
  const skills: ExtensionPluginContents["skills"][number][] = [];
  for (const name of await entries(root, "skills")) {
    const id = NodePath.posix.join("skills", name, "SKILL.md");
    const text = await readContainedPluginText(root, id).catch(() => undefined);
    if (text === undefined) continue;
    try {
      skills.push({
        id,
        path: NodePath.join(root, id),
        ...skillMetadata(text, name),
        documentAvailable: true,
        enabled: true,
      });
    } catch {
      /* Invalid metadata is not a skill. */
    }
  }
  const hooks = await localPluginHookEvents(root);
  const manifest = (await readAgentPackage(root))?.manifest;
  return {
    apps: [],
    ...(mcp.requiredKeys === undefined ? {} : { requiredKeys: mcp.requiredKeys }),
    mcpServers: mcp.mcpServers,
    skills,
    ...(hooks.length === 0 ? {} : { hooks }),
    ...(manifest === undefined
      ? {}
      : {
          agentPlugin: {
            ...packageIdentityOf(manifest),
            ...(manifest.version === undefined ? {} : { version: manifest.version }),
          },
        }),
    commands: await entries(root, "commands"),
    agents: await entries(root, "agents"),
  };
}

/** The event names of a plugin's hooks: Agent Plugins' root `hooks.json`, or `hooks/hooks.json`. */
async function localPluginHookEvents(root: string): Promise<ReadonlyArray<string>> {
  const events = new Set<string>();
  for (const file of ["hooks.json", "hooks/hooks.json"]) {
    const text = await readPluginManifestText(root, file).catch(() => undefined);
    if (text === undefined) continue;
    try {
      for (const event of declaredHookEvents(JSON.parse(text)).slice(0, MAX_ENTRIES))
        events.add(event);
    } catch {
      /* Not JSON: no hooks to show. */
    }
  }
  return [...events].slice(0, MAX_ENTRIES);
}

/** The folder's manifest and hooks as an Agent Plugins package; `undefined` for any other plugin. */
async function readAgentPackage(root: string) {
  const read = (relativePath: string) =>
    readContainedPluginBytes(root, relativePath, MAX_MANIFEST_BYTES).then(
      (bytes) => [{ relativePath, bytes }],
      () => [],
    );
  const pkg = readAgentPluginPackage([
    ...(await read(AGENT_PLUGIN_MANIFEST_FILE)),
    ...(await read("hooks.json")),
  ]);
  return isExtensionsError(pkg) ? undefined : pkg;
}

/**
 * What a folder's Agent Plugins package says it is, and the portable hook events of its
 * `hooks.json`. `undefined` for any other plugin.
 */
export async function readAgentPluginRow(
  root: string,
): Promise<ServerProviderPlugin["agentPlugin"]> {
  const pkg = await readAgentPackage(root);
  return pkg && { ...packageIdentityOf(pkg.manifest), hookEvents: [...pkg.hookEvents] };
}

export async function readLocalPluginSkill(root: string, skillId: string) {
  if (!/^skills\/[^/\\]+\/SKILL\.md$/.test(skillId))
    throw new Error("This skill is not in the plugin.");
  const text = await readContainedPluginText(root, skillId);
  return { instructions: text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim() };
}

export async function codexSkillRoot(
  sourceRoot: string | undefined,
  cacheRoot: string | undefined,
  file: string,
): Promise<string | undefined> {
  if (!NodePath.isAbsolute(file) || NodePath.basename(file) !== "SKILL.md") return undefined;
  sourceRoot = sourceRoot && NodePath.isAbsolute(sourceRoot) ? sourceRoot : undefined;
  const root = sourceRoot ?? (cacheRoot ? file.replace(/[\\/]skills[\\/].*$/, "") : undefined);
  if (!root || root === file) return undefined;
  const realRoot = await NodeFSP.realpath(root).catch(() => undefined);
  if (!realRoot) return undefined;
  if (!sourceRoot) {
    const realCache = cacheRoot
      ? await NodeFSP.realpath(cacheRoot).catch(() => undefined)
      : undefined;
    if (!realCache || !isPluginPathContained(realCache, realRoot) || realRoot === realCache)
      return undefined;
  }
  const realFile = await NodeFSP.realpath(file).catch(() => undefined);
  if (!realFile || !isPluginPathContained(realRoot, realFile)) return undefined;
  const stat = await NodeFSP.stat(realFile);
  return stat.isFile() && stat.size <= MAX_BYTES ? realRoot : undefined;
}

async function readInstalledPluginMcpContents(root: string) {
  if (!NodePath.isAbsolute(root)) throw new Error("The plugin root must be absolute.");
  if (!(await NodeFSP.stat(root)).isDirectory()) throw new Error("The plugin root is unavailable.");
  return readLocalPluginMcpContents(root);
}

export async function readLocalPluginRequiredKeys(
  root: string,
): Promise<ReadonlyArray<string> | undefined> {
  return (await readInstalledPluginMcpContents(root)).requiredKeys;
}

/** A plugin's contents when it declares keys, else undefined; one pass over its manifests. */
export async function readLocalPluginKeyedContents(
  root: string,
): Promise<ExtensionPluginContents | undefined> {
  const mcp = await readInstalledPluginMcpContents(root);
  return mcp.requiredKeys?.length ? contentsWith(root, mcp) : undefined;
}

const keyHttpServers = (contents: Awaited<ReturnType<typeof readLocalPluginMcpContents>>) =>
  contents.requiredKeys === undefined
    ? []
    : contents.definitions.flatMap(([name, definition]) => {
        const server = pluginKeyHttpServer(name, definition);
        return server ? [server] : [];
      });

export async function readLocalPluginKeyHttpServers(root: string) {
  if (!NodePath.isAbsolute(root)) throw new Error("The plugin root must be absolute.");
  return keyHttpServers(await readLocalPluginMcpContents(root));
}

/** Private transport settings never enter plugin contents RPC responses. */
export async function readLocalPluginKeyStdioServers(root: string) {
  if (!NodePath.isAbsolute(root)) throw new Error("The plugin root must be absolute.");
  const contents = await readLocalPluginMcpContents(root);
  if (contents.requiredKeys === undefined) return [];
  return contents.definitions.flatMap(([name, definition]) => {
    const server = pluginKeyStdioServer(name, definition, root);
    return server ? [server] : [];
  });
}

/** HTTP key servers, and whether a server passes a key on its command line, in one pass. */
export async function readLocalPluginKeyTransport(root: string) {
  if (!NodePath.isAbsolute(root)) throw new Error("The plugin root must be absolute.");
  const contents = await readLocalPluginMcpContents(root);
  return {
    httpServers: keyHttpServers(contents),
    commandLineBlocked: contents.definitions.some(([, definition]) =>
      pluginKeyHasSecretArgs(definition),
    ),
  };
}
