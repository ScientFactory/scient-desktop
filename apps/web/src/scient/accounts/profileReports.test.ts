import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  atom: undefined as unknown,
  sent: [] as unknown[],
  profiles: [] as Array<{ id: string; name: string; kind: string }>,
  listeners: new Set<() => void>(),
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: (_registry: unknown, _command: unknown, args: unknown) => {
    state.sent.push(args);
    return Promise.resolve({ _tag: "Success", value: {} });
  },
}));
vi.mock("~/hooks/useSettings", () => ({
  getClientSettings: () => ({ browserProfiles: state.profiles }),
  subscribeClientSettings: (listener: () => void) => {
    state.listeners.add(listener);
    return () => state.listeners.delete(listener);
  },
}));
vi.mock("./accountsState", async () => {
  const { Atom } = await import("effect/reactivity");
  state.atom = Atom.make<unknown>(undefined);
  return { accountsState: { snapshot: () => state.atom, reportProfiles: "report" } };
});

const { watchProfileReports } = await import("./profileReports");

it("reports this client's own profiles to a protocol 2 computer, once per change", () => {
  const registry = AtomRegistry.make();
  const atom = state.atom as Atom.Writable<unknown>;
  const environmentId = EnvironmentId.make("env-lab");
  state.profiles = [
    { id: "default", name: "Main", kind: "persistent" },
    { id: "incognito", name: "Private", kind: "incognito" },
    { id: "profile-lab", name: "Lab", kind: "persistent" },
  ];
  // An older computer's Accounts isn't sent a report.
  registry.set(atom, AsyncResult.success({ accountsProtocol: 1 }));
  const stop = watchProfileReports(registry, environmentId);
  expect(state.sent).toEqual([]);
  registry.set(atom, AsyncResult.success({ accountsProtocol: 2 }));
  registry.set(atom, AsyncResult.success({ accountsProtocol: 2, accounts: [] }));
  expect(state.sent).toEqual([
    { environmentId, input: { profiles: [{ profileId: "profile-lab", name: "Lab" }] } },
  ]);
  state.profiles = [...state.profiles, { id: "profile-home", name: "Home", kind: "persistent" }];
  for (const listener of state.listeners) listener();
  expect(state.sent).toHaveLength(2);
  stop();
});

it("names its browsers only to its own backend, and no link made on another desktop (6f)", async () => {
  const registry = AtomRegistry.make();
  const atom = state.atom as Atom.Writable<unknown>;
  const computer = { id: "env-laptop", label: "Ada's laptop" };
  const work = { browser: "chrome", directory: "Profile 1", name: "Work" } as const;
  state.sent = [];
  state.profiles = [];
  registry.set(
    atom,
    AsyncResult.success({
      accountsProtocol: 2,
      profiles: [
        {
          profileId: "profile-desk",
          // Imported from the desk's Chrome "Profile 1": not this laptop's.
          source: {
            browser: "chrome",
            profileName: "Work",
            directory: "Profile 1",
            computer: { id: "env-desk", label: "Lab desk" },
          },
        },
      ],
    }),
  );
  const desktop = {
    computer: () => computer,
    sources: async () => [work],
    ownBackend: (environmentId: EnvironmentId) =>
      environmentId === EnvironmentId.make("env-laptop"),
  };
  const remote = EnvironmentId.make("env-remote");
  const stop = watchProfileReports(registry, remote, desktop);
  // Another computer's Accounts is told of none (sharing or not): it never imports them.
  await vi.waitFor(() => expect(state.sent).toHaveLength(1));
  expect(state.sent[0]).toEqual({
    environmentId: remote,
    input: { profiles: [], computer, sources: [] },
  });
  stop();
  const own = EnvironmentId.make("env-laptop");
  const ownStop = watchProfileReports(registry, own, desktop);
  await vi.waitFor(() => expect(state.sent).toHaveLength(2));
  // Its own backend: named, and not linked to the desk's profile.
  expect(state.sent[1]).toEqual({
    environmentId: own,
    input: { profiles: [], computer, sources: [work] },
  });
  ownStop();
});
