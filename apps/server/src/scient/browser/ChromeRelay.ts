// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Native relay and Playwright callbacks run outside Effect.
import * as NodeSocketServer from "@effect/platform-node/NodeSocketServer";
import { createCdpRelayConnection } from "@t3tools/shared/scientCdpRelay";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import type { CDPSession, Page } from "playwright-core";
import { BrowserActivity } from "./BrowserActivity.ts";
import {
  ChromeConnection as Connection,
  queryChromeRelays,
  type ChromeDownload,
} from "@t3tools/shared/scientChromeRelay";
export { chromeRegistries, type ChromeDownload } from "@t3tools/shared/scientChromeRelay";
type Data = Record<string, unknown>;

export interface ChromeProfile {
  grant: string;
  canCreate?: boolean;
  id: string;
  name: string;
  tabs: { targetId: string; title: string; url: string; windowId: number; active: boolean }[];
}
export async function sharedChrome(signal: AbortSignal, directories: readonly string[]) {
  return queryChromeRelays(signal, directories, async (connection, port) => {
    const { profiles } = await connection.call("Scient.list");
    if (!Array.isArray(profiles)) return [];
    return (profiles as ChromeProfile[]).map((profile) => ({ port, profile }));
  });
}

type PageInfo = { url: string; title: string; userAgent: string };
const endpoint = Effect.fn("ChromeRelay.endpoint")(function* (
  link: Connection,
  disconnected: () => void,
  info: PageInfo,
  targetId: string,
  download: (item: ChromeDownload) => void,
  activity: BrowserActivity,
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
    // The agent's input waits while the person uses the tab.
    await activity.hold(method, params);
    const result = await link.call("Scient.send", {
      method,
      params: activity.command(method, params),
      sessionId,
    });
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
    disconnected,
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
        yield* Effect.raceFirst(outgoing, incoming).pipe(
          Effect.ensuring(Effect.sync(disconnected)),
        );
      }).pipe(Effect.scoped, Effect.ignore),
    )
    .pipe(Effect.forkScoped);
  if (server.address._tag !== "InetAddressV4")
    return yield* Effect.die("Unexpected Chrome relay address.");
  return "ws://127.0.0.1:" + server.address.port + "/" + secret;
});

export type ChromeTarget = { targetId: string } | { url: string };

interface ChromeLease {
  readonly page: Page;
  readonly cdp: CDPSession;
  readonly targetId: string;
  readonly title: string;
  readonly release: (close: boolean) => Promise<void>;
}

export async function connectChrome(
  port: number,
  profileId: string,
  target: ChromeTarget,
  grant: string,
  foreground: boolean,
  lifetime: AbortController,
  download: (item: ChromeDownload) => void,
  stop?: AbortSignal,
  watch?: (page: Page, cdp: CDPSession, activity: BrowserActivity) => Promise<void>,
): Promise<ChromeLease> {
  stop?.throwIfAborted();
  const scope = Scope.makeUnsafe();
  const signal = lifetime.signal;
  const link = new Connection(port, signal, () => lifetime.abort());
  const dispose = () => {
    link.close();
    Effect.runFork(Scope.close(scope, Exit.void));
  };
  signal.addEventListener("abort", dispose, { once: true });
  // Until the caller has a handle, only this socket can clean up a created tab.
  // An actual disconnect or revoked grant ends the loan without closing the page.
  let pendingCreated = false;
  const activity = new BrowserActivity();
  let cleanup: Promise<unknown> | undefined;
  const disconnected = () => {
    if (signal.aborted || cleanup) return;
    if (!pendingCreated || activity.paused) return lifetime.abort();
    const timer = setTimeout(() => lifetime.abort(), 1000);
    cleanup = link
      .call("Scient.release", { close: true })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
        lifetime.abort();
      });
  };
  stop?.addEventListener("abort", disconnected, { once: true });
  try {
    // Both commands return with the loan held by this socket. Never borrow a created tab again.
    const created = "url" in target;
    const info = (
      created
        ? await link.call("Scient.create", {
            profileId,
            grant,
            url: target.url,
            active: foreground,
          })
        : await link.call("Scient.borrow", { profileId, grant, targetId: target.targetId })
    ) as PageInfo & { targetId?: string };
    pendingCreated = created;
    const targetId = created ? info.targetId : target.targetId;
    if (typeof targetId !== "string" || !targetId)
      throw new Error("Chrome did not return a tab. Check Chrome before trying again.");
    const url = await Effect.runPromise(
      endpoint(link, disconnected, info, targetId, download, activity).pipe(Scope.provide(scope)),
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
    browser.on("disconnected", disconnected);
    const pages = browser.contexts().flatMap((context) => context.pages());
    if (pages.length !== 1 || !pages[0]) throw new Error("Expected exactly one Chrome page.");
    const page = pages[0];
    page.on("close", () => lifetime.abort());
    const cdp = await page.context().newCDPSession(page);
    // Attach input tracking before handing off the connection so a cancelled setup still
    // closes a newly created tab and only detaches from a borrowed one.
    await watch?.(page, cdp, activity);
    if (foreground && !created) await cdp.send("Page.bringToFront");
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
    stop?.throwIfAborted();
    if (cleanup) await cleanup;
    signal.throwIfAborted();
    pendingCreated = false;
    return {
      page,
      cdp,
      targetId,
      title: info.title,
      release: async (close: boolean) => {
        try {
          await link.call("Scient.release", created && close ? { close: true } : {});
        } finally {
          lifetime.abort();
        }
      },
    };
  } catch (error) {
    disconnected();
    await cleanup;
    throw error;
  } finally {
    stop?.removeEventListener("abort", disconnected);
  }
}
