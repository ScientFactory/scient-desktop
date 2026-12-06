// SCIENT-FORK:START restored-behavior-guards
import * as Cause from "effect/Cause";
// SCIENT-FORK:END restored-behavior-guards

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
// SCIENT-FORK:START scient-renderer-retry
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
// SCIENT-FORK:END scient-renderer-retry
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const { handleMock, netFetchMock, unhandleMock, getPathMock } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  netFetchMock: vi.fn(),
  unhandleMock: vi.fn(),
  getPathMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: getPathMock },
  net: { fetch: netFetchMock },
  protocol: { handle: handleMock, unhandle: unhandleMock },
}));

import * as ElectronProtocol from "./ElectronProtocol.ts";
import * as Path from "effect/Path";
import { makePodcastModelAssetHandler } from "./PodcastModelAssets.ts";

const layerProtocol = ElectronProtocol.layer.pipe(Layer.provide(NodeServices.layer));

// SCIENT-FORK:START — verify the podcast cache with disposable model files.
it.effect(
  "rejects same-size Kokoro corruption and reuses verified project-independent storage",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      getPathMock.mockReturnValue(directory);
      netFetchMock.mockReset();
      const revision = "1939ad2a8e416c0acfeecc08a694d14ef25f2231";
      const cache = path.join(directory, "speech-models", "kokoro", revision);
      const config = path.join(cache, "config.json");
      yield* fs.makeDirectory(cache, { recursive: true });
      const valid = '{\n  "model_type": "style_text_to_speech_2"\n}';
      const corrupt = valid.replace("style", "other");
      yield* fs.writeFileString(config, corrupt);
      const handler = makePodcastModelAssetHandler(fs, path);
      const request = (asset: string, init?: RequestInit) =>
        Effect.promise(() => {
          const url = new URL("t3code://app/_scient/podcast-assets/" + asset);
          return handler(new Request(url, init), url);
        });
      const install = { method: "POST", headers: { "X-Scient-Podcast-Download": "1" } };
      assert.equal((yield* request("config.json")).status, 404);
      netFetchMock.mockResolvedValueOnce(new Response(corrupt));
      const wrong = yield* request("models/q8", install);
      assert.equal(wrong.status, 502);
      assert.equal(yield* fs.readFileString(config), corrupt);
      netFetchMock
        .mockResolvedValueOnce(new Response(valid))
        .mockResolvedValueOnce(new Response("", { status: 503 }));
      yield* request("models/q8", install);
      const served = yield* request("config.json");
      assert.equal(served.headers.get("cache-control"), "no-store");
      assert.equal(yield* Effect.promise(() => served.text()), valid);
      assert.include(netFetchMock.mock.calls[1]![0], "/resolve/" + revision + "/config.json");
      yield* fs.writeFileString(config, corrupt);
      assert.equal((yield* request("config.json", { method: "HEAD" })).status, 404);
      assert.equal(netFetchMock.mock.calls.length, 3);
    }).pipe(Effect.provide(NodeServices.layer)),
);
// SCIENT-FORK:END

describe("ElectronProtocol", () => {
  beforeEach(() => {
    handleMock.mockReset();
    netFetchMock.mockReset();
    unhandleMock.mockReset();
  });

  it.effect("serves the bundled client from disk without a backend", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped();
      yield* fileSystem.writeFileString(`${directory}/index.html`, "<html>app</html>");
      yield* fileSystem.writeFileString(`${directory}/app.js`, "export default 1;");
      let handler: ((request: Request) => Promise<Response>) | undefined;
      handleMock.mockImplementation((_scheme, nextHandler) => {
        handler = nextHandler;
      });
      const protocol = yield* ElectronProtocol.ElectronProtocol;
      yield* protocol.registerDesktopProtocol({
        scheme: "t3code",
        assetDirectory: directory,
        clerkFrontendApiHostname: undefined,
      });
      const request = (pathname: string, init?: RequestInit) =>
        Effect.promise(() => handler!(new Request(`t3code://app${pathname}`, init)));

      const page = yield* request("/settings/connections");
      assert.equal(yield* Effect.promise(() => page.text()), "<html>app</html>");
      assert.include(page.headers.get("content-security-policy") ?? "", "default-src 'self'");
      const dottedRoute = yield* request("/environment/thread.with.dots", {
        headers: { accept: "text/html" },
      });
      assert.equal(yield* Effect.promise(() => dottedRoute.text()), "<html>app</html>");

      const script = yield* request("/app.js?v=1");
      assert.equal(yield* Effect.promise(() => script.text()), "export default 1;");
      assert.include(script.headers.get("content-type") ?? "", "javascript");

      assert.equal((yield* request("/missing.js")).status, 404);
      assert.equal((yield* request("/%2e%2e%2fsecret.txt")).status, 404);
      assert.equal((yield* request("/%invalid")).status, 400);
      assert.equal((yield* request("/", { method: "POST" })).status, 405);
      assert.equal(netFetchMock.mock.calls.length, 0);
    }).pipe(Effect.provide(Layer.merge(layerProtocol, NodeServices.layer))),
  );

  it.effect("proxies the stable renderer origin to the current app server", () =>
    Effect.gen(function* () {
      let handler: ((request: Request) => Promise<Response>) | undefined;
      handleMock.mockImplementation((_scheme, nextHandler) => {
        handler = nextHandler;
      });
      netFetchMock.mockResolvedValue(new Response("ok"));

      yield* Effect.scoped(
        Effect.gen(function* () {
          const protocol = yield* ElectronProtocol.ElectronProtocol;
          yield* protocol.registerDesktopProtocol({
            scheme: "t3code-dev",
            targetOrigin: new URL("http://127.0.0.1:3773/"),
            clerkFrontendApiHostname: "clerk.t3.codes",
          });
          assert.isDefined(handler);

          const response = yield* Effect.promise(() =>
            handler!(
              new Request("t3code-dev://app/api/health?verbose=1", {
                headers: {
                  accept: "application/json",
                  origin: "t3code-dev://app",
                  referer: "t3code-dev://app/",
                  "sec-fetch-site": "same-origin",
                },
              }),
            ),
          );
          assert.equal(yield* Effect.promise(() => response.text()), "ok");
          assert.include(
            response.headers.get("content-security-policy") ?? "",
            "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://clerk.t3.codes https://challenges.cloudflare.com",
          );
          assert.include(
            response.headers.get("content-security-policy") ?? "",
            "connect-src 'self' blob: http: https: ws: wss:",
          );
          assert.include(
            response.headers.get("content-security-policy") ?? "",
            "img-src 'self' t3code-dev: blob: data: http: https:",
          );
          assert.include(
            response.headers.get("content-security-policy") ?? "",
            "font-src 'self' t3code-dev: data:",
          );
        }),
      );

      assert.deepEqual(
        handleMock.mock.calls.map((call) => call[0]),
        ["t3code-dev"],
      );
      assert.equal(netFetchMock.mock.calls[0]?.[0], "http://127.0.0.1:3773/api/health?verbose=1");
      const forwardedHeaders = new Headers(netFetchMock.mock.calls[0]?.[1]?.headers);
      assert.equal(forwardedHeaders.get("accept"), "application/json");
      assert.isNull(forwardedHeaders.get("origin"));
      assert.isNull(forwardedHeaders.get("referer"));
      assert.isNull(forwardedHeaders.get("sec-fetch-site"));
      assert.deepEqual(unhandleMock.mock.calls, [["t3code-dev"]]);
    }).pipe(Effect.provide(layerProtocol)),
  );

  it.effect("keeps proxied paths on the configured server", () =>
    Effect.gen(function* () {
      let handler: ((request: Request) => Promise<Response>) | undefined;
      handleMock.mockImplementation((_scheme, nextHandler) => {
        handler = nextHandler;
      });
      netFetchMock.mockImplementation(async () => new Response("ok"));

      yield* Effect.scoped(
        Effect.gen(function* () {
          const protocol = yield* ElectronProtocol.ElectronProtocol;
          yield* protocol.registerDesktopProtocol({
            scheme: "t3code-dev",
            targetOrigin: new URL("http://127.0.0.1:5733/"),
            clerkFrontendApiHostname: undefined,
          });
          yield* Effect.promise(() =>
            handler!(new Request("t3code-dev://app//example.com/src/main.tsx?t=1")),
          );
          yield* Effect.promise(() => handler!(new Request("t3code-dev://app/\\example.com/")));
        }),
      );

      assert.deepEqual(
        netFetchMock.mock.calls.map((call) => call[0]),
        [
          "http://127.0.0.1:5733//example.com/src/main.tsx?t=1",
          "http://127.0.0.1:5733//example.com/",
        ],
      );
    }).pipe(Effect.provide(layerProtocol)),
  );

  it.effect("rejects custom protocol requests for another host", () =>
    Effect.gen(function* () {
      let handler: ((request: Request) => Promise<Response>) | undefined;
      handleMock.mockImplementation((_scheme, nextHandler) => {
        handler = nextHandler;
      });

      const response = yield* Effect.scoped(
        Effect.gen(function* () {
          const protocol = yield* ElectronProtocol.ElectronProtocol;
          yield* protocol.registerDesktopProtocol({
            scheme: "t3code",
            targetOrigin: new URL("http://127.0.0.1:3773/"),
            clerkFrontendApiHostname: undefined,
          });
          return yield* Effect.promise(() => handler!(new Request("t3code://other/")));
        }),
      );

      assert.equal(response.status, 404);
      assert.equal(netFetchMock.mock.calls.length, 0);
    }).pipe(Effect.provide(layerProtocol)),
  );

  // SCIENT-FORK:START scient-renderer-retry - upstream's snap dropped its only retry guard.

  // regression: 31dfe3596e Fix Electron dev and packaged renderer startup (#3557)
  it.effect("retries transient renderer target failures", () =>
    Effect.gen(function* () {
      let handler: ((request: Request) => Promise<Response>) | undefined;
      handleMock.mockImplementation((_scheme, nextHandler) => {
        handler = nextHandler;
      });
      netFetchMock
        .mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:5733"))
        .mockResolvedValueOnce(new Response("ready"));

      const response = yield* Effect.scoped(
        Effect.gen(function* () {
          const protocol = yield* ElectronProtocol.ElectronProtocol;
          yield* protocol.registerDesktopProtocol({
            scheme: "t3code-dev",
            targetOrigin: new URL("http://127.0.0.1:5733/"),
            clerkFrontendApiHostname: undefined,
          });
          const fiber = yield* Effect.forkChild(
            Effect.promise(() => handler!(new Request("t3code-dev://app/"))),
          );
          yield* TestClock.adjust("50 millis");
          return yield* Fiber.join(fiber);
        }),
      );

      assert.equal(yield* Effect.promise(() => response.text()), "ready");
      assert.equal(netFetchMock.mock.calls.length, 2);
    }).pipe(Effect.provide(layerProtocol)),
  );

  // regression: 78552a8c61 chore(deps): upgrade @effect/tsgo to 0.46.1 (#16360) - sole guard of the retry limit and last-failure rejection
  it.effect("rejects with the last renderer target failure after 50ms and 150ms retries", () =>
    Effect.gen(function* () {
      let handler: ((request: Request) => Promise<Response>) | undefined;
      handleMock.mockImplementation((_scheme, nextHandler) => {
        handler = nextHandler;
      });
      const lastFailure = new Error("connect ECONNREFUSED 127.0.0.1:5733 (3)");
      netFetchMock
        .mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:5733 (1)"))
        .mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:5733 (2)"))
        .mockRejectedValueOnce(lastFailure);

      const rejection = yield* Effect.scoped(
        Effect.gen(function* () {
          const protocol = yield* ElectronProtocol.ElectronProtocol;
          yield* protocol.registerDesktopProtocol({
            scheme: "t3code-dev",
            targetOrigin: new URL("http://127.0.0.1:5733/"),
            clerkFrontendApiHostname: undefined,
          });
          const fiber = yield* Effect.forkChild(
            Effect.promise(() =>
              handler!(new Request("t3code-dev://app/")).then(
                () => null,
                (error: unknown) => error,
              ),
            ),
          );
          yield* TestClock.adjust("49 millis");
          assert.equal(netFetchMock.mock.calls.length, 1);
          yield* TestClock.adjust("1 millis");
          assert.equal(netFetchMock.mock.calls.length, 2);
          yield* TestClock.adjust("149 millis");
          assert.equal(netFetchMock.mock.calls.length, 2);
          yield* TestClock.adjust("1 millis");
          return yield* Fiber.join(fiber);
        }),
      );

      assert.strictEqual(rejection, lastFailure);
      assert.equal(netFetchMock.mock.calls.length, 3);
    }).pipe(Effect.provide(layerProtocol)),
  );
  // SCIENT-FORK:END scient-renderer-retry

  // SCIENT-FORK:START scient-desktop-csp
  it.effect(
    "keeps executable sources host-restricted while allowing runtime network resources",
    () =>
      Effect.gen(function* () {
        let handler: ((request: Request) => Promise<Response>) | undefined;
        handleMock.mockImplementation((_scheme, nextHandler) => {
          handler = nextHandler;
        });
        netFetchMock.mockResolvedValue(new Response("<html>app</html>"));
        const protocol = yield* ElectronProtocol.ElectronProtocol;
        yield* protocol.registerDesktopProtocol({
          scheme: "t3code",
          targetOrigin: new URL("http://127.0.0.1:3773/"),
          clerkFrontendApiHostname: "clerk.t3.codes",
        });
        const response = yield* Effect.promise(() => handler!(new Request("t3code://app/")));
        const policy = response.headers.get("content-security-policy") ?? "";
        const directives = Object.fromEntries(
          policy.split("; ").map((directive) => {
            const [name, ...sources] = directive.split(" ");
            return [name, sources];
          }),
        );

        assert.deepEqual(directives["script-src"], [
          "'self'",
          "'unsafe-inline'",
          "'wasm-unsafe-eval'",
          "https://clerk.t3.codes",
          "https://challenges.cloudflare.com",
        ]);
        assert.deepEqual(directives["connect-src"], [
          "'self'",
          "blob:",
          "http:",
          "https:",
          "ws:",
          "wss:",
        ]);
        assert.deepEqual(directives["img-src"], [
          "'self'",
          "t3code:",
          "blob:",
          "data:",
          "http:",
          "https:",
        ]);
        assert.deepEqual(directives["media-src"], [
          "'self'",
          "t3code:",
          "blob:",
          "http:",
          "https:",
        ]);
        assert.deepEqual(directives["object-src"], ["'self'", "blob:", "http:", "https:"]);
        assert.deepEqual(directives["font-src"], ["'self'", "t3code:", "data:"]);
        assert.deepEqual(directives["frame-src"], [
          "'self'",
          "blob:",
          "http:",
          "https:",
          "https://challenges.cloudflare.com",
        ]);
      }).pipe(Effect.provide(layerProtocol)),
  );
  // SCIENT-FORK:END scient-desktop-csp

  // SCIENT-FORK:START restored-behavior-guards

  // regression: 9d5ca2cb7c [codex] Structure Electron protocol teardown failures (#3310)
  it.effect("preserves protocol unregistration failures", () =>
    Effect.gen(function* () {
      const cause = new Error("protocol unregistration failed");
      unhandleMock.mockImplementationOnce(() => {
        throw cause;
      });

      const protocol = yield* ElectronProtocol.ElectronProtocol;
      const exit = yield* Effect.exit(
        Effect.scoped(
          protocol.registerDesktopProtocol({
            scheme: "t3code",
            targetOrigin: new URL("http://127.0.0.1:3773/"),
            clerkFrontendApiHostname: undefined,
          }),
        ),
      );

      assert.equal(exit._tag, "Failure");
      if (exit._tag === "Failure") {
        const error = Cause.squash(exit.cause);
        assert.instanceOf(error, ElectronProtocol.ElectronProtocolUnregistrationError);
        assert.equal(error.scheme, "t3code");
        assert.strictEqual(error.cause, cause);
        assert.equal(error.message, 'Failed to unregister Electron protocol scheme "t3code".');
      }
    }).pipe(Effect.provide(layerProtocol)),
  );
  // SCIENT-FORK:END restored-behavior-guards

  // SCIENT-FORK:START restored-behavior-guards

  // regression: 9d5ca2cb7c [codex] Structure Electron protocol teardown failures (#3310)
  it.effect("preserves protocol registration failures", () =>
    Effect.gen(function* () {
      const cause = new Error("protocol registration failed");
      handleMock.mockImplementationOnce(() => {
        throw cause;
      });

      const protocol = yield* ElectronProtocol.ElectronProtocol;
      const error = yield* Effect.scoped(
        protocol.registerDesktopProtocol({
          scheme: "t3code-dev",
          targetOrigin: new URL("http://127.0.0.1:3773/"),
          clerkFrontendApiHostname: undefined,
        }),
      ).pipe(Effect.flip);

      assert.instanceOf(error, ElectronProtocol.ElectronProtocolRegistrationError);
      assert.equal(error.scheme, "t3code-dev");
      assert.strictEqual(error.cause, cause);
      assert.equal(error.message, 'Failed to register Electron protocol scheme "t3code-dev".');
    }).pipe(Effect.provide(layerProtocol)),
  );
  // SCIENT-FORK:END restored-behavior-guards
});
