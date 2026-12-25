// oxlint-disable effecttsgo/node-builtin-import -- the filter attaches to a real node:http server
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";

import { closeNonPrivateNetworkConnections } from "./startupAccess.ts";

it.effect("keeps organization network connections on a private-network server", () =>
  Effect.gen(function* () {
    const server = NodeHttp.createServer();
    yield* closeNonPrivateNetworkConnections(server).pipe(
      Effect.provide(Logger.layer([], { mergeWithExisting: false })),
    );

    // Neither socket has a private peer address. The decrypted one came through the organization
    // network listener, which answers every address by design.
    const plain = new NodeNet.Socket();
    const decrypted = new NodeTls.TLSSocket(new NodeNet.Socket());
    server.emit("connection", plain);
    server.emit("connection", decrypted);

    expect(plain.destroyed).toBe(true);
    expect(decrypted.destroyed).toBe(false);
    decrypted.destroy();
  }),
);
