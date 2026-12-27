// oxlint-disable effecttsgo/node-builtin-import -- Owner-only files and keyed launch fingerprints.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { credentialSet, redactJsonText, type CredentialSet } from "./ConnectorRedaction.ts";
import { keyArgument, looksLikeKey } from "./LocalConnectorImport.ts";
import type { LocalStart } from "./LocalConnectorProcesses.ts";

type Message = Readonly<Record<string, unknown>>;
interface LocalCatalog {
  readonly handshake: Message;
  readonly list: Message;
}

const object = (value: unknown): value is Message =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// An unknown capability may require server messages even before the first call.
export const toolsOnly = (result: unknown): result is Message =>
  object(result) &&
  typeof result.protocolVersion === "string" &&
  object(result.serverInfo) &&
  typeof result.serverInfo.name === "string" &&
  typeof result.serverInfo.version === "string" &&
  object(result.capabilities) &&
  object(result.capabilities.tools) &&
  Object.keys(result.capabilities).every((key) => key === "tools");

const complete = (result: unknown): result is Message =>
  object(result) &&
  !("nextCursor" in result) &&
  Array.isArray(result.tools) &&
  result.tools.length > 0 &&
  result.tools.every(
    (tool: unknown) =>
      object(tool) &&
      typeof tool.name === "string" &&
      tool.name.length > 0 &&
      object(tool.inputSchema) &&
      tool.inputSchema.type === "object",
  );

const expires = (time: number, { handshake, list }: LocalCatalog) =>
  time +
  Math.min(
    4 * 60 * 60_000,
    ...[handshake.ttlMs, list.ttlMs].filter((hint): hint is number => typeof hint === "number"),
  );

const catalogDigest = (value: unknown) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Tells one tool list from another, whatever order a program lists its tools in. */
export const toolsDigest = (list: Message | undefined) =>
  catalogDigest([
    Array.isArray(list?.tools)
      ? list.tools.map((tool: unknown) => JSON.stringify(tool)).toSorted()
      : list?.tools,
    list?.nextCursor !== undefined,
  ]);

/**
 * Leaves of a file that can no longer be served only the digest of its tools, enough to tell a
 * later list from them. It stays until a list is saved over it or the connector is cleared, so a
 * start that fails in between does not lose it.
 */
const keepToolsDigest = async (file: string, raw: unknown) => {
  const tools = !object(raw)
    ? undefined
    : complete(raw.list)
      ? toolsDigest(raw.list)
      : raw.staleTools;
  if (typeof tools === "string") {
    const written = await NodeFSP.writeFile(file, JSON.stringify({ staleTools: tools })).then(
      () => true,
      () => false,
    );
    if (written) return tools;
  }
  await NodeFSP.rm(file, { force: true });
  return undefined;
};

// Check decoded JSON (including keys and encoded forms), with the same live credentials as
// the proxy. Inherited keys and credentials embedded in a command are also unsafe on disk.
const safe = (catalog: LocalCatalog, credentials: CredentialSet, extra: readonly string[]) => {
  try {
    const text = JSON.stringify(catalog);
    return redactJsonText(text, credentialSet([...credentials.secrets, ...extra])) === text;
  } catch {
    return false;
  }
};

export interface CatalogEntry {
  readonly file: string;
  /** The tools last remembered here, when they can no longer be served as they are. */
  readonly staleTools: string | undefined;
  readonly saved: LocalCatalog | undefined;
  readonly current: () => boolean;
  readonly save: (
    handshake: unknown,
    list: unknown,
    credentials: CredentialSet,
  ) => Effect.Effect<void>;
  readonly forget: Effect.Effect<void>;
}

/** One host owns the state directory. Readers and atomic replacements share its lock. A stale
 * writer cannot undo a change notice, removal or a newer session's different answer. */
export const makeLocalCatalogs = (stateDir: string, secretsDir: string) => {
  const root = NodePath.join(stateDir, "connector-catalogs");
  const keyFile = NodePath.join(secretsDir, "connector-catalog.key");
  const lock = Semaphore.makeUnsafe(1);
  const revisions = new Map<string, symbol>();
  let key: Buffer | undefined;
  const serialized = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: () => "catalog unavailable" as const }).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.uninterruptible,
      lock.withPermits(1),
    );

  const clear = (id: string, keep?: string) =>
    serialized(async () => {
      const directory = NodePath.join(root, id);
      for (const file of revisions.keys()) {
        if (NodePath.dirname(file) === directory && file !== keep) revisions.delete(file);
      }
      if (!keep) return NodeFSP.rm(directory, { recursive: true, force: true });
      for (const name of await NodeFSP.readdir(directory)) {
        const file = NodePath.join(directory, name);
        if (file !== keep) await NodeFSP.rm(file, { force: true });
      }
    }).pipe(Effect.asVoid);

  /**
   * After a program stopped or could not start: nothing remembered of it is served again, but the
   * digest of each list stays on disk, so a later start can still tell (`staleTools`) whether the
   * tools changed.
   */
  const expire = (id: string) =>
    serialized(async () => {
      const directory = NodePath.join(root, id);
      for (const file of revisions.keys()) {
        if (NodePath.dirname(file) === directory) revisions.delete(file);
      }
      for (const name of await NodeFSP.readdir(directory)) {
        const file = NodePath.join(directory, name);
        const raw: unknown = await NodeFSP.readFile(file, "utf8")
          .then(JSON.parse)
          .catch(() => undefined);
        await keepToolsDigest(file, raw);
      }
    }).pipe(Effect.asVoid);

  const open = Effect.fn("LocalCatalogs.open")(function* (
    id: string,
    initialize: Message,
    prepared: LocalStart,
  ) {
    const { launch, catalogInputs } = prepared;
    const params = initialize.params;
    if (
      catalogInputs === undefined ||
      !object(params) ||
      !object(params.capabilities) ||
      typeof params.protocolVersion !== "string" ||
      prepared.startWithEveryChat ||
      prepared.setupAnswerer ||
      prepared.waitingForSignIn ||
      keyArgument(launch.args) ||
      launch.args.some((arg) => /^--?header(?:=|$)|[a-z][\w+.-]*:\/\/[^/]*@/i.test(arg))
    )
      return;
    const environment = Object.entries(launch.environment).filter(
      ([name, value]) =>
        looksLikeKey(name) ||
        /(?:AUTHORIZATION|DSN|DATABASE_URL|CONNECTION_STRING)$/i.test(name) ||
        /^[a-z][\w+.-]*:\/\/[^/]*@/i.test(value),
    );
    const extra = environment.map(([, value]) => value);
    const clock = yield* Clock.Clock;
    const now = () => clock.currentTimeMillisUnsafe();
    return yield* serialized(async (): Promise<CatalogEntry> => {
      if (!key) {
        await NodeFSP.mkdir(secretsDir, { recursive: true, mode: 0o700 });
        await NodeFSP.writeFile(keyFile, NodeCrypto.randomBytes(32), {
          flag: "wx",
          mode: 0o600,
        }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        });
        key = await NodeFSP.readFile(keyFile);
      }
      const directory = NodePath.join(root, id);
      const file = NodePath.join(
        directory,
        catalogDigest([launch.cwd, params.protocolVersion, params.capabilities]) + ".json",
      );
      const fingerprint = NodeCrypto.createHmac("sha256", key)
        .update(
          JSON.stringify([
            1,
            id,
            launch.cwd,
            launch.executable,
            launch.args,
            catalogInputs,
            environment,
            prepared.credentials.secrets,
          ]),
        )
        .digest("hex");
      let version = revisions.get(file) ?? Symbol();
      revisions.set(file, version);
      const current = () => revisions.get(file) === version;
      const advance = () => {
        version = Symbol();
        revisions.set(file, version);
      };
      const discard = async () => {
        advance();
        await NodeFSP.rm(file, { force: true });
      };
      const text = await NodeFSP.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      let saved: LocalCatalog | undefined;
      let staleTools: string | undefined;
      let digest: string | undefined;
      let validUntil = 0;
      if (text !== undefined) {
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          // An interrupted or unreadable cache is always a miss.
        }
        if (
          object(raw) &&
          raw.fingerprint === fingerprint &&
          typeof raw.time === "number" &&
          toolsOnly(raw.handshake) &&
          complete(raw.list)
        ) {
          const catalog = { handshake: raw.handshake, list: raw.list };
          if (
            raw.time <= now() &&
            expires(raw.time, catalog) > now() &&
            safe(catalog, prepared.liveCredentials?.() ?? prepared.credentials, extra)
          ) {
            validUntil = expires(raw.time, catalog);
            saved = catalog;
            digest = catalogDigest(saved);
          }
        }
        if (!saved) {
          advance();
          staleTools = await keepToolsDigest(file, raw);
        }
      }
      return {
        file,
        staleTools,
        saved,
        current: () => current() && (!saved || now() < validUntil),
        forget: serialized(async () => {
          if (current()) await discard();
        }).pipe(Effect.asVoid),
        save: (handshake, list, credentials) =>
          serialized(async () => {
            if (!current()) return;
            if (!toolsOnly(handshake) || !complete(list)) return discard();
            const catalog = { handshake, list };
            const time = now();
            if (!safe(catalog, credentials, extra) || expires(time, catalog) <= time)
              return discard();
            const next = catalogDigest(catalog);
            if (digest !== next) advance();
            digest = next;
            const temp = file + "." + NodeCrypto.randomUUID();
            try {
              await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
              await NodeFSP.writeFile(temp, JSON.stringify({ fingerprint, time, ...catalog }), {
                flag: "wx",
                mode: 0o600,
              });
              await NodeFSP.rename(temp, file);
            } catch {
              await discard();
              await NodeFSP.rm(temp, { force: true });
            }
          }).pipe(Effect.asVoid),
      };
    });
  });
  return { open, clear, expire };
};
