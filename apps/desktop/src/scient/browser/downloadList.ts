// oxlint-disable effecttsgo/node-builtin-import -- Electron's download events are synchronous, and identity needs a bigint stat FileSystem lacks.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type {
  BrowserDownload,
  BrowserDownloadsReply,
  BrowserDownloadsRequest,
} from "@t3tools/contracts/scient/browserDownloads";
import type { DownloadItem } from "electron";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { opensFromDownloads, previewsFromDownloads } from "./downloadOpenPolicy.ts";

const MAX_FINISHED = 100;
const PROGRESS_INTERVAL_MS = 250;

const SavedRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  // A row written while its file was arriving belongs to a run that has ended.
  state: Schema.Literals(["active", "saved", "cancelled", "failed", "unsaved", "stopped"]),
  receivedBytes: Schema.Finite,
  totalBytes: Schema.NullOr(Schema.Finite),
  startedAt: Schema.Finite,
  endedAt: Schema.NullOr(Schema.Finite),
  path: Schema.NullOr(Schema.String),
  identity: Schema.NullOr(Schema.String),
  problem: Schema.NullOr(Schema.Literals(["space", "access"])),
  seen: Schema.Boolean,
});
type SavedRow = typeof SavedRow.Type;
const decodeRow = Schema.decodeUnknownOption(SavedRow);
const decodeHistory = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      version: Schema.Literal(1),
      lists: Schema.Record(Schema.String, Schema.Array(Schema.Unknown)),
    }),
  ),
);

// The keys resolvePartitionScope makes: an environment id, or this with a generation after a Clear.
const decodeOwnerKey = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Tuple([Schema.String, Schema.String]),
      Schema.Tuple([Schema.String, Schema.String, Schema.Int]),
    ]),
  ),
);

type Item = Pick<
  DownloadItem,
  | "cancel"
  | "canResume"
  | "getCurrentBytesPerSecond"
  | "getFilename"
  | "getReceivedBytes"
  | "getSavePath"
  | "getTotalBytes"
  | "isPaused"
  | "off"
  | "on"
  | "once"
  | "pause"
  | "resume"
>;

type FileAction = "preview" | "apps" | "openWith" | "copyPath" | "open" | "reveal";

interface Row {
  readonly id: string;
  readonly startedAt: number;
  name: string;
  state: BrowserDownload["state"];
  receivedBytes: number;
  totalBytes: number | null;
  endedAt: number | null;
  path: string | null;
  identity: string | null;
  file: BrowserDownload["file"];
  /** Only Ogg video needs a codec check. Recompute on first view after a restart. */
  theora?: boolean;
  problem: BrowserDownload["problem"];
  seen: boolean;
  /** Set until Electron is done with the transfer. */
  item: Item | null;
  cancelled: boolean;
}

/** Whose rows these are. `key` names one generation of one profile in one environment. */
export interface DownloadOwner {
  readonly key: string;
  /** False for Incognito, whose rows never reach the disk. */
  readonly persistent: boolean;
}

/** The profile a key belongs to; the default profile's first generation has only its environment. */
export function ownerKeyProfile(key: string): string | null {
  const scope = decodeOwnerKey(key);
  return Option.isSome(scope) ? (scope.value[1] ?? null) : null;
}

export interface DownloadListOptions {
  /** Where files arrive before they are saved. Anything an earlier run left there is deleted. */
  readonly stagingDirectory: string;
  readonly readHistory: () => string | null;
  readonly writeHistory: (contents: string) => Promise<void>;
  /** Puts an arrived file in the Downloads folder and resolves with where it went. */
  readonly save: (stagedPath: string, fileName: string) => Promise<string>;
  readonly openPath: (path: string) => Promise<string>;
  readonly listApps: (path: string) => Promise<NonNullable<BrowserDownloadsReply["offered"]>>;
  readonly openWith: (
    path: string,
    app: NonNullable<BrowserDownloadsRequest["app"]>,
  ) => Promise<void>;
  readonly copyPath: (path: string) => Promise<void>;
  readonly showInFolder: (path: string) => void;
  readonly openDownloadsFolder: () => Promise<string>;
  /** Told without names or paths, which belong to the person. */
  readonly onProblem: (operation: "history" | "save", code: string) => void;
  readonly now: () => number;
}

const isActive = (row: Row) => row.endedAt === null;

const errorCode = (error: unknown): string => {
  for (let cause = error; typeof cause === "object" && cause !== null;) {
    if ("code" in cause && typeof cause.code === "string") return cause.code;
    cause = "cause" in cause ? cause.cause : null;
  }
  return "UNKNOWN";
};

/** Tells a file from another later put at its path. Editors that save by replacing change it too. */
async function fileIdentity(path: string): Promise<string | null> {
  try {
    const stat = await NodeFSP.stat(path, { bigint: true });
    return stat.isFile() ? `${stat.ino}:${stat.birthtimeNs}` : null;
  } catch {
    return null;
  }
}

// OGV can contain playable VP8 or unsupported Theora. Look for the Theora identification
// packet among the opening stream headers, without reading the entire video.
const needsVideoCheck = (path: string) => /\.ogv$/i.test(path) && previewsFromDownloads(path);

async function hasTheoraHeader(path: string): Promise<boolean> {
  try {
    await using file = await NodeFSP.open(path, "r");
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096));
    const header = buffer.toString("latin1", 0, bytesRead);
    return header.startsWith("OggS") && header.includes("\x80theora");
  } catch {
    // A failed probe should never trigger an external launch.
    return false;
  }
}

const canPreview = (row: Row) =>
  row.path !== null && !row.theora && previewsFromDownloads(row.path);

/** The files people download in Scient Browser on this computer, one list per profile. */
export class DownloadList {
  readonly #options: DownloadListOptions;
  readonly #staging: string;
  readonly #listeners = new Set<() => void>();
  #lists: Map<string, { readonly persistent: boolean; rows: Row[] }> | null = null;
  #progress: NodeJS.Timeout | null = null;
  #unwritten = false;
  #writing: Promise<void> | null = null;

  constructor(options: DownloadListOptions) {
    this.#options = options;
    this.#staging = NodePath.join(options.stagingDirectory, NodeCrypto.randomUUID());
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Deletes the partial files of downloads that an earlier run did not finish. */
  async clearLeftovers(): Promise<void> {
    const own = NodePath.basename(this.#staging);
    const names = await NodeFSP.readdir(this.#options.stagingDirectory).catch(() => []);
    await Promise.all(
      names
        .filter((name) => name !== own)
        .map((name) =>
          NodeFSP.rm(NodePath.join(this.#options.stagingDirectory, name), {
            recursive: true,
            force: true,
          }).catch(() => undefined),
        ),
    );
  }

  /**
   * Lists a person's download. `place` sends it to the staged path and calls `save` once it has
   * arrived, or answers false when Electron will ask the person where to put it.
   */
  start(
    owner: DownloadOwner,
    item: Item,
    place: (
      stagedPath: string,
      save: (stagedPath: string, fileName: string) => Promise<void>,
    ) => boolean,
  ): void {
    const row: Row = {
      id: NodeCrypto.randomUUID(),
      startedAt: this.#options.now(),
      name: item.getFilename(),
      state: "downloading",
      receivedBytes: 0,
      totalBytes: item.getTotalBytes() || null,
      endedAt: null,
      path: null,
      identity: null,
      file: null,
      problem: null,
      seen: false,
      item,
      cancelled: false,
    };
    let stagedPath: string | null = NodePath.join(this.#staging, row.id);
    try {
      NodeFS.mkdirSync(this.#staging, { recursive: true, mode: 0o700 });
    } catch (error) {
      this.#options.onProblem("save", errorCode(error));
    }
    if (!place(stagedPath, (path) => this.#save(owner, row, path))) stagedPath = null;

    let listed = false;
    const list = () => {
      if (listed) return;
      listed = true;
      this.#rows(owner).unshift(row);
      this.#changed(owner);
    };
    // Until the person answers the Save dialog there is no file to list, and there may never be.
    if (stagedPath) list();

    const updated = (_event: unknown, state: "progressing" | "interrupted") => {
      if (!stagedPath && !item.getSavePath()) return;
      list();
      this.#received(row, item);
      const next =
        state === "interrupted" ? "interrupted" : item.isPaused() ? "paused" : "downloading";
      if (row.state === next) return this.#progressed();
      row.state = next;
      this.#notify();
    };
    item.on("updated", updated);
    item.once("done", (_event, state) => {
      item.off("updated", updated);
      row.item = null;
      const chosenPath = stagedPath ? null : item.getSavePath();
      if (!stagedPath && !chosenPath) return;
      list();
      this.#received(row, item);
      if (state === "completed") {
        if (chosenPath) {
          row.name = NodePath.basename(chosenPath);
          void this.#saved(owner, row, chosenPath);
        } else if (isActive(row)) {
          row.state = "saving";
          this.#notify();
        }
        return;
      }
      // Electron leaves a cancelled download's partial file behind.
      if (stagedPath) void NodeFSP.rm(stagedPath, { force: true }).catch(() => undefined);
      // Quitting also ends a download as cancelled, which the person did not ask for.
      this.#end(
        owner,
        row,
        state === "interrupted" ? "failed" : row.cancelled ? "cancelled" : "stopped",
      );
    });
  }

  /** Answers a window about one profile. Unknown or outdated rows do nothing. */
  async request(
    owner: DownloadOwner,
    { action, id, app }: Pick<BrowserDownloadsRequest, "action" | "id" | "app">,
  ): Promise<BrowserDownloadsReply> {
    const row = id === undefined ? undefined : this.#rows(owner).find((entry) => entry.id === id);
    const result = await this.#act(owner, action, row, app);
    const rows = this.#rows(owner);
    return {
      ...result,
      downloads: [...rows.filter(isActive), ...rows.filter((entry) => !isActive(entry))].map(view),
    };
  }

  /** Forgets every row whose list `matches`. Files still arriving there are cancelled. */
  forget(matches: (key: string) => boolean): void {
    let forgotten = false;
    for (const [key, { rows }] of this.#loaded()) {
      if (!matches(key)) continue;
      this.#loaded().delete(key);
      forgotten = true;
      for (const row of rows) row.item?.cancel();
    }
    if (!forgotten) return;
    this.#write();
    this.#notify();
  }

  /** Resolves once the history on disk is current. */
  async settled(): Promise<void> {
    await this.#writing;
  }

  async #act(
    owner: DownloadOwner,
    action: BrowserDownloadsRequest["action"],
    row: Row | undefined,
    app: BrowserDownloadsRequest["app"],
  ): Promise<Omit<BrowserDownloadsReply, "downloads">> {
    switch (action) {
      case "list":
        return { done: true };
      case "view":
        await this.#look(owner);
        return { done: true };
      case "clear":
        this.#replace(owner, this.#rows(owner).filter(isActive));
        return { done: true };
      case "openFolder":
        return { done: (await this.#options.openDownloadsFolder()) === "" };
      case "forget":
        // Reaches every generation of the profile, so the caller matches keys with forget().
        return { done: false };
      case "remove":
        if (!row || isActive(row)) return { done: false };
        this.#replace(
          owner,
          this.#rows(owner).filter((entry) => entry !== row),
        );
        return { done: true };
      case "cancel":
        if (!row?.item) return { done: false };
        row.cancelled = true;
        row.item.cancel();
        return { done: true };
      case "pause":
        if (!row?.item || row.state !== "downloading") return { done: false };
        row.item.pause();
        row.state = "paused";
        this.#notify();
        return { done: true };
      case "resume":
        if (!row?.item?.canResume()) return { done: false };
        row.item.resume();
        row.state = "downloading";
        this.#notify();
        return { done: true };
      default:
        return this.#fileAction(row, action, app);
    }
  }

  async #fileAction(
    row: Row | undefined,
    action: FileAction,
    app: BrowserDownloadsRequest["app"],
  ): Promise<Omit<BrowserDownloadsReply, "downloads">> {
    if (row?.state !== "saved" || !row.path) return { done: false };
    await this.#check(row);
    if (row.file === "missing") return { done: false };
    const path = row.path;
    const original = row.file === "present";
    const external = original && opensFromDownloads(path);
    if (action === "preview" && original && canPreview(row))
      return { done: true, previewPath: path };
    if (action === "copyPath") {
      await this.#options.copyPath(path);
      return { done: true };
    }
    if (action === "apps")
      return external
        ? { done: true, offered: await this.#options.listApps(path) }
        : { done: false };
    if (action === "openWith") {
      if (!external || !app) return { done: false };
      await this.#options.openWith(path, app);
      return { done: true };
    }
    if (action === "open" && external) return { done: (await this.#options.openPath(path)) === "" };
    // Reveal a file that changed between rendering its row and clicking it.
    this.#options.showInFolder(path);
    return { done: true };
  }

  async #look(owner: DownloadOwner): Promise<void> {
    const rows = this.#rows(owner);
    const unseen = rows.filter((row) => !isActive(row) && !row.seen);
    for (const row of unseen) row.seen = true;
    await Promise.all(rows.map((row) => this.#check(row)));
    if (unseen.length === 0) return;
    this.#changed(owner);
  }

  async #check(row: Row): Promise<void> {
    if (row.state !== "saved" || !row.path) return;
    const identity = await fileIdentity(row.path);
    const file =
      identity === null ? "missing" : identity === row.identity ? "present" : ("changed" as const);
    let changed = file !== row.file;
    if (file === "present" && row.theora === undefined && needsVideoCheck(row.path)) {
      row.theora = await hasTheoraHeader(row.path);
      changed ||= row.theora;
    }
    if (!changed) return;
    row.file = file;
    this.#notify();
  }

  async #save(owner: DownloadOwner, row: Row, stagedPath: string): Promise<void> {
    row.state = "saving";
    this.#notify();
    try {
      await this.#saved(owner, row, await this.#options.save(stagedPath, row.name));
    } catch (error) {
      const code = errorCode(error);
      this.#options.onProblem("save", code);
      row.problem = /^(ENOSPC|EDQUOT)$/.test(code)
        ? "space"
        : /^(EACCES|EPERM|EROFS)$/.test(code)
          ? "access"
          : null;
      this.#end(owner, row, "unsaved");
    }
    await NodeFSP.rm(stagedPath, { force: true }).catch(() => undefined);
  }

  async #saved(owner: DownloadOwner, row: Row, path: string): Promise<void> {
    row.path = path;
    row.name = NodePath.basename(path);
    row.identity = await fileIdentity(path);
    row.file = row.identity === null ? "missing" : "present";
    if (row.file === "present" && needsVideoCheck(path)) row.theora = await hasTheoraHeader(path);
    this.#end(owner, row, "saved");
  }

  #end(owner: DownloadOwner, row: Row, state: SavedRow["state"] & Row["state"]): void {
    row.state = state;
    row.endedAt = this.#options.now();
    // The person's own cancel is not news to them.
    if (state === "cancelled") row.seen = true;
    const list = this.#loaded().get(owner.key);
    // A forgotten profile, or a row that outlived its list, must not come back.
    if (!list?.rows.includes(row)) return;
    let finished = 0;
    this.#replace(
      owner,
      list.rows.filter((entry) => isActive(entry) || ++finished <= MAX_FINISHED),
    );
  }

  #received(row: Row, item: Item): void {
    row.receivedBytes = item.getReceivedBytes();
    row.totalBytes = item.getTotalBytes() || null;
  }

  #rows(owner: DownloadOwner): Row[] {
    const lists = this.#loaded();
    let list = lists.get(owner.key);
    if (!list) lists.set(owner.key, (list = { persistent: owner.persistent, rows: [] }));
    return list.rows;
  }

  #replace(owner: DownloadOwner, rows: Row[]): void {
    this.#loaded().set(owner.key, { persistent: owner.persistent, rows });
    this.#changed(owner);
  }

  #changed(owner: DownloadOwner): void {
    if (owner.persistent) this.#write();
    this.#notify();
  }

  #notify(): void {
    if (this.#progress) clearTimeout(this.#progress);
    this.#progress = null;
    for (const listener of this.#listeners) listener();
  }

  #progressed(): void {
    // oxlint-disable-next-line effecttsgo/global-timers -- Runs in Electron's synchronous download events.
    this.#progress ??= setTimeout(() => this.#notify(), PROGRESS_INTERVAL_MS);
  }

  #loaded() {
    if (this.#lists) return this.#lists;
    this.#lists = new Map();
    let contents: string | null = null;
    try {
      contents = this.#options.readHistory();
    } catch (error) {
      this.#options.onProblem("history", errorCode(error));
    }
    if (contents === null) return this.#lists;
    const history = decodeHistory(contents);
    if (Option.isNone(history)) this.#options.onProblem("history", "INVALID");
    else
      for (const [key, entries] of Object.entries(history.value.lists))
        this.#lists.set(key, { persistent: true, rows: entries.flatMap(restore) });
    return this.#lists;
  }

  #write(): void {
    this.#unwritten = true;
    this.#writing ??= this.#writeAll().finally(() => {
      this.#writing = null;
    });
  }

  async #writeAll(): Promise<void> {
    while (this.#unwritten) {
      this.#unwritten = false;
      const lists = Object.fromEntries(
        [...this.#loaded()].flatMap(([key, { persistent, rows }]) =>
          persistent && rows.length > 0 ? [[key, rows.map(stored)]] : [],
        ),
      );
      try {
        await this.#options.writeHistory(JSON.stringify({ version: 1, lists }));
      } catch (error) {
        this.#options.onProblem("history", errorCode(error));
      }
    }
  }
}

const stored = (row: Row): SavedRow => ({
  id: row.id,
  name: row.name,
  state: isActive(row) ? "active" : (row.state as SavedRow["state"]),
  receivedBytes: row.receivedBytes,
  totalBytes: row.totalBytes,
  startedAt: row.startedAt,
  endedAt: row.endedAt,
  path: row.path,
  identity: row.identity,
  problem: row.problem,
  seen: row.seen,
});

function restore(entry: unknown): Row[] {
  const row = decodeRow(entry);
  if (Option.isNone(row)) return [];
  const { state, endedAt, startedAt } = row.value;
  return [
    {
      ...row.value,
      state: state === "active" ? "stopped" : state,
      endedAt: endedAt ?? startedAt,
      file: state === "saved" ? "present" : null,
      item: null,
      cancelled: false,
    },
  ];
}

const view = (row: Row): BrowserDownload => ({
  bytesPerSecond:
    row.state === "downloading" ? Math.max(0, row.item?.getCurrentBytesPerSecond() ?? 0) : 0,
  id: row.id,
  name: row.name,
  state: row.state,
  receivedBytes: row.receivedBytes,
  totalBytes: row.totalBytes,
  startedAt: row.startedAt,
  endedAt: row.endedAt,
  canResume:
    (row.state === "paused" || row.state === "interrupted") && (row.item?.canResume() ?? false),
  canPreview: canPreview(row),
  canOpen: row.path !== null && opensFromDownloads(row.path),
  file: row.file,
  problem: row.problem,
  seen: row.seen,
});
