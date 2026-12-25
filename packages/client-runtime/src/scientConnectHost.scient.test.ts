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
import { EnvironmentRegistry, EnvironmentSupervisor } from "./connection/index.ts";
import { type PreparedConnection, RelayConnectionTarget } from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import { environmentWriteFailure } from "./environmentMatrix.ts";
import { setManagedRelaySession } from "./relay/index.ts";
import { createScientConnectHost, createScientConnectReconcile } from "./scientConnectHost.ts";
import { createRuntimeCommand } from "./state/runtime.ts";

const environmentId = EnvironmentId.make("mac");
const ON: ScientConnectHostStatus = {
  managed: true,
  off: false,
  phase: "connected",
  linkedAccountId: "account",
  authorizationRequest: 1,
};
const UNMANAGED: ScientConnectHostStatus = { ...ON, managed: false };
const LINKED: EnvironmentCloudLinkStateResult = {
  linked: true,
  cloudUserId: "account",
  relayUrl: null,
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
      [WS_METHODS.scientConnectTurnOff]: ({ token }: ScientConnectHostTurnOffInput) =>
        Effect.gen(function* () {
          if (computer.lost === "request") return yield* lostConnection;
          asked.push(`turn off with ${token}`);
          link = { ...link, linked: false, managedTunnelActive: false };
          const off = { ...ON, off: true, phase: "idle", linkedAccountId: null } as const;
          yield* SubscriptionRef.set(status, off);
          return computer.lost === "answer" ? yield* lostConnection : off;
        }),
    },
  };
  const supervisor = {
    target: { environmentId, label: "mac" },
    session: yield* SubscriptionRef.make(Option.some(session)),
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const runStream = <A, E, R>(_id: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
    Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const runtime = Atom.runtime(
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
      run: <A, E, R>(_id: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      runStream,
      followStream: runStream,
    } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
  );
  const command = <W, A>(label: string, execute: (input: W) => A) =>
    createRuntimeCommand(runtime, {
      label,
      execute: (input: W) => Effect.sync(() => execute(input)),
    });

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make()),
    (opened) => Effect.sync(() => opened.dispose()),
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
  const host = createScientConnectHost(runtime);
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
  const failure = (id: AccessSettingId, on: boolean) =>
    Effect.promise(() => save(id, [environment], on, mSource)).pipe(
      Effect.map((outcome) => environmentWriteFailure(outcome, mSource)?.message ?? null),
    );
  return {
    asked,
    settings,
    target: (id: AccessSettingId) => accessSettingTarget(id, settings()),
    save: (id: AccessSettingId, on: boolean) => Effect.map(failure(id, on), (it) => it === null),
    failure,
  };
});

// regression: a phone unlinked such a computer itself, and the computer linked again
it.effect("turns a computer that manages itself off through its own switch, and shows it", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({
      status: { ...ON, phase: "linking" },
      link: { managedTunnelActive: false, publishAgentActivity: true },
    });
    // On while it still connects, and Off isn't held back by publishing, which ends with the link.
    expect(phone.target("tunnel")).toMatchObject({ on: true, blocked: { off: null } });
    expect(tunnelOffQuestion([phone.settings()], mSource)?.message).toContain(
      "You can't turn it back on from here for mac.",
    );

    expect(yield* phone.save("tunnel", false)).toBe(true);
    expect(phone.asked).toEqual(["turn off with token"]);
    yield* until(() =>
      expect(phone.target("tunnel")).toMatchObject({
        on: false,
        blocked: { on: "Turn it on at the computer" },
      }),
    );
  }),
);

it.effect("counts Off as done when the tunnel it came through closes before the answer", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({ status: ON, lost: "answer" });
    expect(yield* phone.save("tunnel", false)).toBe(true);
    expect(phone.asked).toEqual(["turn off with token"]);
  }),
);

// regression: any lost connection counted as Off, even one that dropped the request itself
it.effect("says Off is not confirmed when the request never arrived", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({ status: ON, lost: "request" });
    // Passes the wait for the computer's answer without waiting for it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }).setTimerTickMode("nextTimerAsync");
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.useRealTimers()));
    expect(yield* phone.failure("tunnel", false)).toBe(
      "The computer didn't confirm that Scient Connect is off. Check it on the computer.",
    );
    expect(phone.target("tunnel")?.on).toBe(true);
  }),
);

// regression: a phone published its activity to the account someone else linked the computer to
it.effect("does not publish to another account's computer", () =>
  Effect.gen(function* () {
    const other = { cloudUserId: "someone else" };
    const status = { ...ON, linkedAccountId: "someone else" };
    const phone = yield* openPhone({ status, link: other });
    expect(yield* phone.failure("activity", true)).toBe(
      "The computer is linked to another Scient Connect account. Change the account on the computer.",
    );
    expect(phone.asked).toEqual([]);
    // Edits that turn nothing on keep that account's link.
    const publishing = yield* openPhone({ status, link: { ...other, publishAgentActivity: true } });
    expect(yield* publishing.save("activity", false)).toBe(true);
    expect(publishing.asked).toEqual(["publish false"]);
  }),
);

// regression: settings of a link that is there waited for setup that was still retrying
it.effect("changes a setting of a linked computer that is still retrying setup", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({
      status: { ...ON, phase: "waiting-to-retry" },
      link: { publishAgentActivity: true },
    });
    expect(yield* phone.save("activity", false)).toBe(true);
    expect(phone.asked).toEqual(["publish false"]);
  }),
);

it.effect("offers no On, and changes nothing, where Off left the link behind", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({ status: { ...ON, off: true, phase: "idle" } });
    expect(phone.target("tunnel")).toMatchObject({
      on: false,
      blocked: { on: "Turn it on at the computer" },
    });
    expect(yield* phone.failure("activity", true)).toBe("Scient Connect is not on yet.");
    expect(phone.asked).toEqual([]);
  }),
);

it.effect("keeps a computer on when another setting changes while no tunnel is reported", () =>
  Effect.gen(function* () {
    const phone = yield* openPhone({ status: ON, link: { managedTunnelActive: false } });
    expect(yield* phone.save("activity", true)).toBe(true);
    expect(phone.asked).toEqual(["publish true"]);
  }),
);

it.effect.each([
  { computer: "leaves linking to clients", status: UNMANAGED },
  { computer: "is too old to say", status: null },
])("unlinks a computer that $computer", ({ status }) =>
  Effect.gen(function* () {
    const phone = yield* openPhone({ status });
    expect(phone.target("tunnel")?.on).toBe(true);
    expect(yield* phone.save("tunnel", false)).toBe(true);
    expect(phone.asked).toEqual(["unlink"]);
  }),
);
