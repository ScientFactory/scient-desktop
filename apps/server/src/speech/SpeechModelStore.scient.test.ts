import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";

const bytes = Uint8Array.from({ length: 64 }, (_, index) => (index * 7) % 256);

const harness = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const model = {
    id: "fixture/speech-model",
    revision: "a".repeat(40),
    filename: "model.gguf",
    size: bytes.length,
    sha256: Hex.encode(yield* digest.digest(Digest.sha256, bytes).pipe(Effect.orDie)),
  };
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const directory = path.join(config.stateDir, "speech", "models");
  const stale = path.join(directory, model.filename);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFile(stale, new Uint8Array(bytes.length));
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const bodyStarted = yield* Deferred.make<void>();
  const transportFailure = (request: HttpClientRequest.HttpClientRequest) =>
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, cause: new Error("reset") }),
    });
  const bodies = {
    current: (
      request: HttpClientRequest.HttpClientRequest,
    ): Stream.Stream<Uint8Array, HttpClientError.HttpClientError> =>
      Stream.fail(transportFailure(request)),
  };
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push(request);
      const body = Stream.unwrap(
        Deferred.succeed(bodyStarted, undefined).pipe(Effect.as(bodies.current(request))),
      );
      const from = Number(/^bytes=(\d+)-$/.exec(request.headers["range"] ?? "")?.[1] ?? 0);
      const resumed = from > 0;
      return Object.defineProperty(
        HttpClientResponse.fromWeb(
          request,
          new Response(null, {
            status: resumed ? 206 : 200,
            headers: resumed
              ? {
                  "content-range": `bytes ${from}-${bytes.length - 1}/${bytes.length}`,
                  "content-length": String(bytes.length - from),
                }
              : { "content-length": String(bytes.length) },
          }),
        ),
        "stream",
        { value: body },
      );
    }),
  );
  const openStore = Effect.gen(function* () {
    const context = yield* Layer.buildWithScope(
      SpeechModelStore.layer.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
      yield* Effect.scope,
    );
    return yield* SpeechModelStore.SpeechModelStore.pipe(Effect.provide(context));
  });
  const store = yield* openStore;
  return {
    model,
    directory,
    stale,
    fs,
    requests,
    bodies,
    bodyStarted,
    transportFailure,
    store,
    openStore,
  };
});

const dependencies = ServerConfig.layerTest("/tmp", { prefix: "speech-model-store-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("shares an artifact transfer when its first waiter cancels", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    const release = yield* Deferred.make<void>();
    h.bodies.current = () =>
      Stream.concat(
        Stream.fromEffect(Deferred.await(release)).pipe(Stream.drain),
        Stream.succeed(bytes),
      );
    const firstProgress: number[] = [];
    const joinedProgress: number[] = [];
    let verified = false;
    const first = yield* h.store
      .download(h.model, { onProgress: (size) => firstProgress.push(size) })
      .pipe(Effect.forkChild);
    yield* Deferred.await(h.bodyStarted);
    const second = yield* h.store
      .download(h.model, {
        onProgress: (size) => joinedProgress.push(size),
        onVerificationStart: () => {
          verified = true;
        },
      })
      .pipe(Effect.forkChild({ startImmediately: true }));
    expect(joinedProgress).toEqual(firstProgress);
    expect(joinedProgress.length).toBeGreaterThan(0);
    yield* Fiber.interrupt(first);
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(second)).toBe(h.stale);
    expect(h.requests).toHaveLength(1);
    expect(joinedProgress.at(-1)).toBe(bytes.length);
    expect(verified).toBe(true);
    expect(firstProgress.at(-1)).toBe(0);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("starts a fresh transfer while the last canceled transfer is cleaning up", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    const cleaning = yield* Deferred.make<void>();
    const cleaned = yield* Deferred.make<void>();
    h.bodies.current = () =>
      Stream.never.pipe(
        Stream.ensuring(
          Deferred.succeed(cleaning, undefined).pipe(Effect.andThen(Deferred.await(cleaned))),
        ),
      );
    const first = yield* h.store.download(h.model).pipe(Effect.forkChild);
    yield* Deferred.await(h.bodyStarted);
    const cancel = yield* Fiber.interrupt(first).pipe(Effect.forkChild);
    yield* Deferred.await(cleaning);
    h.bodies.current = () => Stream.succeed(bytes);
    yield* Effect.gen(function* () {
      expect(yield* h.store.download(h.model)).toBe(h.stale);
      expect(h.requests).toHaveLength(2);
    }).pipe(Effect.ensuring(Deferred.succeed(cleaned, undefined)));
    yield* Fiber.join(cancel);
  }).pipe(Effect.provide(dependencies)),
);

it.effect("keeps machine-local models in %LOCALAPPDATA% on Windows, one folder per profile", () =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const local = path.join(config.baseDir, "Local");
    const h = yield* harness.pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, { LOCALAPPDATA: local }),
    );
    h.bodies.current = () => Stream.succeed(bytes);
    const installed = yield* h.store.download({
      ...h.model,
      filename: "LICENSE",
      localName: "model.LICENSE.txt",
      machineLocal: true,
    });
    const other = yield* harness.pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, { LOCALAPPDATA: local }),
      Effect.provideService(
        ServerConfig.ServerConfig,
        ServerConfig.ServerConfig.of({
          ...config,
          baseDir: path.join(config.baseDir, "other", path.basename(config.baseDir)),
          stateDir: path.join(
            config.baseDir,
            "other",
            path.basename(config.baseDir),
            path.basename(config.stateDir),
          ),
        }),
      ),
    );
    expect(
      yield* other.store.isReady({
        ...h.model,
        localName: "model.LICENSE.txt",
        machineLocal: true,
      }),
    ).toBe(false);
    const profile = path.dirname(path.dirname(path.dirname(installed)));
    expect(path.dirname(profile)).toBe(
      path.join(local, "Scient", path.basename(config.baseDir).replace(/^\./u, "")),
    );
    expect(installed).toBe(path.join(profile, "speech", "models", "model.LICENSE.txt"));
    expect(
      yield* h.store.isReady({ ...h.model, localName: "model.LICENSE.txt", machineLocal: true }),
    ).toBe(true);
    expect([...(yield* h.fs.readFile(installed))]).toEqual([...bytes]);
    // Other models stay in the state folder, where they always were.
    expect(yield* h.store.download(h.model)).toBe(h.stale);
  }).pipe(Effect.provide(dependencies)),
);
