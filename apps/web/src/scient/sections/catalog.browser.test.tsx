import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import { EnvironmentId, ThreadSectionId } from "@t3tools/contracts/baseSchemas";
import type { ThreadSection } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { RegistryContext } from "@effect/atom-react";
import { useLayoutEffect } from "react";

import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock("../../rpc/atomRegistry", async () => {
  const { AtomRegistry } = await import("effect/reactivity");
  return { appAtomRegistry: AtomRegistry.make() };
});
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const environmentServerConfigsAtom = Atom.make(new Map<string, unknown>());
  return {
    environmentServerConfigsAtom,
    serverEnvironment: {
      updateSettings: {},
      settingsValueAtom: (environmentId: string) =>
        Atom.make(
          (get) =>
            (get(environmentServerConfigsAtom).get(environmentId) as ConfigLike | undefined)
              ?.settings ?? null,
        ),
    },
  };
});
vi.mock("../../state/primaryEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return { primaryEnvironmentIdAtom: Atom.make<string | null>("primary") };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.update }));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { environmentServerConfigsAtom } from "../../state/server";
import { useThreadSectionCatalogs } from "./catalog";

type Settings = { threadSections: ThreadSection[]; threadSectionsGeneralIndex: number };
type ConfigLike = {
  environment: { capabilities: { threadSections?: boolean } };
  settings: Settings;
};

const PRIMARY = EnvironmentId.make("primary");
const REMOTE = EnvironmentId.make("remote");

const research: ThreadSection = {
  id: ThreadSectionId.make("research"),
  name: "Research",
  order: 0,
};
const field: ThreadSection = { id: ThreadSectionId.make("field"), name: "Field", order: 0 };

function config(sections: ThreadSection[]): ConfigLike {
  return {
    environment: { capabilities: { threadSections: true } },
    settings: { threadSections: sections, threadSectionsGeneralIndex: 0 },
  };
}

function setConfigs(entries: ReadonlyArray<readonly [string, ConfigLike]>) {
  appAtomRegistry.set(environmentServerConfigsAtom as never, new Map(entries) as never);
}

function Probe({ _fixture }: { _fixture: _Fixture }) {
  const value = useThreadSectionCatalogs();
  useLayoutEffect(() => {
    _fixture.publishCatalogs(value);
  });
  return null;
}

async function _setupFixture0(_fixture: _Fixture) {
  const unmountConfig = appAtomRegistry.mount(environmentServerConfigsAtom);
  _fixture.stack.defer(unmountConfig);
  appAtomRegistry.set(primaryEnvironmentIdAtom as never, "primary" as never);
  setConfigs([
    ["primary", config([research])],
    ["remote", config([field])],
  ]);
  mocks.update.mockReset();
  await act(async () => {
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
    await _fixture.root0.rerender(
      <RegistryContext.Provider value={appAtomRegistry}>
        <Probe _fixture={_fixture} />
      </RegistryContext.Provider>,
    );
  });
}
async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  vi.unstubAllGlobals();
}

/** Resolves like the server: applies the patch to that environment's stored settings. */
function serverAcceptsWrites() {
  mocks.update.mockImplementation(
    async ({ environmentId, input }: { environmentId: string; input: { patch: Settings } }) => {
      const configs = appAtomRegistry.get(environmentServerConfigsAtom) as unknown as Map<
        string,
        ConfigLike
      >;
      const stored = configs.get(environmentId)!.settings;
      return AsyncResult.success({
        threadSections: input.patch.threadSections ?? stored.threadSections,
        threadSectionsGeneralIndex:
          input.patch.threadSectionsGeneralIndex ?? stored.threadSectionsGeneralIndex,
      });
    },
  );
}

it("creates a section on its own environment and never writes the primary", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  serverAcceptsWrites();
  const created = await _fixture.catalogs.create(REMOTE, "notes");
  expect(created?.name).toBe("Notes");
  expect(mocks.update).toHaveBeenCalledTimes(1);
  const request = mocks.update.mock.calls[0]![0];
  expect(request.environmentId).toBe(REMOTE);
  expect(request.input.patch.threadSections.map((section: ThreadSection) => section.name)).toEqual([
    "Field",
    "Notes",
  ]);
  expect(request.input.patch.threadSectionsExpected.threadSections).toEqual([field]);
});

it("does not resolve a section id against another environment's catalog", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  // Research is on the primary; the remote has no section of that id.
  mocks.update.mockResolvedValue(
    AsyncResult.success({ threadSections: [field], threadSectionsGeneralIndex: 0 }),
  );
  const result = await _fixture.catalogs.rename(
    { environmentId: REMOTE, sectionId: "research" },
    "Lab",
  );
  expect(result).toEqual({ kind: "missing" });
  // Only the confirming write, which changes nothing on the remote.
  expect(mocks.update).toHaveBeenCalledTimes(1);
  expect(mocks.update.mock.calls[0]![0].environmentId).toBe(REMOTE);
  expect(mocks.update.mock.calls[0]![0].input.patch.threadSections).toEqual([field]);
});

it("clears an old empty stamp on the section's own environment when a thread is filed", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  setConfigs([
    ["primary", config([research])],
    ["remote", config([{ ...field, emptySince: "2020-01-01T00:00:00.000Z" }])],
  ]);
  serverAcceptsWrites();
  expect(await _fixture.catalogs.markOccupied({ environmentId: REMOTE, sectionId: "field" })).toBe(
    true,
  );
  const request = mocks.update.mock.calls[0]![0];
  expect(request.environmentId).toBe(REMOTE);
  expect(request.input.patch.threadSections).toEqual([{ ...field, environmentIds: ["remote"] }]);
});

it("marks a section created a moment ago, before this client's copy shows it", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  const fresh: ThreadSection = { id: ThreadSectionId.make("fresh"), name: "Fresh", order: 1 };
  const onServer = { threadSections: [field, fresh], threadSectionsGeneralIndex: 0 };
  mocks.update.mockImplementation(async ({ input }) => {
    if (input.patch.threadSectionsExpected.threadSections.length === 2) {
      onServer.threadSections = input.patch.threadSections;
    }
    return AsyncResult.success(onServer);
  });
  expect(await _fixture.catalogs.markOccupied({ environmentId: REMOTE, sectionId: "fresh" })).toBe(
    true,
  );
  expect(onServer.threadSections.find((entry) => entry.id === "fresh")?.environmentIds).toEqual([
    "remote",
  ]);
});

it("runs each environment's writes independently", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  let resolvePrimary!: (value: unknown) => void;
  mocks.update.mockImplementation(({ environmentId }: { environmentId: string }) =>
    environmentId === "primary"
      ? new Promise((resolve) => {
          resolvePrimary = resolve;
        })
      : Promise.resolve(
          AsyncResult.success({
            threadSections: [{ ...field, name: "Lab" }],
            threadSectionsGeneralIndex: 0,
          }),
        ),
  );
  const primaryWrite = _fixture.catalogs.rename(
    { environmentId: PRIMARY, sectionId: "research" },
    "Papers",
  );
  const remoteWrite = _fixture.catalogs.rename(
    { environmentId: REMOTE, sectionId: "field" },
    "Lab",
  );
  expect((await remoteWrite)?.kind).toBe("renamed");
  resolvePrimary(
    AsyncResult.success({
      threadSections: [{ ...research, name: "Papers" }],
      threadSectionsGeneralIndex: 0,
    }),
  );
  expect((await primaryWrite)?.kind).toBe("renamed");
});

it("cancels a cleanup queued behind another catalog write when its snapshot becomes stale", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  setConfigs([["primary", config([{ ...research, emptySince: "2020-01-01T00:00:00.000Z" }])]]);
  let resolve!: (value: unknown) => void;
  mocks.update.mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const rename = _fixture.catalogs.rename(
    { environmentId: PRIMARY, sectionId: "research" },
    "Renamed",
  );
  let current = true;
  const sweep = _fixture.catalogs.sweepEmpty(PRIMARY, {
    occupancy: new Map(),
    judge: true,
    afterDays: 1,
    isCurrent: () => current,
  });
  await Promise.resolve();
  current = false;
  resolve(
    AsyncResult.success({
      threadSections: [{ ...research, name: "Renamed", emptySince: "2020-01-01T00:00:00.000Z" }],
      threadSectionsGeneralIndex: 0,
    }),
  );
  await rename;
  expect(await sweep).toEqual([]);
  expect(mocks.update).toHaveBeenCalledTimes(1);
});

function _createFixture() {
  let _published_catalogs = undefined! as ReturnType<typeof useThreadSectionCatalogs>;

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    get catalogs() {
      return _published_catalogs;
    },
    publishCatalogs(next: typeof _published_catalogs) {
      _published_catalogs = next;
    },

    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
