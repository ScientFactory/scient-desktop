// oxlint-disable effecttsgo/node-builtin-import -- Owns a small state file beside the server browser's other files.
import { BrowserProfileId, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { NonNegativeInt, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { ServerBrowserOperationError } from "../../preview/ServerBrowserPage.ts";

/**
 * The server store a job's signed-in browsing uses when no desktop window draws it: a server Chromium
 * profile's folder, by its generation and the id stamped in that folder. Electron's partitions are a
 * different store under the same profile id, present only while a window is.
 */
export const PersistentBrowserBinding = Schema.Struct({
  engine: Schema.Literal("server"),
  profileId: BrowserProfileId,
  generation: NonNegativeInt,
  storeId: TrimmedNonEmptyString,
});
export type PersistentBrowserBinding = typeof PersistentBrowserBinding.Type;

export const sameBinding = (
  left: PersistentBrowserBinding | undefined,
  right: PersistentBrowserBinding,
) =>
  left !== undefined &&
  left.engine === right.engine &&
  left.profileId === right.profileId &&
  left.generation === right.generation &&
  left.storeId === right.storeId;

export type PersistentBindingRefusal =
  | "invalidKey"
  | "notReady"
  | "unsupported"
  | "cleared"
  | "quarantined"
  | "profileMismatch"
  | "otherStore"
  | "unsaved";

const refusalMessage = (reason: PersistentBindingRefusal, profileId: string | undefined) => {
  const profile =
    profileId === undefined ? "the browser profile" : `browser profile "${profileId}"`;
  switch (reason) {
    case "invalidKey":
      return "This browser request names its persistent task store in a form Scient does not accept.";
    case "notReady":
      return "Scient has not loaded its browser profiles yet, so this task's signed-in profile can't be checked. Try again in a moment.";
    case "unsupported":
      return "This task needs a persistent signed-in browser profile, and a private or unprofiled tab keeps nothing. Name a persistent profile.";
    case "cleared":
      return `The data in ${profile} changed since this task first used it. Start a new request.`;
    case "quarantined":
      return `${profile[0]!.toUpperCase()}${profile.slice(1)} is unavailable until the server restarts.`;
    case "profileMismatch":
      return `This task already uses ${profile} and can't switch to another profile.`;
    case "otherStore":
      return `This tab isn't one this task opened in ${profile}. Omit tabId to open its own tab.`;
    case "unsaved":
      return "Scient couldn't record which browser profile this task uses, so it opened nothing. Try again.";
  }
};

/** A refusal agents read, with a fixed reason for analytics; never a fallback to another store. */
export const persistentBindingRefused = (
  reason: PersistentBindingRefusal,
  profileId?: string,
  cause?: unknown,
) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: refusalMessage(reason, profileId),
    detail: { failureClass: "persistent_binding", reason },
    ...(cause === undefined ? {} : { cause }),
  });

const KEY_FIELD = "scientPersistentKey";
const MAX_KEY_LENGTH = 1024;

/**
 * The server-computed key a caller put on an automation request's input, if any. Only the server
 * adds it (task, environment and profile); it is not authority, so grants are the caller's to check.
 */
export const persistentKeyOf = (input: unknown): string | undefined => {
  if (typeof input !== "object" || input === null || !(KEY_FIELD in input)) return undefined;
  const key = (input as Record<string, unknown>)[KEY_FIELD];
  if (key === undefined) return undefined;
  if (typeof key !== "string" || key.length === 0 || key.length > MAX_KEY_LENGTH)
    throw persistentBindingRefused("invalidKey");
  return key;
};

/** Whether this profile can hold a binding at all: a private profile keeps nothing. */
export const bindableProfile = (profileId: string | undefined): profileId is string =>
  profileId !== undefined && profileId !== INCOGNITO_BROWSER_PROFILE_ID;

const Entry = Schema.Struct({
  key: TrimmedNonEmptyString,
  binding: PersistentBrowserBinding,
  usedAt: NonNegativeInt,
});
const StoreFile = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), entries: Schema.Array(Entry) }),
);
const decodeStoreFile = Schema.decodeUnknownSync(StoreFile);
const encodeStoreFile = Schema.encodeSync(StoreFile);
type Entry = typeof Entry.Type;

const DAY_MS = 24 * 60 * 60 * 1000;

interface StoreOptions {
  /** Keep the least recent jobs only while room remains. */
  readonly maxEntries?: number;
  /** Keys unused this long are forgotten, like a session cookie Scient keeps (90 days). */
  readonly maxAgeMs?: number;
  readonly now?: () => number;
  readonly onUnreadable?: () => void;
}

/**
 * Which store each persistent task key was bound to, kept across restarts in one file. The first
 * use of a key records the binding before anything opens; later uses get that binding back to check.
 * Keys are kept hashed: the file holds no thread, project or account name.
 */
export class PersistentBindingStore {
  private readonly filePath: string;
  private readonly maxEntries: number;
  private readonly maxAgeMs: number;
  private readonly now: () => number;
  private readonly onUnreadable: StoreOptions["onUnreadable"];
  private entries: Promise<Map<string, Entry>> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(filePath: string, options: StoreOptions = {}) {
    this.filePath = filePath;
    this.maxEntries = options.maxEntries ?? 256;
    this.maxAgeMs = options.maxAgeMs ?? 90 * DAY_MS;
    this.now = options.now ?? Date.now;
    this.onUnreadable = options.onUnreadable;
  }

  /**
   * The binding recorded under `key`; on the key's first use, the one `create` gives, saved first.
   * Runs one key at a time, so two first uses of a key can't bind it to different stores.
   */
  bind(
    key: string,
    create: () => Promise<PersistentBrowserBinding>,
  ): Promise<PersistentBrowserBinding> {
    const run = this.queue.then(() => this.bindNow(key, create));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async bindNow(key: string, create: () => Promise<PersistentBrowserBinding>) {
    const entries = await this.load();
    const hashed = NodeCrypto.createHash("sha256").update(key).digest("hex");
    const now = this.now();
    const found = entries.get(hashed);
    if (found && now - found.usedAt <= this.maxAgeMs) {
      // A daily touch keeps an active task's key without a write per tab.
      if (now - found.usedAt > DAY_MS) {
        const next = new Map(entries).set(hashed, { ...found, usedAt: now });
        await this.save(next).then(
          () => (this.entries = Promise.resolve(next)),
          () => undefined,
        );
      }
      return found.binding;
    }
    const binding = await create();
    const next = new Map(entries).set(hashed, { key: hashed, binding, usedAt: now });
    await this.save(next).catch((cause) => {
      throw persistentBindingRefused("unsaved", binding.profileId, cause);
    });
    this.entries = Promise.resolve(next);
    return binding;
  }

  private load() {
    this.entries ??= NodeFSP.readFile(this.filePath, "utf8").then(
      (contents) => {
        try {
          return new Map(decodeStoreFile(contents).entries.map((entry) => [entry.key, entry]));
        } catch (cause) {
          // A lost binding must not let an existing task silently choose a different store.
          this.entries = undefined;
          this.onUnreadable?.();
          throw persistentBindingRefused("notReady", undefined, cause);
        }
      },
      (cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return new Map<string, Entry>();
        this.entries = undefined;
        throw persistentBindingRefused("notReady", undefined, cause);
      },
    );
    return this.entries;
  }

  /** Writes `entries`, first dropping from it the keys past their age or over the limit. */
  private async save(entries: Map<string, Entry>) {
    const now = this.now();
    // The newest addition must survive even if the clock didn't advance between two writes.
    const kept = [...entries.values()]
      .filter((entry) => now - entry.usedAt <= this.maxAgeMs)
      .toReversed()
      .sort((left, right) => right.usedAt - left.usedAt)
      .slice(0, this.maxEntries);
    const keptKeys = new Set(kept.map((entry) => entry.key));
    for (const key of entries.keys()) if (!keptKeys.has(key)) entries.delete(key);
    const directory = NodePath.dirname(this.filePath);
    await NodeFSP.mkdir(directory, { recursive: true });
    const temporary = `${this.filePath}.${NodeCrypto.randomUUID()}.tmp`;
    try {
      const file = await NodeFSP.open(temporary, "w", 0o600);
      try {
        await file.writeFile(encodeStoreFile({ version: 1, entries: kept }));
        await file.sync();
      } finally {
        await file.close();
      }
      await NodeFSP.rename(temporary, this.filePath);
    } catch (cause) {
      await NodeFSP.rm(temporary, { force: true }).catch(() => undefined);
      throw cause;
    }
  }
}
