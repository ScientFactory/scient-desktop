// oxlint-disable effecttsgo/node-builtin-import -- CLI integration exercises the Node HTTP boundary.
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as RelayClient from "@t3tools/shared/relayClient";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as TestConsole from "effect/testing/TestConsole";
// SCIENT-FORK:START — Scient Accounts: the unlink held behind the relay's turn.
import * as Journal from "../scient/connect/ConnectJournal.ts";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
// SCIENT-FORK:END

import { runCliWith } from "../binCli.ts";
import { CLOUD_CLI_DESIRED_LINK_SECRET } from "../cloud/CliState.ts";
import { RELAY_ENVIRONMENT_CREDENTIAL_SECRET } from "../cloud/config.ts"; // SCIENT-FORK
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { acquireRelayClientForLink } from "./connect.ts";
// SCIENT-FORK: Scient names this installation through resolveHostCliHint.
import { resolveHostCliHint } from "./invocation.ts";

const managedExecutable = {
  status: "available",
  executablePath: "/tmp/cloudflared",
  source: "managed",
  version: RelayClient.CLOUDFLARED_VERSION,
} as const;

it.effect("does not install the relay client when the user declines the managed download", () =>
  Effect.gen(function* () {
    let installCalls = 0;
    const result = yield* acquireRelayClientForLink(
      {
        resolve: Effect.succeed({
          status: "missing",
          version: RelayClient.CLOUDFLARED_VERSION,
        }),
        install: Effect.sync(() => {
          installCalls += 1;
          return managedExecutable;
        }),
        installWithProgress: () =>
          Effect.sync(() => {
            installCalls += 1;
            return managedExecutable;
          }),
        pruneManagedVersions: Effect.void,
      },
      () => Effect.succeed(false),
      () => Effect.void,
    );

    assert.isTrue(Option.isNone(result));
    assert.equal(installCalls, 0);
  }),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "t3 connect unlink and status",
  (it) => {
    const runConnect = (
      recordedPid: number,
      command: "unlink" | "status" = "unlink",
      options?: {
        // SCIENT-FORK:START — Scient Accounts: a running server that fails to unlink keeps its link.
        /** A stored link, and whether the running server fails to unlink it. */
        readonly failUnlink?: boolean;
        readonly hostReporting?: boolean;
        /** The running server answers its unlink only once released, as behind the relay's turn. */
        readonly slowUnlink?: { readonly arrived: () => void; readonly released: Promise<void> };
        // SCIENT-FORK:END
      },
    ) =>
      Effect.gen(function* () {
        const requests: Array<string> = [];
        const warnings: Array<string> = [];
        const server = yield* Effect.acquireRelease(
          Effect.callback<NodeHttp.Server>((resume) => {
            const listening = NodeHttp.createServer((request, response) => {
              requests.push(`${request.method} ${request.url}`);
              // SCIENT-FORK:START — Scient Accounts: a running server that fails to unlink.
              if (options?.hostReporting && request.url === "/api/connect/disconnect-host") {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(
                  JSON.stringify({ ok: true, hostReporting: true, endpointRuntimeStatus: null }),
                );
                return;
              }
              if (options?.failUnlink && request.url === "/api/connect/unlink") {
                response.writeHead(500, { "content-type": "application/json" });
                response.end("{}");
                return;
              }
              if (options?.slowUnlink && request.url === "/api/connect/unlink") {
                options.slowUnlink.arrived();
                void options.slowUnlink.released.then(() => {
                  response.writeHead(200, { "content-type": "application/json" });
                  response.end(JSON.stringify({ ok: true, endpointRuntimeStatus: null }));
                });
                return;
              }
              // SCIENT-FORK:END
              response.writeHead(200, { "content-type": "application/json" });
              response.end(JSON.stringify({ ok: true, endpointRuntimeStatus: null }));
            });
            listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
          }),
          (listening) => Effect.sync(() => listening.close()),
        );
        const address = server.address();
        if (address === null || typeof address === "string") {
          return yield* Effect.die(new Error("Expected a TCP address"));
        }

        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-connect-unlink-test-" });
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: address.port,
        });
        yield* persistServerRuntimeState({
          path: `${baseDir}/userdata/server-runtime.json`,
          state: { ...state, pid: recordedPid },
        });
        // SCIENT-FORK:START — Scient Accounts: a stored link the unlink may or may not clear.
        if (options?.hostReporting) {
          yield* fs.makeDirectory(`${baseDir}/userdata/secrets`, { recursive: true });
          yield* fs.writeFileString(
            `${baseDir}/userdata/secrets/scient-connect-decisions-v1.bin`,
            JSON.stringify(Journal.empty),
          );
        }
        if (options?.failUnlink !== undefined) {
          yield* fs.makeDirectory(`${baseDir}/userdata/secrets`, { recursive: true });
          yield* fs.writeFileString(
            `${baseDir}/userdata/secrets/${RELAY_ENVIRONMENT_CREDENTIAL_SECRET}.bin`,
            "relay_credential",
          );
        }
        // SCIENT-FORK:END
        if (command === "status") {
          // Status asks the server for reachability only for a managed link.
          yield* fs.makeDirectory(`${baseDir}/userdata/secrets`, { recursive: true });
          yield* fs.writeFileString(
            `${baseDir}/userdata/secrets/${CLOUD_CLI_DESIRED_LINK_SECRET}.bin`,
            "managed",
          );
        }

        yield* runCliWith(["connect", command, "--base-dir", baseDir], {
          version: "0.0.0",
          cloudEnabled: true,
        }).pipe(
          // TestConsole has no reader for Console.warn.
          Effect.updateService(Console.Console, (console) => ({
            ...console,
            warn: (...args: ReadonlyArray<unknown>) => {
              warnings.push(args.join(" "));
            },
          })),
        );

        return {
          baseDir,
          requests,
          warnings,
          printed: (yield* TestConsole.logLines).join("\n"),
          // SCIENT-FORK:START — Scient Accounts: whether the link is still stored afterwards.
          linkKept: yield* fs.exists(
            `${baseDir}/userdata/secrets/${RELAY_ENVIRONMENT_CREDENTIAL_SECRET}.bin`,
          ),
          // SCIENT-FORK:END
        };
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
            FetchHttpClient.layer,
          ),
        ),
      );

    // Above Linux's PID ceiling, as in pair.test.ts: no process can hold it.
    const deadPid = 4_194_305;

    // SCIENT-FORK:START — Scient Accounts: a running server that fails to unlink keeps its link.
    it.effect("leaves relay retirement to a desktop reporting shutdown", () =>
      Effect.gen(function* () {
        const { requests, printed, warnings } = yield* runConnect(process.pid, "unlink", {
          hostReporting: true,
        });
        assert.include(requests, "POST /api/connect/disconnect-host");
        assert.include(printed, "The desktop will report shutdown to the relay.");
        assert.deepEqual(warnings, []);
      }),
    );

    it.effect("leaves the clear to the running server's own unlink", () =>
      Effect.gen(function* () {
        const { requests, linkKept } = yield* runConnect(process.pid, "unlink", {
          failUnlink: false,
        });

        assert.include(requests, "POST /api/connect/unlink");
        // regression: the CLI cleared the link again itself, outside the server's turn, where it
        // could erase a relink that came in between.
        assert.isTrue(linkKept);
      }),
    );

    it.effect("waits for a live unlink the server holds behind its relay's turn", () =>
      Effect.gen(function* () {
        let arrived: () => void = () => {};
        const arrival = new Promise<void>((resolve) => (arrived = resolve));
        let release: () => void = () => {};
        const released = new Promise<void>((resolve) => (release = resolve));
        const running = yield* runConnect(process.pid, "unlink", {
          failUnlink: false,
          slowUnlink: { arrived, released },
        }).pipe(Effect.forkChild);
        yield* Effect.promise(() => arrival);
        // The server waits out its relay's 15 s turn before it unlinks.
        yield* TestClock.adjust("16 seconds");
        release();
        const { warnings } = yield* Fiber.join(running);
        // regression: the CLI gave up after 5 s and reported the unlink as failed.
        assert.notInclude(warnings.join("\n"), "could not stop its tunnel");
      }),
    );

    it.effect("clears the stored link itself only with no server running", () =>
      Effect.gen(function* () {
        const { linkKept } = yield* runConnect(deadPid, "unlink", { failUnlink: false });

        assert.isFalse(linkKept);
      }),
    );

    it.effect("leaves the link to a running server that didn't unlink", () =>
      Effect.gen(function* () {
        const { requests, linkKept } = yield* runConnect(process.pid, "unlink", {
          failUnlink: true,
        });

        assert.include(requests, "POST /api/connect/unlink");
        // regression: the CLI cleared the link itself, under the running server's relay.
        assert.isTrue(linkKept);
      }),
    );
    // SCIENT-FORK:END

    it.effect("does not send a token to whatever took over a dead server's port", () =>
      Effect.gen(function* () {
        const { requests } = yield* runConnect(deadPid);

        assert.deepEqual(requests, []);
      }),
    );

    it.effect("status does not send a token to whatever took over a dead server's port", () =>
      Effect.gen(function* () {
        const { requests } = yield* runConnect(deadPid, "status");

        assert.deepEqual(requests, []);
      }),
    );

    it.effect("status asks a running server to check reachability", () =>
      Effect.gen(function* () {
        const { requests } = yield* runConnect(process.pid, "status");

        assert.deepEqual(requests, ["POST /api/connect/reachability"]);
      }),
    );

    it.effect("asks a running server to stop its tunnel", () =>
      Effect.gen(function* () {
        const { baseDir, requests, printed, warnings } = yield* runConnect(process.pid);

        assert.deepEqual(requests, ["POST /api/connect/unlink"]);
        assert.include(printed, "Scient Connect is disabled locally.");
        assert.notInclude(warnings.join("\n"), "cloudflared process");
        // SCIENT-FORK: Scient's hint helper, as the command prints it.
        const command = yield* resolveHostCliHint("connect login", Option.some(baseDir));
        assert.include(warnings.join("\n"), command);
      }),
    );
  },
);
