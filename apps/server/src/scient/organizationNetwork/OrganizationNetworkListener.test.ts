// oxlint-disable effecttsgo/node-builtin-import -- A device's own TLS client and a stand-in HTTP server: the listener is tested over real sockets.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import type * as NodeOS from "node:os";
import type * as NodeTls from "node:tls";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type { OrganizationNetworkStatus } from "@t3tools/contracts/scient/organizationNetwork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  dialableAddresses,
  layerHttpConnections,
  make,
  OrganizationNetworkListener,
} from "./OrganizationNetworkListener.ts";

const IDENTITY_SECRET = "organization-network-tls";

type Interfaces = ReturnType<typeof NodeOS.networkInterfaces>;
const ipv4 = (address: string, mac = "aa:bb:cc:dd:ee:ff", internal = false) => ({
  address,
  netmask: "255.255.255.0",
  family: "IPv4" as const,
  mac,
  internal,
  cidr: `${address}/24`,
});

const INTERFACES: Interfaces = { Ethernet: [ipv4("192.0.2.10")] };

const freePort = Effect.promise(
  () =>
    new Promise<number>((resolve) => {
      const probe = NodeNet.createServer();
      probe.listen(0, "0.0.0.0", () => {
        const { port } = probe.address() as NodeNet.AddressInfo;
        probe.close(() => resolve(port));
      });
    }),
);

const occupy = (port: number) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<NodeNet.Server>((resolve) => {
          const holder = NodeNet.createServer();
          holder.listen(port, "0.0.0.0", () => resolve(holder));
        }),
    ),
    (holder) => Effect.promise(() => new Promise<void>((resolve) => holder.close(() => resolve()))),
  );

/** What a device sees when it dials the listener: the answer, and the certificate it was shown. */
const request = (port: number) =>
  Effect.promise(
    () =>
      new Promise<
        | { readonly ok: true; readonly body: string; readonly fingerprint: string }
        | { readonly ok: false; readonly code: string | undefined }
      >((resolve) => {
        NodeHttps.get(
          { host: "127.0.0.1", port, path: "/", rejectUnauthorized: false, agent: false },
          (response) => {
            const certificate = (response.socket as NodeTls.TLSSocket).getPeerCertificate();
            const fingerprint = NodeCrypto.createHash("sha256")
              .update(certificate.raw)
              .digest("hex");
            let body = "";
            response.on("data", (chunk) => (body += chunk));
            response.on("end", () => resolve({ ok: true, body, fingerprint }));
          },
        ).on("error", (error: NodeJS.ErrnoException) => resolve({ ok: false, code: error.code }));
      }),
  );

/** A computer's own state: its secret store, on disk as on a real one. */
const layerComputer = ServerSecretStore.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "scient-organization-network-" })),
  Layer.provide(Layer.merge(NodeServices.layer, NodePlatformCrypto.layer)),
);

/** A computer whose disk refuses writes. */
const layerFullDisk = Layer.effect(
  ServerSecretStore.ServerSecretStore,
  Effect.map(ServerSecretStore.ServerSecretStore, (store) =>
    ServerSecretStore.ServerSecretStore.of({
      ...store,
      set: (name) =>
        Effect.fail(
          new ServerSecretStore.SecretStorePersistError({
            resource: name,
            cause: new Error("disk full"),
          }),
        ),
    }),
  ),
).pipe(Layer.provide(layerComputer));

/** One run of the server on that computer: the listener in front of a stand-in HTTP server. */
const layerServer = (options: {
  readonly port: number;
  readonly enabled?: boolean;
  readonly policy?: ManagedPolicyDocument;
}) => {
  // Says whether the request arrived encrypted.
  const httpServer = NodeHttp.createServer((incoming, response) => {
    response.end(`encrypted=${"encrypted" in incoming.socket}`);
  });
  return Layer.effect(OrganizationNetworkListener, make).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ServerSettingsService.layerTest({
          organizationNetwork: { enabled: options.enabled ?? true, port: options.port },
        }),
        ManagedPolicy.layerTest(options.policy),
        layerHttpConnections(() => httpServer),
        Layer.succeed(HostProcess.NetworkInterfaces, () => INTERFACES),
        Layer.succeed(HostProcess.Platform, "linux"),
      ),
    ),
  );
};

const statusWhere = (matches: (status: OrganizationNetworkStatus) => boolean) =>
  OrganizationNetworkListener.pipe(
    Effect.flatMap((listener) =>
      listener.status.pipe(Stream.filter(matches), Stream.runHead, Effect.map(Option.getOrThrow)),
    ),
  );
const currentStatus = statusWhere(() => true);
const listening = statusWhere((status) => status.state === "listening");
const storedIdentity = Effect.flatMap(ServerSecretStore.ServerSecretStore, (store) =>
  store.get(IDENTITY_SECRET),
);

describe("OrganizationNetworkListener", () => {
  it.effect("stays closed until the setting is turned on", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      yield* Effect.gen(function* () {
        expect(yield* currentStatus).toEqual({ state: "off", port, addresses: ["192.0.2.10"] });
        expect(yield* request(port)).toEqual({ ok: false, code: "ECONNREFUSED" });
        // No certificate is made for a listener nobody asked for.
        expect(Option.isNone(yield* storedIdentity)).toBe(true);
      }).pipe(Effect.provide(layerServer({ port, enabled: false })));
    }).pipe(Effect.provide(layerComputer)),
  );

  it.effect("serves the HTTP server over TLS under the certificate it reports", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      yield* Effect.gen(function* () {
        const status = yield* currentStatus;
        expect(status).toEqual({
          state: "listening",
          port,
          certificateFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
          addresses: ["192.0.2.10"],
        });
        expect(yield* request(port)).toEqual({
          ok: true,
          body: "encrypted=true",
          fingerprint: status.certificateFingerprint,
        });
      }).pipe(Effect.provide(layerServer({ port })));
    }).pipe(Effect.provide(layerComputer)),
  );

  it.effect("keeps its certificate across restarts, so paired devices stay paired", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const run = currentStatus.pipe(Effect.provide(layerServer({ port })));

      const first = yield* run;
      const second = yield* run;

      expect(first.state).toBe("listening");
      expect(second.certificateFingerprint).toBe(first.certificateFingerprint);
    }).pipe(Effect.provide(layerComputer)),
  );

  it.effect("makes a new certificate when the stored one cannot be used", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const store = yield* ServerSecretStore.ServerSecretStore;
      yield* store.set(IDENTITY_SECRET, new TextEncoder().encode("{ not an identity"));

      const status = yield* currentStatus.pipe(Effect.provide(layerServer({ port })));

      expect(status.certificateFingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(new TextDecoder().decode(Option.getOrThrow(yield* storedIdentity))).toContain(
        "BEGIN CERTIFICATE",
      );
    }).pipe(Effect.provide(layerComputer)),
  );

  it.effect("follows the setting without a restart", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const nextPort = yield* freePort;
      yield* Effect.gen(function* () {
        const settings = yield* ServerSettingsService;
        const first = yield* listening;

        yield* settings.updateSettings({ organizationNetwork: { port: nextPort } });
        const moved = yield* statusWhere(
          (status) => status.state === "listening" && status.port === nextPort,
        );
        expect(moved.certificateFingerprint).toBe(first.certificateFingerprint);
        expect(yield* request(port)).toEqual({ ok: false, code: "ECONNREFUSED" });
        expect((yield* request(nextPort)).ok).toBe(true);

        yield* settings.updateSettings({ organizationNetwork: { enabled: false } });
        yield* statusWhere((status) => status.state === "off");
        expect(yield* request(nextPort)).toEqual({ ok: false, code: "ECONNREFUSED" });
      }).pipe(Effect.provide(layerServer({ port })));
    }).pipe(Effect.provide(layerComputer)),
  );

  it.effect("says why it is not listening, and listens once the port is free", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const holder = yield* Scope.make();
      yield* occupy(port).pipe(Scope.provide(holder));
      yield* Effect.gen(function* () {
        expect(yield* currentStatus).toEqual({
          state: "failed",
          port,
          message: `Port ${port} is already in use on this computer.`,
          addresses: ["192.0.2.10"],
        });
        yield* Scope.close(holder, Exit.void);
        yield* TestClock.adjust("10 seconds");
        expect((yield* listening).port).toBe(port);
      }).pipe(Effect.provide(layerServer({ port })));
    }).pipe(Effect.provide(layerComputer)),
  );

  it.effect("does not listen when the certificate cannot be saved", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      yield* Effect.gen(function* () {
        expect(yield* currentStatus).toMatchObject({
          state: "failed",
          message: "Scient could not save this computer's certificate.",
        });
        expect(yield* request(port)).toEqual({ ok: false, code: "ECONNREFUSED" });
      }).pipe(Effect.provide(layerServer({ port })));
    }).pipe(Effect.provide(layerFullDisk)),
  );

  it.effect("stays closed under a policy that keeps other devices out", () =>
    Effect.gen(function* () {
      const port = yield* freePort;
      const policy: ManagedPolicyDocument = {
        schemaVersion: 1,
        organization: "Example Corp",
        limits: { clients: ["desktop", "local-browser"] },
      };
      yield* Effect.gen(function* () {
        expect(yield* currentStatus).toMatchObject({
          state: "not-allowed",
          message: expect.stringContaining("Example Corp"),
        });
        expect(yield* request(port)).toEqual({ ok: false, code: "ECONNREFUSED" });
      }).pipe(Effect.provide(layerServer({ port, policy })));
    }).pipe(Effect.provide(layerComputer)),
  );
});

describe("dialableAddresses", () => {
  it("lists the IPv4 addresses another machine could dial, public ranges included", () => {
    const interfaces: Interfaces = {
      lo: [ipv4("127.0.0.1", "00:00:00:00:00:00", true)],
      eth0: [ipv4("192.0.2.10"), { ...ipv4("192.0.2.10"), family: "IPv6", address: "fe80::1" }],
      vpn0: [ipv4("10.8.0.4"), ipv4("192.0.2.10")],
      campus: [ipv4("203.0.113.20")],
      linkLocal: [ipv4("169.254.3.4")],
      proxy: [ipv4("198.18.0.1")],
    } as Interfaces;

    expect(dialableAddresses(interfaces, "linux")).toEqual([
      "192.0.2.10",
      "10.8.0.4",
      "203.0.113.20",
    ]);
  });

  it("leaves out addresses only this machine's own virtual machines can reach", () => {
    const interfaces: Interfaces = {
      "vEthernet (WSL)": [ipv4("172.20.0.1")],
      "VirtualBox Host-Only": [ipv4("192.168.56.1", "0a:00:27:00:00:01")],
      "Wi-Fi": [ipv4("192.168.1.20")],
    };

    expect(dialableAddresses(interfaces, "win32")).toEqual(["192.168.1.20"]);
  });
});
