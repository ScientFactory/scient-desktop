import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import {
  AuthSettingsWriteScope,
  type AuthSessionState,
  ConnectorId,
  EnvironmentId,
  type ExtensionsChangedEvent,
  ProviderInstanceId,
  type ProviderPluginActionInput,
  WS_METHODS,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { vi } from "vite-plus/test";

import { createExtensionsAtoms } from "./extensionsState";

const grant: AuthSessionState = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  scopes: [AuthSettingsWriteScope],
  permissions: [AuthSettingsWriteScope],
};
const sessions = Atom.family((_id: EnvironmentId) => Atom.make(AsyncResult.success(grant)));
vi.mock("@t3tools/client-runtime/state/session", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: (id: EnvironmentId) => sessions(id) }),
}));

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");
const CONNECTOR = ConnectorId.make("con_linear0001");

const INVENTORY = {
  revision: 1,
  connectors: [],
  providerSupport: [],
  plugins: [],
  diagnostics: [],
};

/** An RPC client whose connector update waits until the test releases it. */
function makeHarness(
  pendingAction: ProviderPluginActionInput["action"]["type"] = "refresh-inventory",
) {
  /** Changes pushed before the page subscribes wait here. */
  const unsent: ExtensionsChangedEvent[] = [];
  let changes: Queue.Enqueue<ExtensionsChangedEvent> | undefined;
  let lastRevision = 0;
  /** The last pushed revision at each provider store read. */
  const storeReads: number[] = [];
  const events: string[] = [];
  const releaseUpdate = Promise.withResolvers<void>();
  const updateStarted = Promise.withResolvers<void>();
  const client = {
    [WS_METHODS.providerPluginsAct]: ({ action }: ProviderPluginActionInput) =>
      Effect.gen(function* () {
        events.push(action.type);
        if (action.type === pendingAction) {
          updateStarted.resolve();
          yield* Effect.promise(() => releaseUpdate.promise);
        }
        return { providers: [] };
      }),
    [WS_METHODS.extensionsConnectorUpdate]: () =>
      Effect.sync(() => {
        events.push("update:start");
        updateStarted.resolve();
      }).pipe(
        Effect.andThen(Effect.promise(() => releaseUpdate.promise)),
        Effect.tap(() => Effect.sync(() => events.push("update:end"))),
        Effect.as(INVENTORY),
      ),
    [WS_METHODS.extensionsPluginInstall]: (input: { readonly path: string }) =>
      Effect.sync(() => events.push(`install:${input.path}`)).pipe(Effect.as(INVENTORY)),
    [WS_METHODS.extensionsConnectorStartSignIn]: () =>
      Effect.sync(() => events.push("sign-in")).pipe(
        Effect.as({
          authorizationUrl: "https://auth.example.com/authorize",
          expiresAt: "2026-10-21T00:10:00.000Z",
        }),
      ),
    [WS_METHODS.extensionsList]: () => Effect.succeed(INVENTORY),
    [WS_METHODS.extensionsSubscribeChanges]: () =>
      Stream.callback<ExtensionsChangedEvent>((queue) =>
        Effect.sync(() => {
          changes = queue;
          for (const event of unsent.splice(0)) Queue.offerUnsafe(queue, event);
        }),
      ),
    [WS_METHODS.extensionsProviderStoreSearch]: () =>
      Effect.sync(() => {
        storeReads.push(lastRevision);
        return { entries: [], total: 0 };
      }),
  } as unknown as RpcSession["client"];
  const session: RpcSession = {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  const connected: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
  const registryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: new PrimaryConnectionTarget({
          environmentId: LOCAL,
          label: "Local",
          httpBaseUrl: "http://127.0.0.1:3773",
          wsBaseUrl: "ws://127.0.0.1:3773",
        }),
        state: yield* SubscriptionRef.make(connected),
        session: yield* SubscriptionRef.make(Option.some(session)),
        prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      return EnvironmentRegistry.EnvironmentRegistry.of({
        run: <A, E, R>(_environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        runStream: <A, E, R>(_environmentId: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: <A, E, R>(_environmentId: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    }),
  );
  const atoms = createExtensionsAtoms(Atom.runtime(registryLayer));
  return {
    atoms,
    events,
    releaseUpdate,
    updateStarted: updateStarted.promise,
    storeReads,
    pushChange: (event: ExtensionsChangedEvent) => {
      lastRevision = event.revision;
      if (changes) Queue.offerUnsafe(changes, event);
      else unsent.push(event);
    },
  };
}

describe("extensions mutation lane", () => {
  it("sends the Capture install while Codex is still refreshing its catalog", async () => {
    const { atoms, events, releaseUpdate, updateStarted } = makeHarness();
    const registry = AtomRegistry.make();
    const act = (action: ProviderPluginActionInput["action"]) =>
      runAtomCommand(registry, atoms.actOnProviderPlugin, {
        environmentId: LOCAL,
        input: { instanceId: ProviderInstanceId.make("codex"), action },
      });
    const refresh = act({ type: "refresh-inventory" });
    await updateStarted;
    const install = act({ type: "install", entryId: "capture@openai-curated-remote" });
    try {
      await vi.waitFor(() => expect(events).toEqual(["refresh-inventory", "install"]));
      expect(await install).toMatchObject({ _tag: "Success" });
    } finally {
      releaseUpdate.resolve();
      await Promise.all([refresh, install]);
      registry.dispose();
    }
  });

  it("keeps writes ordered and releases the next one when an install stops waiting", async () => {
    const { atoms, events, releaseUpdate, updateStarted } = makeHarness("install");
    const registry = AtomRegistry.make();
    const deadline = new AbortController();
    const instanceId = ProviderInstanceId.make("codex");
    const install = runAtomCommand(
      registry,
      atoms.actOnProviderPlugin,
      {
        environmentId: LOCAL,
        input: {
          instanceId,
          action: { type: "install", entryId: "capture@openai-curated-remote" },
        },
      },
      { signal: deadline.signal },
    );
    await updateStarted;
    const remove = runAtomCommand(registry, atoms.actOnProviderPlugin, {
      environmentId: LOCAL,
      input: { instanceId, action: { type: "uninstall", pluginId: "another" } },
    });
    try {
      // A read started after the second write can still finish before either write does.
      await runAtomCommand(registry, atoms.actOnProviderPlugin, {
        environmentId: LOCAL,
        input: { instanceId, action: { type: "refresh-inventory" } },
      });
      expect(events).toEqual(["install", "refresh-inventory"]);
      deadline.abort();
      expect(isAtomCommandInterrupted(await install)).toBe(true);
      expect(await remove).toMatchObject({ _tag: "Success" });
      expect(events).toEqual(["install", "refresh-inventory", "uninstall"]);
    } finally {
      releaseUpdate.resolve();
      registry.dispose();
    }
  });

  it("runs a different mutation of the same environment only after the pending one", async () => {
    const { atoms, events, releaseUpdate, updateStarted } = makeHarness();
    const registry = AtomRegistry.make();
    const update = runAtomCommand(
      registry,
      atoms.updateConnector,
      {
        environmentId: LOCAL,
        input: { connectorId: CONNECTOR, enabled: false },
      },
      { reportFailure: false },
    );
    await updateStarted;
    const install = runAtomCommand(
      registry,
      atoms.installScientPlugin,
      {
        environmentId: LOCAL,
        input: { path: "/bundles/local" },
      },
      { reportFailure: false },
    );
    // A command outside the lane, started after the install, completes while
    // the install still waits for the pending update.
    const signIn = await runAtomCommand(
      registry,
      atoms.startConnectorSignIn,
      {
        environmentId: LOCAL,
        input: { connectorId: CONNECTOR, callbackOrigin: "http://127.0.0.1:3773" },
      },
      { reportFailure: false },
    );
    expect(signIn).toMatchObject({ _tag: "Success" });
    expect(events).toEqual(["update:start", "sign-in"]);

    releaseUpdate.resolve();
    expect(await update).toMatchObject({ _tag: "Success" });
    expect(await install).toMatchObject({ _tag: "Success" });
    expect(events).toEqual(["update:start", "sign-in", "update:end", "install:/bundles/local"]);
    registry.dispose();
  });

  it("keeps other environments and non-mutating commands concurrent", async () => {
    const { atoms, events, releaseUpdate, updateStarted } = makeHarness();
    const registry = AtomRegistry.make();
    const update = runAtomCommand(
      registry,
      atoms.updateConnector,
      {
        environmentId: LOCAL,
        input: { connectorId: CONNECTOR, enabled: false },
      },
      { reportFailure: false },
    );
    await updateStarted;
    const remoteInstall = runAtomCommand(
      registry,
      atoms.installScientPlugin,
      {
        environmentId: REMOTE,
        input: { path: "/bundles/remote" },
      },
      { reportFailure: false },
    );
    const signIn = runAtomCommand(
      registry,
      atoms.startConnectorSignIn,
      {
        environmentId: LOCAL,
        input: { connectorId: CONNECTOR, callbackOrigin: "http://127.0.0.1:3773" },
      },
      { reportFailure: false },
    );
    expect(await remoteInstall).toMatchObject({ _tag: "Success" });
    expect(await signIn).toMatchObject({ _tag: "Success" });
    expect(events).toEqual(["update:start", "install:/bundles/remote", "sign-in"]);

    releaseUpdate.resolve();
    expect(await update).toMatchObject({ _tag: "Success" });
    registry.dispose();
  });
});

it("refuses a mutation before reaching the owner without a destination settings grant", async () => {
  const { atoms, events } = makeHarness();
  const registry = AtomRegistry.make();
  registry.set(sessions(LOCAL), AsyncResult.success({ ...grant, scopes: [], permissions: [] }));
  const result = await runAtomCommand(
    registry,
    atoms.installScientPlugin,
    {
      environmentId: LOCAL,
      input: { path: "/bundles/local" },
    },
    { reportFailure: false },
  );
  expect(result._tag).toBe("Failure");
  expect(events).toEqual([]);
  registry.dispose();
});

it("re-reads provider store pages on provider-store changes only, or on any change from an older server", async () => {
  const { atoms, storeReads, pushChange } = makeHarness();
  const registry = AtomRegistry.make();
  const unmount = registry.mount(
    atoms.providerStorePage({
      environmentId: LOCAL,
      input: { instanceId: ProviderInstanceId.make("codex") },
    }),
  );
  const delivered = (revision: number) =>
    vi.waitFor(() =>
      expect(
        AsyncResult.value(registry.get(atoms.changes({ environmentId: LOCAL, input: {} }))),
      ).toMatchObject({ value: { revision } }),
    );
  await vi.waitFor(() => expect(storeReads).toEqual([0]));
  pushChange({ revision: 1, providerStoreRevision: 0 });
  await vi.waitFor(() => expect(storeReads).toEqual([0, 1]));
  // A connector change re-reads nothing; the provider store change after it does.
  pushChange({ revision: 2, providerStoreRevision: 0 });
  await delivered(2);
  pushChange({ revision: 3, providerStoreRevision: 1 });
  await vi.waitFor(() => expect(storeReads).toEqual([0, 1, 3]));
  // A server without the separate count announces every change through `revision`.
  pushChange({ revision: 4 });
  await vi.waitFor(() => expect(storeReads).toEqual([0, 1, 3, 4]));
  unmount();
  registry.dispose();
});
