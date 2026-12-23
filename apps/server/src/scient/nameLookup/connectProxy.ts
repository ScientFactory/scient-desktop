// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- raw tunnels between Node sockets.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";

/** Longer than a stuck system lookup is waited for. */
const ESTABLISH_LIMIT_MS = 60_000;

/**
 * An HTTPS proxy on this computer that only looks names up: it opens each tunnel as this process
 * opens its own connections and passes the encrypted bytes through.
 */
export const startConnectProxy = async () => {
  const tunnels = new Set<NodeStream.Duplex>();
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(405, { "Content-Type": "text/plain" });
    response.end("This proxy only opens HTTPS tunnels.\n");
  });
  server.on("connect", (request, client, head) => {
    tunnels.add(client);
    client.on("close", () => tunnels.delete(client));
    // An agent that stops mid-request resets the socket; `close` follows and ends the tunnel.
    client.on("error", () => client.destroy());
    const target = URL.canParse(`http://${request.url}`)
      ? new URL(`http://${request.url}`)
      : undefined;
    if (target === undefined) {
      client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const upstream = NodeNet.connect({
      // URL keeps the brackets of an IPv6 address.
      host: target.hostname.replace(/^\[(.*)\]$/u, "$1"),
      port: Number(target.port || 80),
      autoSelectFamily: true,
      allowHalfOpen: true,
      noDelay: true,
    });
    let open = false;
    const limit = setTimeout(
      () => upstream.destroy(new Error("The server could not be reached in time.")),
      ESTABLISH_LIMIT_MS,
    );
    upstream.on("close", () => clearTimeout(limit));
    upstream.on("connect", () => {
      open = true;
      clearTimeout(limit);
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on("error", () => {
      if (open) client.destroy();
      else client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    client.on("close", () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as NodeNet.AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => {
      server.close();
      for (const tunnel of tunnels) tunnel.destroy();
    },
  };
};
