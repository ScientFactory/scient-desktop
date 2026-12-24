// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Short-lived loopback listener owned by the initiating desktop window.
import * as NodeTimers from "node:timers";
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";

// Only the initiating desktop window can report a verified outcome. The page can read it once.
export function listenForReturn(
  reveal: () => void,
  timeoutMs = 600000,
  onClose?: (url: string) => void,
) {
  const path = "/return/" + NodeCrypto.randomBytes(16).toString("hex");
  return new Promise<{ url: string; close: () => void; complete: (connected: boolean) => void }>(
    (resolve, reject) => {
      let host = "";
      let closed = false;
      let outcome: boolean | undefined;
      let waiting: NodeHttp.ServerResponse | undefined;
      let delivered = false;
      function reply() {
        if (outcome === undefined || !waiting) return;
        delivered = true;
        waiting
          .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
          .end(outcome ? "connected" : "failed");
        waiting = undefined;
      }
      function complete(connected: boolean) {
        if (closed || outcome !== undefined) return;
        outcome = connected;
        reply();
      }
      const server = NodeHttp.createServer((req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Connection", "close");
        // A callback page on a different loopback port waits for verification. No credentials,
        // callback query or account details cross this boundary. Keep POST available as a fallback.
        const origin = req.headers.origin;
        if (
          !closed &&
          !delivered &&
          !waiting &&
          req.method === "GET" &&
          req.headers.host === host &&
          req.url === path + "/status" &&
          origin &&
          /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/.test(origin)
        ) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Vary", "Origin");
          waiting = res;
          res.once("close", () => {
            if (waiting === res) waiting = undefined;
          });
          reply();
          return;
        }
        if (
          closed ||
          req.method !== "POST" ||
          req.url !== path ||
          req.headers.host !== host ||
          (req.headers["sec-fetch-dest"] ?? "document") !== "document" ||
          (req.headers["sec-fetch-mode"] ?? "navigate") !== "navigate"
        ) {
          res.writeHead(404).end();
          return;
        }
        res
          .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
          .end("You can close this tab.");
        close();
        reveal();
      });
      const timer = NodeTimers.setTimeout(() => close(), timeoutMs);
      timer.unref();
      function close() {
        if (closed) return;
        closed = true;
        waiting?.writeHead(410).end();
        waiting = undefined;
        NodeTimers.clearTimeout(timer);
        server.close();
        if (host) onClose?.("http://" + host + path);
      }
      server.once("error", (err) => {
        close();
        reject(err);
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
          close();
          reject(new Error("Missing return address"));
          return;
        }
        host = "127.0.0.1:" + addr.port;
        server.unref();
        resolve({ url: "http://" + host + path, close, complete });
      });
    },
  );
}

// Each window owns its listeners. Keep the manual return available after a successful
// status response, even if a second account begins signing in before the first returns.
export function createProviderReturns(reveal: () => void) {
  const listeners = new Map<string, Awaited<ReturnType<typeof listenForReturn>>>();
  let closed = false;
  return {
    async prepare() {
      if (closed) return null;
      const listener = await listenForReturn(reveal, undefined, (url) => listeners.delete(url));
      if (closed) {
        listener.close();
        return null;
      }
      listeners.set(listener.url, listener);
      return listener.url;
    },
    complete(url: string, connected: boolean) {
      listeners.get(url)?.complete(connected);
    },
    close() {
      closed = true;
      for (const listener of listeners.values()) listener.close();
    },
  };
}
