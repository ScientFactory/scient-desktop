import {
  AuthRelayConfigureScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
} from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts/environmentHttp";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type {
  ScientConnectHostStatus,
  ScientConnectHostTurnOffInput,
} from "@t3tools/contracts/scient/connectHost";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as RpcClientError from "effect/rpc/RpcClientError";
import { mSource } from "gt-i18n";
import { vi } from "vite-plus/test";

import type { AccessEnvironment } from "./accessMatrix.ts";
import {
  type AccessSettingId,
  accessSettingTarget,
  createAccessSettingsAtom,
  createAccessSettingWriter,
  tunnelOffQuestion,
} from "./accessSettings.ts";
import { trackShutdown, shutdownNotices } from "./connectShutdown.ts";
import { EnvironmentRegistry, EnvironmentSupervisor } from "./connection/index.ts";
import { type PreparedConnection, RelayConnectionTarget } from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { environmentWriteFailure } from "./environmentMatrix.ts";
import { setManagedRelaySession } from "./relay/index.ts";
import { createScientConnectHost, createScientConnectReconcile } from "./scientConnectHost.ts";
import { createRuntimeCommand } from "./state/runtime.ts";

import * as RpcHttp from "./rpc/http.ts";
import type { AuthSessionState } from "@t3tools/contracts/auth";

const scopes = [AuthRelayReadScope, AuthRelayWriteScope];
const grant: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes,
};
const environmentId = EnvironmentId.make("mac");
const binding = { generation: 7, environmentPublicKey: "studio-key" };
const ON: ScientConnectHostStatus = {
  managed: true,
  connect: binding,
  admission: "socket",
  off: false,
  phase: "connected",
  linkedAccountId: "account",
  authorizationRequest: 1,
};
const UNMANAGED: ScientConnectHostStatus = { ...ON, managed: false };
const LINKED: EnvironmentCloudLinkStateResult = {
  linked: true,
  connect: binding,
  cloudUserId: "account",
  relayUrl: "https://relay.test",
  relayIssuer: null,
  managedTunnelActive: true,
  publishAgentActivity: false,
};
const lostConnection = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({ message: "Socket closed", cause: null }),
});

const until = (check: () => void) => Effect.promise(() => vi.waitFor(check));

/** A phone's Sharing & access switches, connected through the tunnel to one computer. */
const openPhone = Effect.fn(function* (computer: {
  /** Null for a server too old to have the status. */
  readonly status: ScientConnectHostStatus | null;
  readonly link?: Partial<EnvironmentCloudLinkStateResult>;
  /** Its tunnel closes before it answers, or before it is asked. */
  readonly readOnly?: boolean;
  readonly lost?: "answer" | "request";
}) {
  const status = yield* SubscriptionRef.make(computer.status ?? UNMANAGED);
  const asked: string[] = [];
  let link: EnvironmentCloudLinkStateResult = { ...LINKED, ...computer.link };
  const session = {
    client: {
      [WS_METHODS.scientConnectStatus]: () =>
        computer.status === null
          ? Stream.die("Unknown request tag: scientConnect.status")
          : SubscriptionRef.changes(status),
      [WS_METHODS.scientConnectTurnOff]: (input: ScientConnectHostTurnOffInput) =>
        Effect.gen(function* () {
          if (computer.lost === "request") return yield* lostConnection;
          expect(input).toEqual({ expected: binding, admission: "socket" });
          asked.push("turn off");
          link = { ...link, linked: false, managedTunnelActive: false };
          const off = { ...ON, off: true, phase: "idle", linkedAccountId: null } as const;
          yield* SubscriptionRef.set(status, off);
          return computer.lost === "answer" ? yield* lostConnection : off;
        }),
    },
  };
  const supervisor = {
    target: { environmentId, label: "mac" },
    prepared: yield* SubscriptionRef.make(
      Option.some({
        environmentId,
        label: "mac",
        httpBaseUrl: "https://studio.test",
        socketUrl: "wss://studio.test/ws",
        httpAuthorization: { _tag: "Bearer", token: "test" },
        target: new RelayConnectionTarget({ environmentId, label: "mac" }),
      }),
    ),
    checkHttpOrigin: Effect.void,
    session: yield* SubscriptionRef.make(Option.some(session)),
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const runStream = <A, E, R>(_id: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
    Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      RpcHttp.layerRemoteHttpClient(async () =>
        Response.json(computer.readOnly ? { ...grant, scopes: [AuthRelayReadScope] } : grant),
      ),
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        run: <A, E, R>(_id: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        runStream,
        followStream: runStream,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
    ),
  );
  const command = <W, A>(label: string, execute: (input: W) => A) =>
    createRuntimeCommand(runtime, {
      label,
      execute: (input: W) => Effect.sync(() => execute(input)),
    });

  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (opened) =>
    Effect.sync(() => opened.dispose()),
  );
  setManagedRelaySession(registry, { accountId: "account", readClerkToken: async () => "token" });
  const linkStateAtom = Atom.make(Effect.sync(() => link)).pipe(Atom.keepAlive);
  const environment = {
    environmentId,
    label: "mac",
    online: true,
    canWrite: true,
    lists: null,
    // Even a phone that may link other computers can't turn this one on.
    scopes: [AuthRelayReadScope, AuthRelayWriteScope, AuthRelayConfigureScope],
  } as unknown as AccessEnvironment;
  const target = new RelayConnectionTarget({ environmentId, label: "mac" });
  const host = {
    ...createScientConnectHost(runtime),
    outcome: command("outcome", () => ({ progress: "stopped", copy: "stopped" }) as const),
  };
  const settingsAtom = createAccessSettingsAtom({
    accessEnvironmentsAtom: Atom.make([environment]),
    presentationsAtom: Atom.make(
      new Map([[environmentId, { serverConfig: null } as EnvironmentPresentation]]),
    ),
    preparedConnectionValueAtom: () => Atom.make(Option.some({ target } as PreparedConnection)),
    linkStateAtom: () => linkStateAtom,
    relayDiscoveryAtom: Atom.make({ environments: new Map() }),
    cloudConfigured: () => true,
    switchedOnAtom: host.switchedOnAtom,
    admissionAtom: host.admissionAtom,
    hostTurnsOn: true,
  });
  const { save } = createAccessSettingWriter({
    registry,
    settingsAtom,
    linkStateAtom: () => linkStateAtom,
    commands: {
      link: command("link", () => {
        asked.push("link");
        return undefined;
      }),
      switchAccount: command("switch account", () => {
        asked.push("switch account");
        return undefined;
      }),
      unlink: command("unlink", () => asked.push("unlink")),
      updatePreferences: command("preferences", ({ publishAgentActivity }) => {
        asked.push(`publish ${publishAgentActivity}`);
        return link;
      }),
    },
    reconcile: createScientConnectReconcile(registry, host),
    updateSettings: command("settings", () => {}),
    refreshRelayEnvironments: command("refresh", () => {}),
    onTunnelsChanged: () => {},
  });
  registry.mount(settingsAtom);
  const settings = () => registry.get(settingsAtom)[0]!;
  yield* until(() => {
    expect(settings().linkPending).toBe(false);
    expect(settings().link).not.toBeNull();
  });
  /** Why it wasn't saved, or null. */
  const failure = (id: AccessSettingId, on: boolean, observed = settings()) =>
    Effect.promise(() => save(id, [environment], on, mSource, [observed])).pipe(
      Effect.map((outcome) => environmentWriteFailure(outcome, mSource)?.message ?? null),
    );
  return {
    asked,
    host,
    command,
    registry,
    settings,
    target: (id: AccessSettingId) => accessSettingTarget(id, settings()),
    save: (id: AccessSettingId, on: boolean) => Effect.map(failure(id, on), (it) => it === null),
    failure,
  };
});

it.effect("onboarding refuses activity alone and saves against the newly authorized link", () =>
  Effect.gen(function* () {
    const { registry, host, command } = yield* openPhone({ status: ON });
    const next = { ...binding, generation: 8 };
    const authorize = vi.fn(() => ({ ...ON, connect: next }));
    const reconcile = createScientConnectReconcile(registry, {
      ...host,
      turnOn: { authorize: command("authorize", authorize), describe: () => null },
    });
    const unexpected = async (): Promise<never> => {
      throw new Error("Unexpected relay change");
    };
    const updatePreferences = vi.fn(async () => AsyncResult.success(undefined));
    const onboard = (managedTunnel: boolean) =>
      Effect.promise(() =>
        reconcile(
          {
            environmentId,
            desired: { operation: "onboard", managedTunnel, publish: true },
            relayProviderKind: undefined,
          },
          {
            resolve: mSource,
            hasScope: () => true,
            canConfigureRelay: () => true,
            readState: () => LINKED,
            readClerkToken: async () => "token",
            refreshState: () => {},
            onTunnelsChanged: () => {},
            link: unexpected,
            unlink: unexpected,
            refreshRelayEnvironments: unexpected,
            updatePreferences,
          },
        ),
      );
    expect((yield* onboard(false)).kind).toBe("failed");
    expect(authorize).not.toHaveBeenCalled();
    expect(updatePreferences).not.toHaveBeenCalled();
    expect((yield* onboard(true)).kind).toBe("saved");
    expect(updatePreferences).toHaveBeenCalledExactlyOnceWith({
      target: { environmentId },
      field: "activity",
      expected: next,
      publishAgentActivity: true,
    });
  }),
);

it.effect(
  "sends the displayed generation once without a token, then confirms via relay after a lost reply",
  () =>
    Effect.gen(function* () {
      const phone = yield* openPhone({ status: ON, lost: "answer" });
      expect(tunnelOffQuestion([phone.settings()], mSource)?.title).toContain("mac");
      expect(yield* phone.failure("tunnel", false)).toBeNull();
      expect(phone.asked).toEqual(["turn off"]);
      expect(phone.registry.get(shutdownNotices)[0]?.progress).toBe("stopped");
      setManagedRelaySession(phone.registry, null);
      expect(phone.registry.get(shutdownNotices)).toEqual([]);
    }),
);
it.effect(
  "edits activity without turning Connect on or off, and refuses an older managed host",
  () =>
    Effect.gen(function* () {
      const phone = yield* openPhone({ status: ON });
      expect(yield* phone.save("activity", true)).toBe(true);
      expect(phone.asked).toEqual(["publish true"]);
      const older = yield* openPhone({
        status: { ...ON, admission: undefined } as unknown as ScientConnectHostStatus,
      });
      expect(yield* older.save("tunnel", false)).toBe(false);
      expect(older.asked).toEqual([]);
    }),
);
it.effect("refuses stale confirmations and rechecks write access before dispatch", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({ status: ON });
    expect(
      yield* phone.failure("tunnel", false, { ...phone.settings(), admission: "previous" }),
    ).not.toBeNull();
    expect(phone.asked).toEqual([]);
    const readOnly = yield* openPhone({ status: ON, readOnly: true });
    expect(yield* readOnly.save("tunnel", false)).toBe(false);
    expect(readOnly.asked).toEqual([]);
  }),
);
it("a cached switch never confirms shutdown and Check again only reads", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    const read = vi.fn(async (): Promise<import("@t3tools/contracts/relay").ConnectOutcome> => ({
      progress: "unknown",
    }));
    const tracking = trackShutdown(registry, environmentId, "Studio", read, () => ON, ON, true);
    const watched = tracking.watch();
    await vi.advanceTimersByTimeAsync(15000);
    expect(await watched).toBe("unknown");
    read.mockResolvedValueOnce({ progress: "stopped", copy: "failed" });
    await registry.get(shutdownNotices)[0]!.check();
    expect(registry.get(shutdownNotices)[0]).toMatchObject({ progress: "stopped", copy: "failed" });
    tracking.observe({ ...ON, connect: { ...binding, generation: 9 } });
    expect(registry.get(shutdownNotices)[0]?.progress).toBe("changed");
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
it("keeps checking while the relay still shows an unanswered later attempt", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    let count = 0;
    const tracking = trackShutdown(
      registry,
      environmentId,
      "Studio",
      async () =>
        ++count === 1 ? { progress: "changed" } : { progress: "stopped", copy: "stopped" },
      () => ON,
      ON,
      true,
    );
    const watched = tracking.watch();
    await vi.advanceTimersByTimeAsync(15000);
    expect(await watched).toBe("stopped");
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});

it("a direct confirmation supersedes an early relay change", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  try {
    for (const reported of [true, false]) {
      const t = trackShutdown(
        registry,
        environmentId,
        "Studio",
        async () => ({ progress: "changed" }),
        () => ON,
        ON,
        false,
      );
      const watched = t.watch();
      await vi.advanceTimersByTimeAsync(100);
      t.observe({
        ...ON,
        off: true,
        phase: "idle",
        shutdown: "stopped",
        reported,
        copy: "stopped",
      });
      await vi.advanceTimersByTimeAsync(500);
      expect(await watched).toBe(reported ? "stopped" : "local");
    }
  } finally {
    registry.dispose();
    vi.useRealTimers();
  }
});
