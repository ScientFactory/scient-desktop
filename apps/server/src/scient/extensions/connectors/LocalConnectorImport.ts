// oxlint-disable effecttsgo/node-builtin-import -- Reads other apps' MCP settings files on this computer.
/**
 * MCP servers other apps already use here, and those in a chosen folder's `.mcp.json` or
 * Antigravity plugin `mcp_config.json`. Relative paths are read against the settings file's
 * folder. Variable and header values stay on the server: clients see names, and Add reads the
 * file again.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  LocalImportSource,
  LocalImportableServer,
  ConnectorAddInput,
} from "@t3tools/contracts/scient/extensions";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Toml from "smol-toml";

import { REFERENCE } from "../../../mcp/mcpEnvironmentReferences.ts";
import { commandLineOf } from "./LocalConnectorLaunch.ts";

const MAX_SETTINGS_BYTES = 4 * 1024 * 1024;
const KEY_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PAT|CREDENTIAL|AUTH)(?:_|$)/i;

const StdioServer = Schema.Struct({
  command: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  cwd: Schema.optional(Schema.String),
  /** Codex turns a server off with `enabled = false`, other apps with `disabled: true`. */
  enabled: Schema.optional(Schema.Unknown),
  disabled: Schema.optional(Schema.Unknown),
  /** Codex: variables the server takes from the app's own environment. */
  env_vars: Schema.optional(Schema.Unknown),
});
const decodeStdioServer = Schema.decodeUnknownExit(StdioServer);
const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decodeJsonObject = Schema.decodeUnknownExit(JsonObject);

/** A hosted server: `cursor` and Antigravity write its address under other names. */
const RemoteServer = Schema.Struct({
  type: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  serverUrl: Schema.optional(Schema.String),
  httpUrl: Schema.optional(Schema.String),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** Codex: headers, and the variables that hold a bearer token or a header's value. */
  http_headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  bearer_token_env_var: Schema.optional(Schema.String),
  env_http_headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  enabled: Schema.optional(Schema.Unknown),
  disabled: Schema.optional(Schema.Unknown),
});
const decodeRemoteServer = Schema.decodeUnknownExit(RemoteServer);

interface ImportedFrom {
  readonly source: LocalImportSource;
  readonly sourceLabel: string;
  readonly name: string;
}

/** A hosted server, as written: its address and headers may name environment variables. */
export interface ImportedRemote extends ImportedFrom {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface ImportedProgram extends ImportedFrom {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  /** Where the other app runs it; Scient runs it there too. */
  readonly cwd: string | undefined;
  /** Variables the other app hands over from its own environment (Codex `env_vars`). */
  readonly passEnv: ReadonlyArray<string>;
}

export type ImportedServer = ImportedProgram | ImportedRemote;
export const isRemote = (server: ImportedServer): server is ImportedRemote => "url" in server;

/** Names of what signs a request in, beside a key's own: `X-Session`, `PHPSESSID`, `sid`. */
const SESSION_NAME =
  /(?:authorization|sess(?:ion)?(?:[_-]?id)?|(?:^|[_-])sid|signature|cookies?|jwt)$/i;

export const looksLikeKey = (name: string) => KEY_NAME.test(name.replaceAll("-", "_"));

/** A URL's part before its host that holds a password. */
const URL_PASSWORD = /^[a-z][\w+.-]*:\/\/[^/\s]*:[^/\s]*@/i;

const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;

/** Whether letters and digits read as words with at most one number: `postgres14prod`, `2026`. */
const isWordy = (group: string) => {
  if (group.length <= 4) return true;
  if (group.length >= 16 && /[bcdfghjklmnpqrstvwxz]{6}/i.test(group)) return false;
  const pieces = group.match(/[A-Z]?[a-z]+|[A-Z]+|\d+/g) ?? [];
  const words = pieces.filter((piece) => !/\d/.test(piece));
  const numbers = pieces.filter((piece) => /\d/.test(piece));
  const letters = words.join("").length;
  return (
    numbers.length <= 1 &&
    (numbers[0]?.length ?? 0) <= (letters > 0 ? 4 : 8) &&
    words.every((word) => word.length <= 20) &&
    letters >= words.length * 3
  );
};

/** Whether `value`, of at least `length` characters, is a random token, whole or in groups. */
const looksRandom = (value: string, length: number) => {
  if (value.length < length || /\s/.test(value)) return false;
  const groups = value.match(/[A-Za-z0-9]+/g) ?? [];
  const mixed = groups.filter((group) => /\d/.test(group) && /[A-Za-z]/.test(group));
  return UUID.test(value) || mixed.length >= 4 || !groups.every(isWordy);
};

const isPath = (value: string) => /^(?:[~/\\]|[A-Za-z]:\\)/.test(value);
const isHost = (value: string) => /^[\w-]+(?:\.[\w-]+)+(?::\d+)?$/.test(value);

/**
 * Whether a variable or header another app sets is a key, by its names or its value. A value the
 * app keeps outside its settings (`names`) is one at a shorter length. Anything else stays
 * readable: a key is blanked wherever a service returns it, which would hide ordinary words.
 */
export const isImportedKey = (
  name: string,
  filled: { readonly value: string; readonly names: ReadonlyArray<string> },
) => {
  const value = filled.value.trim();
  if ([name, ...filled.names].some((each) => looksLikeKey(each) || SESSION_NAME.test(each)))
    return true;
  if (URL_PASSWORD.test(value)) return true;
  if (isPath(value)) return false;
  return isHost(value)
    ? value.split(/[.:]/).some((label) => looksRandom(label, 20))
    : looksRandom(value, filled.names.length > 0 ? 8 : 20);
};

/** `text` with its `${NAME}` references filled in from `env`, and what they name. */
export const fillReferences = (text: string, env: Readonly<Record<string, string | undefined>>) => {
  const names: string[] = [];
  const missing: string[] = [];
  /** Each reference with what it became, its default included. */
  const used: Array<{ readonly name: string; readonly value: string }> = [];
  const value = text.replace(REFERENCE, (_match, name: string, fallback: string | undefined) => {
    names.push(name);
    const found = env[name] || fallback;
    if (found === undefined) missing.push(name);
    used.push({ name, value: found ?? "" });
    return found ?? "";
  });
  return { value, names, missing, used };
};

const KEY_FLAG =
  /^--?[A-Za-z0-9_-]*(?:key|token|secret|password|passwd|pat|credential|auth)[A-Za-z0-9_-]*$/i;

/** The flag of the first argument that passes a key on the command line, if any. */
/** `--flag=value` split at its first `=`; the value keeps any further `=`. */
const flagOf = (arg: string) => {
  const at = arg.indexOf("=");
  return at === -1
    ? { flag: arg, value: undefined }
    : { flag: arg.slice(0, at), value: arg.slice(at + 1) };
};

export const keyArgument = (args: ReadonlyArray<string>): string | undefined => {
  for (const [index, arg] of args.entries()) {
    const { flag, value } = flagOf(arg);
    if (!KEY_FLAG.test(flag)) continue;
    if (value !== undefined && value !== "") return flag;
    const next = args[index + 1];
    if (next !== undefined && !next.startsWith("-")) return flag;
  }
  return undefined;
};

/** Arguments for display, with any value given to a key flag left out. */
const maskedArgs = (args: ReadonlyArray<string>) =>
  args.map((arg, index) => {
    const { flag, value } = flagOf(arg);
    if (KEY_FLAG.test(flag) && value !== undefined) return `${flag}=…`;
    const previous = args[index - 1];
    return previous !== undefined &&
      KEY_FLAG.test(previous) &&
      !previous.includes("=") &&
      !arg.startsWith("-")
      ? "…"
      : withoutDefaults(arg);
  });

const APP_LABELS = {
  "claude-desktop": "Claude Desktop",
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
} as const;

const readText = (file: string) =>
  Effect.promise(async () => {
    try {
      const stat = await NodeFSP.stat(file);
      return stat.isFile() && stat.size <= MAX_SETTINGS_BYTES
        ? await NodeFSP.readFile(file, "utf8")
        : undefined;
    } catch {
      return undefined;
    }
  });

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A path with a folder part (`./bin/server`, `tools\server.exe`), not a bare program name. */
const hasFolderPart = (command: string) => /[\\/]/.test(command);

const remoteOf = (raw: unknown, from: ImportedFrom): ReadonlyArray<ImportedRemote> => {
  const decoded = decodeRemoteServer(raw);
  if (Exit.isFailure(decoded)) return [];
  const server = decoded.value;
  const url = (server.url ?? server.serverUrl ?? server.httpUrl)?.trim();
  if (!url || server.enabled === false || server.disabled === true) return [];
  // Scient speaks Streamable HTTP only.
  if (server.type === "sse" || server.type === "ws") return [];
  return [
    {
      ...from,
      url,
      headers: {
        ...Object.fromEntries(
          Object.entries(server.env_http_headers ?? {}).map(([name, from]) => [
            name,
            `\${${from}}`,
          ]),
        ),
        ...(server.bearer_token_env_var
          ? { Authorization: `Bearer \${${server.bearer_token_env_var}}` }
          : {}),
        ...server.http_headers,
        ...server.headers,
      },
    },
  ];
};

/**
 * Entries of an `mcpServers`-style map, leaving out ones the app has turned off. `base` is the settings file's folder, which relative paths
 * are read against; `cwd` is where the app runs a server that names no folder.
 */
const serversOf = (
  servers: unknown,
  source: LocalImportSource,
  sourceLabel: string,
  base: string,
  cwd: string | undefined,
): ReadonlyArray<ImportedServer> =>
  isObject(servers)
    ? Object.entries(servers).flatMap(([name, raw]): ReadonlyArray<ImportedServer> => {
        const decoded = decodeStdioServer(raw);
        if (Exit.isFailure(decoded)) return remoteOf(raw, { source, sourceLabel, name });
        if (decoded.value.command.trim() === "") return [];
        const server = decoded.value;
        if (server.enabled === false || server.disabled === true) return [];
        const folder =
          server.cwd === undefined || server.cwd.trim() === ""
            ? cwd
            : NodePath.resolve(base, server.cwd);
        const command = server.command.trim();
        return [
          {
            source,
            sourceLabel,
            name,
            command:
              hasFolderPart(command) && !NodePath.isAbsolute(command)
                ? NodePath.resolve(folder ?? base, command)
                : command,
            args: server.args ?? [],
            env: server.env ?? {},
            cwd: folder,
            passEnv: Array.isArray(server.env_vars)
              ? server.env_vars.filter((item): item is string => typeof item === "string")
              : [],
          },
        ];
      })
    : [];

const jsonServers = Effect.fn("LocalConnectorImport.json")(function* (
  file: string,
  source: LocalImportSource,
  sourceLabel: string,
  cwd: string | undefined,
) {
  const text = yield* readText(file);
  if (text === undefined) return [];
  const parsed = decodeJsonObject(text);
  return Exit.isSuccess(parsed)
    ? serversOf(parsed.value.mcpServers, source, sourceLabel, NodePath.dirname(file), cwd)
    : [];
});

const claudeDesktopSettings = (
  home: string,
  platform: NodeJS.Platform,
  appData: string | undefined,
) =>
  platform === "darwin"
    ? NodePath.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
    : platform === "win32"
      ? NodePath.join(
          appData ?? NodePath.join(home, "AppData", "Roaming"),
          "Claude",
          "claude_desktop_config.json",
        )
      : NodePath.join(home, ".config", "Claude", "claude_desktop_config.json");

/** Claude Code keeps user servers at the top of `~/.claude.json` and local ones per folder. */
const claudeCodeServers = Effect.fn("LocalConnectorImport.claudeCode")(function* (home: string) {
  const source = { type: "app", app: "claude-code" } as const;
  const text = yield* readText(NodePath.join(home, ".claude.json"));
  if (text === undefined) return [];
  const parsed = decodeJsonObject(text);
  if (Exit.isFailure(parsed)) return [];
  const projects = isObject(parsed.value.projects) ? parsed.value.projects : {};
  return [
    ...serversOf(parsed.value.mcpServers, source, APP_LABELS["claude-code"], home, undefined),
    ...Object.entries(projects).flatMap(([folder, project]) =>
      isObject(project)
        ? serversOf(
            project.mcpServers,
            { ...source, folder },
            `${APP_LABELS["claude-code"]} · ${NodePath.basename(folder)}`,
            folder,
            folder,
          )
        : [],
    ),
  ];
});

const codexServers = Effect.fn("LocalConnectorImport.codex")(function* (home: string) {
  const text = yield* readText(NodePath.join(home, ".codex", "config.toml"));
  if (text === undefined) return [];
  const parsed = yield* Effect.try({ try: () => Toml.parse(text), catch: () => undefined }).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  return parsed === undefined
    ? []
    : serversOf(
        parsed.mcp_servers,
        { type: "app", app: "codex" },
        APP_LABELS.codex,
        NodePath.join(home, ".codex"),
        undefined,
      );
});

/**
 * Every server set up in the other apps, plus each project's `.mcp.json`. A server found
 * in several places is listed once per place, since each may differ.
 */
export const readImportableServers = Effect.fn("LocalConnectorImport.read")(function* (input: {
  readonly home: string;
  readonly platform: NodeJS.Platform;
  readonly appData: string | undefined;
  readonly projectFolders: ReadonlyArray<string>;
}) {
  const found = yield* Effect.all(
    [
      jsonServers(
        claudeDesktopSettings(input.home, input.platform, input.appData),
        { type: "app", app: "claude-desktop" },
        APP_LABELS["claude-desktop"],
        undefined,
      ),
      claudeCodeServers(input.home),
      codexServers(input.home),
      jsonServers(
        NodePath.join(input.home, ".cursor", "mcp.json"),
        { type: "app", app: "cursor" },
        APP_LABELS.cursor,
        undefined,
      ),
      ...input.projectFolders.map((folder) => folderServers(folder)),
    ],
    { concurrency: "unbounded" },
  );
  return found.flat();
});

/** A `${…}` Scient cannot expand where a program or its arguments are named. */
const VARIABLE = /\$\{[^}]*\}/;

/**
 * The servers in a folder's `.mcp.json`, then an Antigravity plugin's `mcp_config.json`, run in
 * that folder. `.mcp.json` wins a name both files use, so Add finds the same server again. A
 * plugin server that names its program through a variable is left out: Scient does not know
 * what Antigravity puts there.
 */
export const folderServers = Effect.fn("LocalConnectorImport.folder")(function* (folder: string) {
  const source = { type: "file", path: folder } as const;
  const label = NodePath.basename(folder);
  const [mcp, antigravity] = yield* Effect.all([
    jsonServers(NodePath.join(folder, ".mcp.json"), source, label, folder),
    jsonServers(NodePath.join(folder, "mcp_config.json"), source, label, folder),
  ]);
  const names = new Set(mcp.map((server) => server.name));
  return [
    ...mcp,
    ...antigravity.filter(
      (server) =>
        !names.has(server.name) &&
        !(
          isRemote(server) ? [server.url] : [server.command, ...server.args, server.cwd ?? ""]
        ).some((part) => VARIABLE.test(part)),
    ),
  ];
});

export const sameSource = (a: LocalImportSource, b: LocalImportSource) =>
  a.type === "app"
    ? b.type === "app" && a.app === b.app && a.folder === b.folder
    : b.type === "file" && a.path === b.path;

export const importableSummary = (server: ImportedServer): LocalImportableServer => ({
  source: server.source,
  sourceLabel: server.sourceLabel,
  name: server.name,
  ...(isRemote(server)
    ? {
        commandLine: shownAddress(server.url),
        keys: Object.keys(server.headers).filter(isKeyHeader),
      }
    : {
        commandLine: commandLineOf({ command: server.command, args: maskedArgs(server.args) }),
        keys: Object.keys(server.env).filter(looksLikeKey),
      }),
  variables: [
    ...new Set(
      (isRemote(server)
        ? [server.url, ...Object.values(server.headers)]
        : Object.values(server.env)
      ).flatMap((text) => fillReferences(text, {}).names),
    ),
  ],
});

export const isKeyHeader = (name: string) => looksLikeKey(name) || SESSION_NAME.test(name);

/** `text` with its references by name only: a default may be a key. */
const withoutDefaults = (text: string) =>
  text.replace(REFERENCE, (_match, name: string) => `\${${name}}`);

/** Query names that say which thing to work on, whatever it is called there. */
const PLACE_NAME =
  /(?:^|[_-])(?:id|ref|project|tenant|org|organization|workspace|team)$|[a-z](?:Id|Ref)$/;
const SIGN_IN_KINDS = /^(?:o?auth2?|none|required|optional|true|false|\d+)$/i;

/** Whether a query holds a key. Ids and settings such as `auth=oauth` belong in an address. */
const hasKeyInQuery = (address: string) =>
  [...new URLSearchParams(address.split("#")[0]!.split("?").slice(1).join("?"))].some(
    ([name, value]) => {
      if (value === "") return false;
      if (/^o?auth$/i.test(name)) return !SIGN_IN_KINDS.test(value);
      if (/^(?:bearer|basic)\s/i.test(value)) return true;
      if (looksLikeKey(name) || SESSION_NAME.test(name)) return true;
      return !PLACE_NAME.test(name) && isImportedKey(name, { value, names: [] });
    },
  );

/** An address without its query, sign-in or defaults, for display. */
const shownAddress = (url: string) =>
  withoutDefaults(url)
    .split(/[?#]/u)[0]!
    .replace(/^([\w+.-]+:\/\/)[^/]*@/u, "$1");

type HostedAccess = Pick<ConnectorAddInput, "credential" | "headers">;

/**
 * An address and its headers as a connector's: the one key goes to Accounts as its credential,
 * anything else stays an extra header.
 */
export const hostedAccessOf = (
  headers: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly secret: boolean;
  }>,
): HostedAccess => {
  const isAuthorization = (name: string) => name.toLowerCase() === "authorization";
  const keys = headers.filter(({ name }) => isKeyHeader(name));
  const key =
    keys.find(({ name }) => isAuthorization(name)) ?? (keys.length === 1 ? keys[0] : undefined);
  const rest = headers.filter((header) => header !== key);
  const [, scheme, token] = /^(bearer|basic)\s+(\S.*)$/i.exec(key?.value.trim() ?? "") ?? [];
  const basic = scheme?.toLowerCase() === "basic" ? Buffer.from(token!, "base64").toString() : "";
  return {
    ...(key === undefined
      ? {}
      : {
          credential:
            isAuthorization(key.name) && scheme?.toLowerCase() === "bearer"
              ? { type: "entered", strategy: "bearer", value: token! }
              : isAuthorization(key.name) && basic.includes(":")
                ? { type: "entered", strategy: "basic", value: basic }
                : {
                    type: "entered",
                    strategy: "header",
                    headerName: key.name,
                    value: key.value.trim(),
                  },
        }),
    ...(rest.length === 0 ? {} : { headers: rest }),
  };
};

/** What Add needs for a hosted server another app uses, or why it can't be added. */
export const importedRemoteInput = (
  server: ImportedRemote,
  env: Readonly<Record<string, string | undefined>>,
):
  | (HostedAccess & { readonly url: string })
  | { readonly missing: ReadonlyArray<string> }
  | { readonly keyInAddress: true } => {
  const address = fillReferences(server.url, env);
  // Scient keeps an address in the open, so a key the app fills in there can't come along.
  if (
    // A query comes along only as the app's settings spell it out.
    address.value.split("?").slice(1).join("?") !== server.url.split("?").slice(1).join("?") ||
    address.used.some(({ name, value }) => isImportedKey(name, { value, names: [name] })) ||
    hasKeyInQuery(address.value) ||
    shownAddress(address.value) !== address.value.split(/[?#]/u)[0]
  )
    return { keyInAddress: true };
  const headers = Object.entries(server.headers).map(([name, text]) => {
    const filled = fillReferences(text, env);
    return { name, ...filled, secret: isKeyHeader(name) || isImportedKey(name, filled) };
  });
  const missing = [address, ...headers].flatMap((part) => part.missing);
  return missing.length > 0
    ? { missing: [...new Set(missing)] }
    : {
        url: address.value,
        ...hostedAccessOf(headers.map(({ name, value, secret }) => ({ name, value, secret }))),
      };
};
