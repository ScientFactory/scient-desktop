// oxlint-disable effecttsgo/node-builtin-import -- The alias fallback hashes a skill URI synchronously.
/**
 * Developer pilot, imported only by its script and tests: read-only skills from one connector
 * (SEP-2640) over effect/ai's verifying McpClient and a caller's egress-checked `ConnectorFetch`.
 * Aliases stay separate from keys; nothing runs, nothing is written, no credential is sent.
 */
import * as NodeCrypto from "node:crypto";

import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as McpClient from "effect/ai/McpClient";
import * as McpClientError from "effect/ai/McpClientError";
import * as McpProtocol from "effect/ai/McpProtocol";
import type * as McpSchema from "effect/ai/McpSchema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";

import { type ConnectorFetch, describeEgressFailure } from "../ConnectorOutbound.ts";

const SKILLS_EXTENSION_ID = "io.modelcontextprotocol/skills";

/** JSON-RPC methods the pilot may send. Anything else is refused before the network. */
const PILOT_METHODS: ReadonlySet<string> = new Set([
  "server/discover",
  "initialize",
  "notifications/initialized",
  "skills/list",
  "skills/get",
  "resources/read",
]);

/** The extension's per-skill limits; this pilot declines skills above them. */
const MAX_FILES_PER_SKILL = 512;
const MAX_BYTES_PER_SKILL = 16 * 1024 * 1024;
/** Selections allow 64 characters. */
const MAX_ALIAS_LENGTH = 64;

/** Frontmatter fields the Agent Skills format defines and that grant nothing. */
const INERT_FRONTMATTER: ReadonlySet<string> = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
]);

export type PilotProtocol = "2026-07-28" | "2025-11-25";

export interface PilotConnection {
  readonly environmentId: string;
  /** Host-assigned connection id; never the server's self-reported name. */
  readonly connectionId: string;
  /** Host-assigned namespace for aliases: lowercase letters, digits and hyphens. */
  readonly label: string;
  readonly url: string;
  /** The account the connection is authorized as; `anonymous` when no credential is sent. */
  readonly authorization: string;
}

export class SkillsPilotError extends Schema.TaggedError<SkillsPilotError>()("SkillsPilotError", {
  reason: Schema.Literals([
    "auth-required",
    "refused",
    "unreachable",
    "not-served",
    "invalid",
    "ineligible",
    "unknown-skill",
    "declined",
    "not-loaded",
  ]),
  message: Schema.String,
  /** `resource_metadata` from a 401's `WWW-Authenticate`, when the server sent one. */
  resourceMetadata: Schema.optional(Schema.String),
}) {}

/** Thrown inside `fetch` by the read-only guard. */
export class PilotRequestRefused extends Schema.TaggedError<PilotRequestRefused>()(
  "PilotRequestRefused",
  { message: Schema.String },
) {}

const refused = (message: string) => new PilotRequestRefused({ message });
const isPilotRequestRefused = Schema.is(PilotRequestRefused);

export interface PilotMeter {
  readonly requests: Record<string, number>;
  requestBytes: number;
  responseBytes: number;
}

export const makeMeter = (): PilotMeter => ({ requests: {}, requestBytes: 0, responseBytes: 0 });

const bodyText = (body: RequestInit["body"]): string | undefined => {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body));
  return undefined;
};

/** The JSON-RPC method of a single message, `""` for an error reply, or why it is refused. */
const classify = (text: string | undefined): { method: string } | { refused: string } => {
  if (text === undefined) return { refused: "the request body is not text" };
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return { refused: "the request body is not JSON" };
  }
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return { refused: "only single JSON-RPC messages are sent" };
  }
  if ("method" in message) {
    const method = (message as { readonly method: unknown }).method;
    return typeof method === "string" && PILOT_METHODS.has(method)
      ? { method }
      : { refused: `the method ${String(method)} is not read-only skill access` };
  }
  // The client declines a server's own request with an error reply; nothing else goes out.
  return "error" in message ? { method: "" } : { refused: "only error replies are sent" };
};

/**
 * Wraps a connector fetch so only read-only skill traffic leaves the host, without credentials,
 * and counts requests and bytes into `meter`.
 */
export const readOnlySkillsFetch =
  (fetch: ConnectorFetch, meter: PilotMeter): ConnectorFetch =>
  async (url, init) => {
    if ((init?.method ?? "GET").toUpperCase() !== "POST") {
      throw refused("The skills pilot sends only POST requests.");
    }
    const headers = new Headers(init?.headers);
    if (headers.has("authorization") || headers.has("cookie")) {
      throw refused("The skills pilot sends no credentials.");
    }
    const text = bodyText(init?.body);
    const kind = classify(text);
    if ("refused" in kind) throw refused(`Refused: ${kind.refused}.`);
    const key = kind.method === "" ? "(error reply)" : kind.method;
    meter.requests[key] = (meter.requests[key] ?? 0) + 1;
    meter.requestBytes += new TextEncoder().encode(text ?? "").byteLength;
    const response = await fetch(url, init);
    if (response.body === null) return response;
    const counted = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          meter.responseBytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(counted, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

/** The identity of one served skill: never the URI alone, never the readable name. */
export const skillKey = (connection: PilotConnection, uri: string): string =>
  JSON.stringify([
    connection.environmentId,
    connection.connectionId,
    connection.authorization,
    uri,
  ]);

export interface PilotSkill {
  readonly alias: string;
  readonly name: string;
  readonly description: string;
  readonly uri: string;
  readonly key: string;
  readonly files: number | "dynamic";
  readonly bytes: number | undefined;
  /** Why the pilot will not load it; absent when it can. */
  readonly declined?: "dynamic" | "too-many-files" | "too-large";
}

export interface PilotCatalog {
  readonly skills: ReadonlyArray<PilotSkill>;
  /** Entries the server listed that break the extension's rules, left out. */
  readonly invalid: number;
}

export interface LoadedSkill {
  readonly alias: string;
  readonly key: string;
  readonly origin: {
    readonly connectionId: string;
    readonly label: string;
    readonly host: string;
  };
  readonly uri: string;
  readonly digest: string | undefined;
  readonly size: number;
  readonly text: string;
  /** Frontmatter fields present but not honored (for example `allowed-tools`). */
  readonly notHonored: ReadonlyArray<string>;
  /** Supporting files listed in the held manifest, relative to the skill root. */
  readonly files: ReadonlyArray<string>;
  /** Whether the verified bytes came from this session's memory rather than the server. */
  readonly cached: boolean;
}

export interface SkillFile {
  readonly uri: string;
  readonly key: string;
  readonly size: number;
  readonly mimeType: string | undefined;
  readonly text: string | undefined;
  readonly cached: boolean;
}

export interface PilotSession {
  readonly connection: PilotConnection;
  readonly server: {
    readonly name: string | undefined;
    readonly version: string | undefined;
    readonly protocolVersion: string;
    readonly servesSkills: boolean;
    readonly directoryRead: boolean;
  };
  readonly meter: PilotMeter;
  /** Every advertised skill, every page; held for the session. */
  readonly catalog: () => Effect.Effect<PilotCatalog, SkillsPilotError>;
  /** A page of the whole catalog in listing order; never a top-k selection. */
  readonly browse: (page: { readonly offset: number; readonly limit: number }) => Effect.Effect<
    {
      readonly skills: ReadonlyArray<PilotSkill>;
      readonly total: number;
      readonly nextOffset: number | undefined;
    },
    SkillsPilotError
  >;
  readonly load: (alias: string) => Effect.Effect<LoadedSkill, SkillsPilotError>;
  /** A file of a loaded skill, by path relative to its root. */
  readonly readFile: (alias: string, path: string) => Effect.Effect<SkillFile, SkillsPilotError>;
}

const skillRoot = (uri: string) => uri.slice(0, -"/SKILL.md".length);

/** The `/`-separated skill path of a `SKILL.md` URI, without scheme. */
const skillPath = (uri: string): ReadonlyArray<string> => {
  const root = skillRoot(uri);
  const schemeEnd = root.indexOf("://");
  return root.slice(schemeEnd + 3).split("/");
};

const shortHash = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("hex").slice(0, 8);

/**
 * Readable aliases for a listing: `<label>:<name>`, or on a name collision the shortest path
 * suffix that tells the colliding entries apart. Past 64 characters, or when paths cannot tell
 * them apart (two schemes), the name plus a short hash of the URI.
 */
export const assignAliases = (
  label: string,
  uris: ReadonlyArray<{ readonly uri: string; readonly name: string }>,
): ReadonlyArray<string> => {
  const byName = new Map<string, Array<number>>();
  uris.forEach((entry, index) => {
    const group = byName.get(entry.name) ?? [];
    group.push(index);
    byName.set(entry.name, group);
  });
  const aliases = Array.from<string>({ length: uris.length });
  // `<label>:` + name + `~` + 8 hex characters, the name cut to fit.
  const room = MAX_ALIAS_LENGTH - label.length - 10;
  const fallback = (index: number) =>
    `${label}:${uris[index]!.name.slice(0, room)}~${shortHash(uris[index]!.uri)}`;
  for (const [name, group] of byName) {
    if (group.length === 1) {
      const alias = `${label}:${name}`;
      aliases[group[0]!] = alias.length <= MAX_ALIAS_LENGTH ? alias : fallback(group[0]!);
      continue;
    }
    const paths = group.map((index) => skillPath(uris[index]!.uri));
    const longest = Math.max(...paths.map((path) => path.length));
    let assigned = false;
    for (let depth = 2; depth <= longest && !assigned; depth += 1) {
      const suffixes = paths.map((path) => path.slice(-depth).join("/"));
      if (new Set(suffixes).size !== suffixes.length) continue;
      group.forEach((index, position) => {
        const alias = `${label}:${suffixes[position]}`;
        aliases[index] = alias.length <= MAX_ALIAS_LENGTH ? alias : fallback(index);
      });
      assigned = true;
    }
    if (!assigned) for (const index of group) aliases[index] = fallback(index);
  }
  return aliases;
};

const declinedFor = (skill: McpSchema.Skill): PilotSkill["declined"] => {
  if (skill.resources === "dynamic") return "dynamic";
  if (skill.resources.length > MAX_FILES_PER_SKILL) return "too-many-files";
  const total = skill.resources.reduce((sum, file) => sum + file.size, 0);
  return total > MAX_BYTES_PER_SKILL ? "too-large" : undefined;
};

/** `resource_metadata="…"` from a `WWW-Authenticate` header. */
const resourceMetadataOf = (header: string | undefined) =>
  header === undefined ? undefined : /resource_metadata="([^"]+)"/.exec(header)?.[1];

/** The first error in `error`'s cause chain that the guard or the egress checks raised. */
const egressCause = (error: unknown): unknown => {
  for (let current = error, depth = 0; current !== undefined && depth < 8; depth += 1) {
    if (isPilotRequestRefused(current)) return current;
    if (
      typeof current === "object" &&
      current !== null &&
      (current as { readonly _tag?: unknown })._tag === "ConnectorEgressRejected"
    ) {
      return current;
    }
    current = (current as { readonly cause?: unknown } | null)?.cause;
  }
  return undefined;
};

const toPilotError = (error: McpClientError.McpClientError): SkillsPilotError => {
  const reason = error.reason;
  switch (reason._tag) {
    case "HttpError": {
      if (reason.status === 401 || reason.status === 403) {
        const resourceMetadata = resourceMetadataOf(reason.wwwAuthenticate);
        return new SkillsPilotError({
          reason: "auth-required",
          message: `The server needs sign-in (HTTP ${reason.status}).`,
          ...(resourceMetadata === undefined ? {} : { resourceMetadata }),
        });
      }
      return new SkillsPilotError({ reason: "unreachable", message: reason.message });
    }
    case "TransportError": {
      const cause = egressCause(reason.cause);
      if (isPilotRequestRefused(cause)) {
        return new SkillsPilotError({ reason: "refused", message: cause.message });
      }
      return new SkillsPilotError({
        reason: "unreachable",
        message: describeEgressFailure(cause ?? reason.cause),
      });
    }
    case "ValidationError":
    case "ProtocolError":
      return new SkillsPilotError({ reason: "invalid", message: reason.message });
    case "UnsupportedError":
      return new SkillsPilotError({ reason: "not-served", message: reason.message });
    default:
      return new SkillsPilotError({ reason: "unreachable", message: reason.message });
  }
};

const mapClientError = Effect.mapError(toPilotError);

const isDigestMismatch = (error: SkillsPilotError) =>
  error.reason === "invalid" && error.message.includes("does not match the digest and size");

/** A relative path inside a skill: no empty, `.` or `..` segment, no leading `/`. */
const safeRelative = (path: string) =>
  path !== "" &&
  !path.startsWith("/") &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

const contentOf = (result: McpSchema.ReadResourceResult) => {
  const content = result.contents[0]!;
  if ("text" in content) {
    return {
      text: content.text,
      size: new TextEncoder().encode(content.text).byteLength,
      mimeType: content.mimeType,
    };
  }
  return { text: undefined, size: content.blob.byteLength, mimeType: content.mimeType };
};

interface Held {
  /** Replaced only by a fresh `skills/get` after a stale digest. */
  entry: McpSchema.Skill;
  readonly skill: PilotSkill;
  loaded: boolean;
}

/**
 * Connects to one connector for skills only. The scope owns the connection; closing it ends the
 * session and drops everything held in memory.
 */
export const openConnectorSkills = Effect.fn("SkillsPilot.open")(function* (options: {
  readonly connection: PilotConnection;
  /** An egress-bound fetch, normally `controlFetch(policy)`; wrapped read-only here. */
  readonly fetch: ConnectorFetch;
  readonly protocol?: PilotProtocol | undefined;
  /** Rechecked on every list, load and read; `false` drops what the session holds. */
  readonly eligible?: Effect.Effect<boolean> | undefined;
  readonly timeoutMs?: number | undefined;
}): Effect.fn.Return<PilotSession, SkillsPilotError, Scope.Scope> {
  const { connection } = options;
  const meter = makeMeter();
  const guarded = readOnlySkillsFetch(options.fetch, meter);
  const protocol =
    options.protocol === "2025-11-25" ? McpProtocol.v2025_11_25 : McpProtocol.v2026_07_28;
  const client = yield* McpClient.make({
    name: "Scient",
    version: "skills-pilot",
    extensions: { skills: true },
    ...(options.timeoutMs === undefined ? {} : { timeout: `${options.timeoutMs} millis` }),
  }).pipe(
    Effect.provideServiceEffect(
      McpClient.Transport,
      McpClient.http({ url: connection.url, protocol }),
    ),
    Effect.provideService(HttpClient.HttpClient, yield* clientWith(guarded)),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    mapClientError,
  );
  const settings = client.capabilities.extensions?.[SKILLS_EXTENSION_ID];
  const servesSkills =
    typeof settings === "object" &&
    settings !== null &&
    client.capabilities.resources !== undefined;
  const directoryRead =
    servesSkills && (settings as { readonly directoryRead?: unknown }).directoryRead === true;

  const held = new Map<string, Held>();
  const byKey = new Map<string, string>();
  const verified = new Map<
    string,
    { readonly digest: string; readonly result: McpSchema.ReadResourceResult }
  >();
  let catalogCache: PilotCatalog | undefined;

  const checkEligible = Effect.gen(function* () {
    const ok = options.eligible === undefined ? true : yield* options.eligible;
    if (ok) return;
    held.clear();
    byKey.clear();
    verified.clear();
    catalogCache = undefined;
    return yield* new SkillsPilotError({
      reason: "ineligible",
      message: "The connection is no longer eligible for skills.",
    });
  });

  const catalog = Effect.fn("SkillsPilot.catalog")(function* () {
    yield* checkEligible;
    if (catalogCache !== undefined) return catalogCache;
    if (!servesSkills) {
      return yield* new SkillsPilotError({
        reason: "not-served",
        message: "The server does not declare the MCP Skills extension.",
      });
    }
    let invalid = 0;
    const entries = yield* client
      .listSkills({ onInvalidSkill: () => Effect.sync(() => void (invalid += 1)) })
      .pipe(mapClientError);
    const aliases = assignAliases(
      connection.label,
      entries.map((entry) => ({ uri: entry.uri, name: entry.frontmatter.name })),
    );
    held.clear();
    byKey.clear();
    const skills = entries.map((entry, index): PilotSkill => {
      const declined = declinedFor(entry);
      const skill: PilotSkill = {
        alias: aliases[index]!,
        name: entry.frontmatter.name,
        description: entry.frontmatter.description,
        uri: entry.uri,
        key: skillKey(connection, entry.uri),
        files: entry.resources === "dynamic" ? "dynamic" : entry.resources.length,
        bytes:
          entry.resources === "dynamic"
            ? undefined
            : entry.resources.reduce((sum, file) => sum + file.size, 0),
        ...(declined === undefined ? {} : { declined }),
      };
      held.set(skill.alias, { entry, skill, loaded: false });
      byKey.set(skill.key, skill.alias);
      return skill;
    });
    catalogCache = { skills, invalid };
    return catalogCache;
  });

  const browse = (page: { readonly offset: number; readonly limit: number }) =>
    Effect.map(catalog(), ({ skills }) => {
      const offset = Math.max(0, Math.floor(page.offset));
      const limit = Math.max(1, Math.floor(page.limit));
      const slice = skills.slice(offset, offset + limit);
      const next = offset + slice.length;
      return {
        skills: slice,
        total: skills.length,
        nextOffset: next < skills.length ? next : undefined,
      };
    });

  const resolve = Effect.fn("SkillsPilot.resolve")(function* (alias: string) {
    yield* catalog();
    const entry = held.get(alias);
    if (entry === undefined) {
      return yield* new SkillsPilotError({
        reason: "unknown-skill",
        message: `No skill ${alias} on this connection.`,
      });
    }
    if (entry.skill.declined !== undefined) {
      return yield* new SkillsPilotError({
        reason: "declined",
        message: `The pilot does not load ${alias}: ${entry.skill.declined}.`,
      });
    }
    return entry;
  });

  const digestOf = (entry: McpSchema.Skill, uri: string) =>
    entry.resources === "dynamic"
      ? undefined
      : entry.resources.find((file) => file.uri === uri)?.digest;

  /** A verified read against the held entry; on a stale digest, refresh the entry once. */
  const verifiedRead = Effect.fn("SkillsPilot.verifiedRead")(function* (state: Held, uri: string) {
    const key = skillKey(connection, uri);
    const digest = digestOf(state.entry, uri);
    const hit = verified.get(key);
    if (hit !== undefined && digest !== undefined && hit.digest === digest) {
      return { result: hit.result, cached: true, digest };
    }
    const read = (entry: McpSchema.Skill) =>
      client.readSkillResource({ skill: entry, uri }).pipe(mapClientError);
    const result = yield* read(state.entry).pipe(
      Effect.catchIf(isDigestMismatch, () =>
        Effect.gen(function* () {
          const fresh = yield* client.getSkill({ uri: state.entry.uri }).pipe(mapClientError);
          state.entry = fresh;
          return yield* read(fresh);
        }),
      ),
    );
    const current = digestOf(state.entry, uri);
    if (current !== undefined) verified.set(key, { digest: current, result });
    return { result, cached: false, digest: current };
  });

  const load = Effect.fn("SkillsPilot.load")(function* (alias: string) {
    const state = yield* resolve(alias);
    const { result, cached, digest } = yield* verifiedRead(state, state.entry.uri);
    state.loaded = true;
    const content = contentOf(result);
    const root = skillRoot(state.entry.uri);
    const files =
      state.entry.resources === "dynamic"
        ? []
        : state.entry.resources
            .filter((file) => file.uri !== state.entry.uri)
            .map((file) => file.uri.slice(root.length + 1));
    return {
      alias,
      key: state.skill.key,
      origin: {
        connectionId: connection.connectionId,
        label: connection.label,
        host: new URL(connection.url).host,
      },
      uri: state.entry.uri,
      digest,
      size: content.size,
      text: content.text ?? "",
      notHonored: Object.keys(state.entry.frontmatter).filter(
        (field) => !INERT_FRONTMATTER.has(field),
      ),
      files,
      cached,
    } satisfies LoadedSkill;
  });

  const readFile = Effect.fn("SkillsPilot.readFile")(function* (alias: string, path: string) {
    const state = yield* resolve(alias);
    if (!state.loaded) {
      return yield* new SkillsPilotError({
        reason: "not-loaded",
        message: `Load ${alias} before reading its files.`,
      });
    }
    if (!safeRelative(path)) {
      return yield* new SkillsPilotError({
        reason: "invalid",
        message: `${path} is not a path inside the skill.`,
      });
    }
    const uri = `${skillRoot(state.entry.uri)}/${path}`;
    const { result, cached } = yield* verifiedRead(state, uri);
    const content = contentOf(result);
    return {
      uri,
      key: skillKey(connection, uri),
      size: content.size,
      mimeType: content.mimeType,
      text: content.text,
      cached,
    } satisfies SkillFile;
  });

  return {
    connection,
    server: {
      name: client.serverInfo?.name,
      version: client.serverInfo?.version,
      protocolVersion: client.protocolVersion,
      servesSkills,
      directoryRead,
    },
    meter,
    catalog,
    browse,
    load,
    readFile,
  } satisfies PilotSession;
});

/**
 * A fetch-backed HttpClient whose every request goes through `fetch`: the layer merges its
 * construction context, which holds `Fetch`, into each request.
 */
const clientWith = (fetch: ConnectorFetch) =>
  HttpClient.HttpClient.pipe(
    Effect.provide(
      FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch as typeof globalThis.fetch)),
      ),
    ),
  );

/** Milliseconds `effect` took, with its result. */
export const timed = Effect.fn("SkillsPilot.timed")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  const started = yield* Clock.currentTimeMillis;
  const value = yield* effect;
  return { value, ms: (yield* Clock.currentTimeMillis) - started };
});
