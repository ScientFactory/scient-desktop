// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Native relay discovery and connection deadlines.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export interface ChromeDownload {
  filename: string;
  url: string;
  finalUrl: string;
  state: string;
  fileSize: number;
  startTime: string;
  endTime?: string;
}
type Data = Record<string, unknown>;
interface Message {
  id?: number;
  result?: Data;
  error?: { message: string };
  method?: string;
  params?: {
    targetId?: string;
    download?: ChromeDownload;
    method?: string;
    params?: Data;
    sessionId?: string;
  };
}

// One forwarding socket per tab. Closing the socket releases the debugger, never the user's page.
export class ChromeConnection {
  private sequence = 0;
  private readonly pending = new Map<
    number,
    { resolve: (data: Data) => void; reject: (error: Error) => void }
  >();
  private readonly socket: WebSocket;
  readonly ready: Promise<void>;
  onEvent?: (method: string, params: NonNullable<Message["params"]>) => void;
  private readonly signal: AbortSignal;
  constructor(port: number, signal: AbortSignal, ended: () => void) {
    this.signal = signal;
    signal.throwIfAborted();
    const socket = (this.socket = new WebSocket("ws://127.0.0.1:" + port + "/cdp"));
    signal.addEventListener("abort", this.close, { once: true });
    this.ready = new Promise((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => this.close();
      socket.onclose = () => {
        signal.removeEventListener("abort", this.close);
        const error = new Error(
          "Chrome disconnected. List shared tabs again. Check the page before retrying an action.",
        );
        reject(error);
        for (const call of this.pending.values()) call.reject(error);
        this.pending.clear();
        ended();
      };
    });
    socket.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as Message;
        if (message.id !== undefined) {
          const pending = this.pending.get(message.id);
          this.pending.delete(message.id);
          if (message.error) pending?.reject(new Error(message.error.message));
          else pending?.resolve(message.result ?? {});
        } else if (message.method && message.params) this.onEvent?.(message.method, message.params);
      } catch {
        this.close();
      }
    };
  }
  close = () => {
    this.socket.close();
  };
  async call(method: string, params: Data = {}) {
    // On interruption Accounts can abort the loan in this same turn. Queue the
    // release frame before the socket closes, without yielding on a ready link.
    if (this.socket.readyState !== WebSocket.OPEN) await this.ready;
    this.signal.throwIfAborted();
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error("Chrome control ended.");
    const id = ++this.sequence;
    return new Promise<Data>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

// Match Agent's getBaseConfigRoot and Desktop's per-instance ScientAgentDriver roots.
// Read only the configured registries and only when Chrome discovery is requested.
export function standaloneChromeRoot(home: string, environment: NodeJS.ProcessEnv) {
  const assigned = environment.SCIENT_AGENT_ROOT;
  return assigned && NodePath.isAbsolute(assigned)
    ? assigned
    : NodePath.join(home, environment.SCIENT_AGENT_CONFIG_DIR || ".scient-agent");
}

export async function chromeRegistries(
  home: string,
  environment: NodeJS.ProcessEnv,
  stateDir?: string,
) {
  const roots = new Set([standaloneChromeRoot(home, environment)]);
  if (stateDir) {
    const instances = NodePath.join(stateDir, "scient-agent", "instances");
    const entries = await NodeFSP.readdir(instances, { withFileTypes: true }).catch(() => []);
    for (const entry of entries)
      if (entry.isDirectory()) roots.add(NodePath.join(instances, entry.name));
  }
  return [...roots].map((dir) => NodePath.join(dir, "browser-relay", "endpoints"));
}

/** Only contact local native hosts registered by the standalone or managed Agent. */
export async function queryChromeRelays<T>(
  signal: AbortSignal,
  directories: readonly string[],
  query: (connection: ChromeConnection, port: number) => Promise<T[]>,
): Promise<T[]> {
  const registries = await Promise.all(
    directories.map((directory) => NodeFSP.readdir(directory).catch(() => [])),
  );
  const entries = [...new Set(registries.flat())];
  const results = await Promise.all(
    entries.map(async (name) => {
      const match = /^(\d+)-(\d+)$/.exec(name);
      if (!match) return [];
      const pid = Number(match[1]),
        port = Number(match[2]);
      if (!Number.isSafeInteger(pid) || pid < 1 || port < 1 || port > 65535) return [];
      try {
        process.kill(pid, 0);
      } catch {
        return [];
      }
      const connection = new ChromeConnection(
        port,
        AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        () => {},
      );
      try {
        return await query(connection, port);
      } catch {
        return [];
      } finally {
        connection.close();
      }
    }),
  );
  signal.throwIfAborted();
  return results.flat();
}
