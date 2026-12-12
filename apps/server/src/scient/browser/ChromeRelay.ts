// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off -- Native relay and Playwright callbacks run outside Effect.
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { createCdpRelayConnection } from "@t3tools/shared/scientCdpRelay";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import { scientAgentTarget } from "../../provider/scient/ScientAgentTarget.ts";
import * as NodePath from "node:path";

export interface ChromeProfile {
  grant: string;
  id: string;
  name: string;
  tabs: { targetId: string; title: string; url: string; windowId: number; active: boolean }[];
}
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
class Connection {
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
    await this.ready;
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
export async function chromeRegistries(
  home: string,
  environment: NodeJS.ProcessEnv,
  stateDir?: string,
) {
  const assigned = environment.SCIENT_AGENT_ROOT;
  const root =
    assigned && NodePath.isAbsolute(assigned)
      ? assigned
      : NodePath.join(home, environment.SCIENT_AGENT_CONFIG_DIR || ".scient-agent");
  const roots = new Set([root]);
  if (stateDir) {
    const instances = NodePath.join(stateDir, scientAgentTarget.stateNamespace, "instances");
    const entries = await NodeFSP.readdir(instances, { withFileTypes: true }).catch(() => []);
    for (const entry of entries)
      if (entry.isDirectory()) roots.add(NodePath.join(instances, entry.name));
  }
  return [...roots].map((dir) => NodePath.join(dir, "browser-relay", "endpoints"));
}

export async function sharedChrome(signal: AbortSignal, directories: readonly string[]) {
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
      const connection = new Connection(
        port,
        AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        () => {},
      );
      try {
        const { profiles } = await connection.call("Scient.list");
        if (!Array.isArray(profiles)) return [];
        return (profiles as ChromeProfile[]).map((profile) => ({ port, profile }));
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

type PageInfo = { url: string; title: string; userAgent: string };
const endpoint = Effect.fn("ChromeRelay.endpoint")(function* (
  link: Connection,
  info: PageInfo,
  targetId: string,
  download: (item: ChromeDownload) => void,
) {
  const secret = NodeCrypto.randomBytes(24).toString("base64url");
  const server = yield* NodeSocketServer.makeWebSocket({
    host: "127.0.0.1",
    port: 0,
    path: "/" + secret,
  });
  const responses = yield* Queue.unbounded<string>();
  const frames = new Map<string, string>();
  const send = async (
    method: string,
    params: Data,
    sessionId?: string,
    _owner?: string,
    received?: () => void,
  ) => {
    const result = await link.call("Scient.send", { method, params, sessionId });
    received?.();
    return result.value ?? {};
  };
  const relay = createCdpRelayConnection(
    {
      send,
      targetId: async () =>
        ((await send("Page.getFrameTree", {})) as { frameTree: { frame: { id: string } } })
          .frameTree.frame.id,
      frameSession: (id) => frames.get(id),
      url: () => info.url,
      title: () => info.title,
      userAgent: () => info.userAgent,
      receivesScreencast: () => false,
      ackScreencastFrame: () => {},
      setDownloadDirectory: () => {},
    },
    (message) => Queue.offerUnsafe(responses, message),
    link.close,
  );
  link.onEvent = (type, event) => {
    if (type === "OMP.download" && event.targetId === targetId && event.download)
      download(event.download);
    if (type !== "Scient.event" || !event.method) return;
    const child = event.params?.sessionId;
    if (typeof child === "string") {
      const target = event.params?.targetInfo as { targetId?: string } | undefined;
      if (event.method === "Target.attachedToTarget" && target?.targetId)
        frames.set(target.targetId, child);
      if (event.method === "Target.detachedFromTarget")
        for (const [id, s] of frames) if (s === child) frames.delete(id);
    }
    relay.event(event.method, event.params ?? {}, event.sessionId);
  };
  let connected = false;
  yield* server
    .run((socket) =>
      Effect.gen(function* () {
        if (connected) return;
        connected = true;
        const writer = yield* socket.writer;
        const reader = yield* socket.reader;
        const outgoing = Stream.fromQueue(responses).pipe(
          Stream.runForEach((message) => writer.write(message)),
          Effect.exit,
        );
        const decoder = new TextDecoder();
        const incoming = reader.pull.pipe(
          Effect.tap((batch) =>
            Effect.sync(() => {
              for (const frame of batch)
                relay.receive(typeof frame === "string" ? frame : decoder.decode(frame));
            }),
          ),
          Effect.forever,
        );
        yield* Effect.raceFirst(outgoing, incoming).pipe(Effect.ensuring(Effect.sync(link.close)));
      }).pipe(Effect.scoped, Effect.ignore),
    )
    .pipe(Effect.forkScoped);
  if (server.address._tag !== "InetAddressV4")
    return yield* Effect.die("Unexpected Chrome relay address.");
  return "ws://127.0.0.1:" + server.address.port + "/" + secret;
});

export async function borrowChrome(
  port: number,
  profileId: string,
  targetId: string,
  grant: string,
  foreground: boolean,
  lifetime: AbortController,
  download: (item: ChromeDownload) => void,
) {
  const scope = Scope.makeUnsafe();
  const signal = lifetime.signal;
  const link = new Connection(port, signal, () => lifetime.abort());
  const dispose = () => {
    link.close();
    Effect.runFork(Scope.close(scope, Exit.void));
  };
  signal.addEventListener("abort", dispose, { once: true });
  try {
    const info = (await link.call("Scient.borrow", { profileId, targetId, grant })) as PageInfo;
    const url = await Effect.runPromise(
      endpoint(link, info, targetId, download).pipe(Scope.provide(scope)),
      { signal },
    );
    const { chromium } = NodeModule.createRequire(import.meta.url)(
      "playwright-core",
    ) as typeof import("playwright-core");
    const browser = await chromium.connectOverCDP(url, {
      noDefaults: true,
      isLocal: true,
      timeout: 10000,
    });
    browser.on("disconnected", () => lifetime.abort());
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length !== 1 || !pages[0]) throw new Error("Expected exactly one Chrome page.");
    const page = pages[0];
    page.on("close", () => lifetime.abort());
    const cdp = await page.context().newCDPSession(page);
    if (foreground) await cdp.send("Page.bringToFront");
    const arm = () =>
      link.call("OMP.armDownloads", {
        armed: true,
        targetId,
        frames: page.frames().map((frame) => frame.url()),
      });
    await arm();
    page.on("framenavigated", () => {
      void arm().catch(() => lifetime.abort());
    });
    signal.throwIfAborted();
    return {
      page,
      cdp,
      release: async () => {
        try {
          await link.call("Scient.release");
        } finally {
          lifetime.abort();
        }
      },
    };
  } catch (error) {
    lifetime.abort();
    throw error;
  }
}
