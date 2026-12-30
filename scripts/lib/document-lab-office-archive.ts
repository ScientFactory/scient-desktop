// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/extends-native-error -- Part of a standalone Node script that has no Effect runtime.
// Finds the pinned LibreOffice archive for scripts/document-lab-office.mjs: a cached copy, then
// Scient's mirror, then the official archive. Whatever the source, only a file with the pinned
// size and SHA-256 is returned, and only such a file is left in the cache directory.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  OFFICE_TOOLCHAIN,
  type OfficeAsset,
} from "../../apps/server/src/scient/documents/docxJob/officeToolchainManifest.ts";

export type PinnedArchive = Pick<OfficeAsset, "fileName" | "url" | "sha256" | "sizeBytes">;

export interface ArchiveSource {
  readonly name: "mirror" | "official";
  readonly url: string;
  readonly hosts: ReadonlyArray<string>;
  /** Hosts the source may redirect to, once. Empty refuses every redirect. */
  readonly redirectHosts: ReadonlyArray<string>;
}

export interface DownloadOptions {
  readonly fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly warn?: (message: string) => void;
  /** All attempts at one source together, so a slow source cannot use up the next one's time. */
  readonly sourceTimeoutMs?: number;
  /** Longest wait for response headers or for the next bytes. */
  readonly stallTimeoutMs?: number;
}

const RETRY_DELAYS_MS = [2_000, 8_000];
const DEFAULT_SOURCE_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_STALL_TIMEOUT_MS = 60_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// Another attempt or another source cannot fix the local disk.
const LOCAL_FILE_ERRORS = new Set([
  "ENOSPC",
  "EDQUOT",
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOENT",
  "EEXIST",
]);

/** The file is not the pinned archive. */
export class ArchiveMismatchError extends Error {}

class DownloadError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message);
    this.retryable = retryable;
  }
}

export function archiveSources(asset: PinnedArchive): ReadonlyArray<ArchiveSource> {
  const { mirror, allowedHosts } = OFFICE_TOOLCHAIN;
  return [
    {
      name: "mirror",
      url: `${mirror.baseUrl}/${asset.fileName}`,
      hosts: mirror.allowedHosts,
      redirectHosts: mirror.redirectHosts,
    },
    { name: "official", url: asset.url, hosts: allowedHosts, redirectHosts: [] },
  ];
}

export async function verifyArchive(file: string, asset: PinnedArchive): Promise<void> {
  if (NodeFS.statSync(file).size !== asset.sizeBytes)
    throw new ArchiveMismatchError("The archive size is not the pinned size.");
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex") !== asset.sha256)
    throw new ArchiveMismatchError("The archive digest is not the pinned digest.");
}

function requireAllowed(url: URL, hosts: ReadonlyArray<string>): void {
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !hosts.includes(url.hostname)
  ) {
    throw new DownloadError("the download pointed to an unexpected host", false);
  }
}

/** Never prints a URL or a raw network message: a redirect target carries a signed token. */
function describe(error: unknown): string {
  if (error instanceof DownloadError || error instanceof ArchiveMismatchError) return error.message;
  const { code, name, cause } = error as { code?: unknown; name?: unknown; cause?: unknown };
  const causeCode = (cause as { code?: unknown } | undefined)?.code;
  return `network error (${String(causeCode ?? code ?? name ?? "unknown")})`;
}

async function request(
  source: ArchiveSource,
  fetch: NonNullable<DownloadOptions["fetch"]>,
  signal: AbortSignal,
): Promise<Response> {
  const send = (url: URL) =>
    fetch(url, {
      redirect: "manual",
      credentials: "omit",
      headers: { "accept-encoding": "identity" },
      signal,
    });
  const first = new URL(source.url);
  requireAllowed(first, source.hosts);
  const response = await send(first);
  if (!REDIRECTS.has(response.status) || source.redirectHosts.length === 0) return response;
  await response.body?.cancel();
  const location = response.headers.get("location");
  if (location === null || !URL.canParse(location, first))
    throw new DownloadError("the redirect had no usable target", false);
  const target = new URL(location, first);
  requireAllowed(target, source.redirectHosts);
  return send(target);
}

async function downloadOnce(
  source: ArchiveSource,
  asset: PinnedArchive,
  file: string,
  deadline: number,
  options: DownloadOptions,
): Promise<void> {
  const controller = new AbortController();
  const outOfTime = setTimeout(
    () => controller.abort(new DownloadError("the time limit for this source passed", false)),
    Math.max(0, deadline - performance.now()),
  );
  const stalled = setTimeout(
    () => controller.abort(new DownloadError("the download stalled", true)),
    options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS,
  );
  try {
    const response = await request(source, options.fetch ?? fetch, controller.signal);
    if (!response.ok || response.body === null) {
      await response.body?.cancel();
      const { status } = response;
      throw new DownloadError(
        `HTTP ${status}`,
        status === 408 || status === 429 || (status >= 500 && status < 600),
      );
    }
    const body = response.body as unknown as AsyncIterable<Uint8Array>;
    let received = 0;
    // Closed before anyone removes or renames the file, which Windows requires.
    const output = await NodeFS.promises.open(file, "wx", 0o600);
    try {
      for await (const chunk of body) {
        stalled.refresh();
        received += chunk.byteLength;
        if (received > asset.sizeBytes)
          throw new DownloadError("the file is larger than the pinned size", false);
        await output.appendFile(chunk);
      }
    } finally {
      await output.close();
    }
    if (received < asset.sizeBytes) throw new DownloadError("the file was cut short", true);
    await verifyArchive(file, asset);
  } catch (error) {
    // An abort can surface as a generic AbortError; its reason says which limit passed.
    throw controller.signal.aborted ? controller.signal.reason : error;
  } finally {
    clearTimeout(outOfTime);
    clearTimeout(stalled);
  }
}

/** Downloads from one source, retrying only failures that another attempt can fix. */
export async function downloadFrom(
  source: ArchiveSource,
  asset: PinnedArchive,
  file: string,
  options: DownloadOptions = {},
): Promise<void> {
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = performance.now() + (options.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS);
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await downloadOnce(source, asset, file, deadline, options);
    } catch (error) {
      NodeFS.rmSync(file, { force: true });
      if (LOCAL_FILE_ERRORS.has(String((error as { code?: unknown }).code))) throw error;
      const retryable =
        !(error instanceof ArchiveMismatchError) &&
        (!(error instanceof DownloadError) || error.retryable);
      const delay = RETRY_DELAYS_MS[attempt];
      if (!retryable || delay === undefined || performance.now() + delay >= deadline)
        // oxlint-disable-next-line preserve-caught-error -- Node would print the cause, which can name the signed redirect target.
        throw new Error(`${source.name}: ${describe(error)}`);
      options.warn?.(`${source.name}: ${describe(error)}; trying again in ${delay / 1000} s.`);
      await sleep(delay);
    }
  }
}

/**
 * Returns a verified archive in `directory`. A cached file with other bytes is deleted and
 * downloaded again. Downloads take their final name only after they pass verification.
 */
export async function obtainArchive(
  asset: PinnedArchive,
  directory: string,
  options: DownloadOptions = {},
): Promise<{ readonly file: string; readonly source: "cache" | ArchiveSource["name"] }> {
  NodeFS.mkdirSync(directory, { recursive: true });
  const file = NodePath.join(directory, asset.fileName);
  const cached = NodeFS.lstatSync(file, { throwIfNoEntry: false });
  if (cached !== undefined) {
    try {
      if (!cached.isFile()) throw new ArchiveMismatchError("The archive is not a regular file.");
      await verifyArchive(file, asset);
      return { file, source: "cache" };
    } catch (error) {
      if (!(error instanceof ArchiveMismatchError)) throw error;
      options.warn?.(`Discarding the cached archive. ${error.message}`);
      NodeFS.rmSync(file, { recursive: true, force: true });
    }
  }
  const partial = `${file}.${NodeCrypto.randomUUID()}.partial`;
  const failures: string[] = [];
  for (const source of archiveSources(asset)) {
    try {
      await downloadFrom(source, asset, partial, options);
      NodeFS.renameSync(partial, file);
      return { file, source: source.name };
    } catch (error) {
      NodeFS.rmSync(partial, { force: true });
      if ((error as { code?: unknown }).code !== undefined) throw error;
      const { message } = error as Error;
      failures.push(message);
      options.warn?.(`Could not use a LibreOffice source. ${message}`);
    }
  }
  throw new Error(`No source supplied the pinned archive (${failures.join("; ")}).`);
}

export interface MirrorAssetCheck {
  readonly asset: PinnedArchive;
  readonly problem: string | undefined;
}

/** Checks that `directory` holds every pinned archive, as regular files with the pinned bytes. */
export async function checkMirrorFiles(
  directory: string,
  assets: ReadonlyArray<PinnedArchive>,
): Promise<ReadonlyArray<MirrorAssetCheck>> {
  return Promise.all(
    assets.map(async (asset) => {
      const file = NodePath.join(directory, asset.fileName);
      const found = NodeFS.lstatSync(file, { throwIfNoEntry: false });
      if (found === undefined) return { asset, problem: "The file is missing." };
      if (!found.isFile()) return { asset, problem: "It is not a regular file." };
      try {
        await verifyArchive(file, asset);
        return { asset, problem: undefined };
      } catch (error) {
        if (!(error instanceof ArchiveMismatchError)) throw error;
        return { asset, problem: error.message };
      }
    }),
  );
}
