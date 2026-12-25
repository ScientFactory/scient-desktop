/**
 * Serves this environment over TLS on every IPv4 address, on its own port, while the
 * `organizationNetwork` setting is on. It only decrypts: each connection goes to the server's one
 * HTTP server, so sign-in, scopes and revocation are those of every other route.
 */
import * as NodeNet from "node:net";
import type * as NodeOS from "node:os";
import * as NodeTls from "node:tls";

import type {
  OrganizationNetworkSettings,
  OrganizationNetworkStatus,
} from "@t3tools/contracts/scient/organizationNetwork";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isBenchmarkingAddressHost } from "@t3tools/shared/hostClassification";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ManagedLimits from "../../policy/managedLimits.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { isVirtualInterface, WINDOWS_HOST_ADAPTER_MAC } from "../../startupAccess.ts";
import {
  createTlsIdentity,
  readTlsIdentityFingerprint,
  type TlsIdentity,
} from "./selfSignedCertificate.ts";

const IDENTITY_SECRET = "organization-network-tls";
const BIND_HOST = "0.0.0.0";
// A peer that never finishes its handshake holds a socket; Node's default waits two minutes.
const HANDSHAKE_TIMEOUT_MS = 15_000;
// A relaunch can start this server while the last one still holds the port.
const RETRY_INTERVAL = Duration.seconds(10);

/** The server's HTTP server, as a place to hand accepted connections. */
export class HttpConnections extends Context.Service<
  HttpConnections,
  { readonly accept: (socket: NodeNet.Socket) => void }
>()("t3/scient/organizationNetwork/OrganizationNetworkListener/HttpConnections") {}

export const layerHttpConnections = (server: () => NodeNet.Server) =>
  Layer.succeed(
    HttpConnections,
    HttpConnections.of({
      accept: (socket) => {
        server().emit("connection", socket);
      },
    }),
  );

export class OrganizationNetworkListener extends Context.Service<
  OrganizationNetworkListener,
  {
    /** The current status, then each change. */
    readonly status: Stream.Stream<OrganizationNetworkStatus>;
  }
>()("t3/scient/organizationNetwork/OrganizationNetworkListener") {}

const StoredIdentity = Schema.fromJsonString(
  Schema.Struct({ privateKeyPem: Schema.String, certificatePem: Schema.String }),
);
const decodeStoredIdentity = Schema.decodeUnknownOption(StoredIdentity);
const encodeStoredIdentity = Schema.encodeSync(StoredIdentity);

/**
 * The IPv4 addresses another machine could dial, in interface order. Unlike the plain HTTP
 * listeners this includes public ranges: many organizations number their own machines there.
 */
export function dialableAddresses(
  interfaces: ReturnType<typeof NodeOS.networkInterfaces>,
  platform: NodeJS.Platform,
): ReadonlyArray<string> {
  const addresses = Object.entries(interfaces).flatMap(([name, entries = []]) =>
    isVirtualInterface(name, platform)
      ? []
      : entries
          .filter(
            (entry) =>
              !entry.internal &&
              entry.family === "IPv4" &&
              !entry.address.startsWith("169.254.") &&
              // VPN and proxy clients number their own tunnels here; nothing else routes to it.
              !isBenchmarkingAddressHost(entry.address) &&
              !(platform === "win32" && WINDOWS_HOST_ADAPTER_MAC.test(entry.mac)),
          )
          .map((entry) => entry.address),
  );
  return [...new Set(addresses)];
}

interface OpenListener {
  readonly port: number;
  readonly listener: NodeTls.Server;
  readonly sockets: Set<NodeNet.Socket>;
}

class ListenError extends Schema.TaggedError<ListenError>()("OrganizationNetworkListenError", {
  cause: Schema.Defect(),
}) {}

const listenFailureMessage = (port: number, { cause }: ListenError): string => {
  const code = cause instanceof Error && "code" in cause ? cause.code : undefined;
  if (code === "EADDRINUSE") return `Port ${port} is already in use on this computer.`;
  if (code === "EACCES") return `This computer does not let Scient listen on port ${port}.`;
  return `Scient could not listen on port ${port}${cause instanceof Error ? `: ${cause.message}` : "."}`;
};

/** @public */
export const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettingsService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const connections = yield* HttpConnections;
  const platform = yield* HostProcess.Platform;
  const networkInterfaces = yield* HostProcess.NetworkInterfaces;

  const lock = yield* Semaphore.make(1);
  const state = yield* SubscriptionRef.make<Omit<OrganizationNetworkStatus, "addresses">>({
    state: "off",
    port: 0,
  });
  let open: OpenListener | undefined;
  let loggedFailure: string | undefined;

  const close = Effect.sync(() => {
    if (open === undefined) return;
    open.listener.close();
    for (const socket of open.sockets) socket.destroy();
    open = undefined;
  });

  const loadIdentity = Effect.gen(function* () {
    const stored = Option.flatMap(yield* secrets.get(IDENTITY_SECRET), (bytes) =>
      decodeStoredIdentity(new TextDecoder().decode(bytes)),
    );
    const kept = Option.flatMap(stored, (identity) => {
      const fingerprint = readTlsIdentityFingerprint(identity);
      return fingerprint === null ? Option.none() : Option.some({ identity, fingerprint });
    });
    if (Option.isSome(kept)) return kept.value;
    // First use, or an identity that cannot serve: every paired device must pair again.
    const identity = createTlsIdentity({ nowMs: yield* Clock.currentTimeMillis });
    yield* secrets.set(IDENTITY_SECRET, new TextEncoder().encode(encodeStoredIdentity(identity)));
    return { identity, fingerprint: readTlsIdentityFingerprint(identity)! };
  });

  const listen = (port: number, identity: TlsIdentity) =>
    Effect.callback<OpenListener, ListenError>((resume) => {
      const sockets = new Set<NodeNet.Socket>();
      const listener = NodeTls.createServer(
        {
          key: identity.privateKeyPem,
          cert: identity.certificatePem,
          ALPNProtocols: ["http/1.1"],
          minVersion: "TLSv1.2",
          handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        },
        (socket) => connections.accept(socket),
      );
      listener.on("connection", (socket) => {
        socket.setNoDelay(true);
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
      });
      // A failed accept, such as EMFILE, also lands here and leaves the listener working.
      listener.on("error", (cause: unknown) => resume(Effect.fail(new ListenError({ cause }))));
      listener.listen(port, BIND_HOST, () => resume(Effect.succeed({ port, listener, sockets })));
    });

  const reconcile = Effect.fn("OrganizationNetworkListener.reconcile")(
    function* (settings: OrganizationNetworkSettings) {
      const { port } = settings;
      if (!settings.enabled) {
        yield* close;
        return yield* SubscriptionRef.set(state, { state: "off", port });
      }
      if (!ManagedLimits.allowsRemoteClients(policy)) {
        yield* close;
        return yield* SubscriptionRef.set(state, {
          state: "not-allowed",
          port,
          message: ManagedLimits.refuseRemoteClients(policy).message,
        });
      }
      if (open?.port === port) return;
      yield* close;
      const next = yield* loadIdentity.pipe(
        Effect.mapError((cause) => ({
          message: "Scient could not save this computer's certificate.",
          cause,
        })),
        Effect.flatMap(({ identity, fingerprint }) =>
          listen(port, identity).pipe(
            Effect.map((opened) => ({ opened, fingerprint })),
            Effect.mapError((error) => ({
              message: listenFailureMessage(port, error),
              cause: error.cause,
            })),
          ),
        ),
        Effect.result,
      );
      if (next._tag === "Failure") {
        const { message, cause } = next.failure;
        // Retried every few seconds, so the same failure is logged once.
        if (loggedFailure !== message) {
          loggedFailure = message;
          yield* Effect.logWarning("Organization network listener is not listening", {
            port,
            reason: message,
            cause,
          });
        }
        return yield* SubscriptionRef.set(state, { state: "failed", port, message });
      }
      loggedFailure = undefined;
      open = next.success.opened;
      yield* SubscriptionRef.set(state, {
        state: "listening",
        port,
        certificateFingerprint: next.success.fingerprint,
      });
    },
    // A change must not strand a bound listener half-way through.
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  // Unreadable settings fail closed: the listener answers on every interface.
  const reconcileCurrent = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.organizationNetwork),
    Effect.orElseSucceed((): OrganizationNetworkSettings => ({ enabled: false, port: 0 })),
    Effect.flatMap(reconcile),
  );

  yield* Effect.addFinalizer(() => close);
  // Subscribed before the first read, so a change made meanwhile is not missed.
  const changes = yield* serverSettings.subscribeChanges;
  yield* reconcileCurrent;
  yield* changes.pipe(
    Stream.runForEach((settings) => reconcile(settings.organizationNetwork)),
    Effect.forkScoped,
  );
  yield* SubscriptionRef.get(state).pipe(
    Effect.flatMap((current) => (current.state === "failed" ? reconcileCurrent : Effect.void)),
    Effect.repeat(Schedule.spaced(RETRY_INTERVAL)),
    Effect.delay(RETRY_INTERVAL),
    Effect.forkScoped,
  );

  return OrganizationNetworkListener.of({
    status: SubscriptionRef.changes(state).pipe(
      Stream.map((current) => ({
        ...current,
        addresses: dialableAddresses(networkInterfaces(), platform),
      })),
    ),
  });
});

export const layer = Layer.effect(OrganizationNetworkListener, make);
