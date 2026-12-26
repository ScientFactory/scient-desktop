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
import { AuthSettingsWriteScope, type AuthSessionState } from "@t3tools/contracts/auth";
import { ConnectorId, type ProviderPluginActionInput } from "@t3tools/contracts/scient/extensions";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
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
  const events: string[] = [];
  const releaseUpdate = Promise.withResolvers<void>();
  const updateStarted = Promise.withResolvers<void>();
  /** The list is read at once the first time; a test that holds re-reads releases them. */
  const reads = { count: 0, hold: false, release: Promise.withResolvers<void>() };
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
    [WS_METHODS.extensionsList]: () =>
      Effect.suspend(() =>
        ++reads.count > 1 && reads.hold ? Effect.promise(() => reads.release.promise) : Effect.void,
      ).pipe(Effect.as(INVENTORY)),
    [WS_METHODS.extensionsSubscribeChanges]: () => Stream.never,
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
    reads,
    releaseUpdate,
    updateStarted: updateStarted.promise,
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
});

it("resolves a connector change only once the list shows it", async () => {
  const { atoms, events, reads, releaseUpdate } = makeHarness();
  const registry = AtomRegistry.make();
  const inventory = atoms.inventory({ environmentId: LOCAL, input: {} });
  const unmount = registry.mount(inventory);
  await vi.waitFor(() => expect(AsyncResult.isSuccess(registry.get(inventory))).toBe(true));
  reads.hold = true;
  releaseUpdate.resolve();
  const switchOff = runAtomCommand(
    registry,
    atoms.updateConnector,
    { environmentId: LOCAL, input: { connectorId: CONNECTOR, agents: [] } },
    { reportFailure: false },
  ).then((result) => {
    events.push("change resolved");
    return result;
  });
  await vi.waitFor(() => expect(reads.count).toBe(2));
  // A whole other command completes while the list is still the old one. The row must stay
  // locked for that long: a second switch made now would be worked out from the old list and
  // send back what the first one took away.
  await runAtomCommand(
    registry,
    atoms.startConnectorSignIn,
    { environmentId: LOCAL, input: { connectorId: CONNECTOR, callbackOrigin: "http://127.0.0.1" } },
    { reportFailure: false },
  );
  expect(events).toEqual(["update:start", "update:end", "sign-in"]);
  reads.release.resolve();
  expect(await switchOff).toMatchObject({ _tag: "Success" });
  unmount();
  registry.dispose();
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
