import {
  render as _fixtureRender,
  type Screen,
  stubGlobal as _fixtureStubGlobal,
  fakeTimers as _fixtureFakeTimers,
  act,
} from "../../../test/render";
import { useLayoutEffect } from "react";

import { expect, it, vi } from "vite-plus/test";
import { useAutomaticPlacement } from "./useAutomaticPlacement";
import type { PlacementRow } from "./automaticPlacement";
import { useAutomaticPlacementPreference } from "./automaticPlacementPreference";

let storage: Map<string, string>;
const group = (eligible: string[]) => [
  {
    id: "general",
    rows: ["x", "a", "b"].map((key) => ({
      key,
      orderKey: key,
      eligible: eligible.includes(key),
      activityAt: 0,
      arranged: true,
    })),
  },
];
function Probe({ _fixture }: { _fixture: _Fixture }) {
  const next = useAutomaticPlacement(_fixture.input);
  useLayoutEffect(() => {
    _fixture.publishValue(next);
  });
  return null;
}
const render = async (_fixture: _Fixture) =>
  await act(async () => await _fixture.root0.rerender(<Probe _fixture={_fixture} />));
const dropRow =
  (_fixture: _Fixture) =>
  (
    groupId: string,
    order: string[],
    key: string,
    orderKeys: ReadonlyMap<string, string>,
    movedRow?: PlacementRow,
  ) =>
    _fixture.value.onManualPlacements([{ groupId, order, key, movedRow }], orderKeys);
const order = (_fixture: _Fixture) => _fixture.value.state.groups[0]?.order;
async function _setupFixture0(_fixture: _Fixture) {
  _fixture.stack.use(_fixtureFakeTimers());
  vi.setSystemTime(0);

  storage = new Map();
  _fixture.stack.use(
    _fixtureStubGlobal("localStorage", {
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
      removeItem: (key: string) => storage.delete(key),
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, val: string) => storage.set(key, val),
    }),
  );
  useAutomaticPlacementPreference.setState({ enabled: true });
  _fixture.input = { scope: "test", groups: group(["a", "b"]), openKey: null, ready: true };
  await act(async () => {
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
    await _fixture.root0.rerender(<Probe _fixture={_fixture} />);
  });
}
async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
}
it("does not prune a disconnected snapshot, and persists/reloads placement without credentials", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  await act(() => vi.advanceTimersByTimeAsync(300));
  _fixture.input = { ..._fixture.input, groups: [], ready: false };
  await render(_fixture);
  expect(order(_fixture)).toEqual(["a", "b", "x"]);
  await act(async () => await _fixture.root0.unmount());
  _fixture.input = { ..._fixture.input, groups: group(["a", "b"]), ready: true };
  await act(async () => {
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
    await _fixture.root0.rerender(<Probe _fixture={_fixture} />);
  });
  expect(order(_fixture)).toEqual(["a", "b", "x"]);
  expect(JSON.parse(storage.get("scient:sidebar:placement-order:test")!).groups).toHaveLength(1);
});
it("places a dropped thread from an offline machine by its last known activity", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  const row = (key: string, eligible: boolean, orderKey = key) => ({
    key,
    eligible,
    orderKey,
    activityAt: 0,
    arranged: true,
  });
  const groups = (r: ReturnType<typeof row>) => [
    { id: "general", rows: [row("local:x", false), r] },
  ];
  _fixture.input = { ..._fixture.input, groups: groups(row("remote:r", true)) };
  await render(_fixture);
  expect(order(_fixture)).toEqual(["remote:r", "local:x"]);
  // Offline: its stale copy says inactive, which is not believed.
  _fixture.input = {
    ..._fixture.input,
    groups: groups(row("remote:r", false)),
    frozenEnvironmentIds: ["remote"],
  };
  await render(_fixture);
  await act(() =>
    dropRow(_fixture)("general", ["local:x", "remote:r"], "remote:r", new Map([["remote:r", "z"]])),
  );
  expect(_fixture.value.state.groups[0]!.aside).toEqual(["remote:r"]);
  // Back online and still active, it stays where it was dropped.
  _fixture.input = {
    ..._fixture.input,
    groups: groups(row("remote:r", true, "z")),
    frozenEnvironmentIds: [],
  };
  await render(_fixture);
  expect(order(_fixture)).toEqual(["local:x", "remote:r"]);
});
it("continues working with corrupt or unavailable local storage", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  await act(async () => await _fixture.root0.unmount());
  storage.set("scient:sidebar:placement-order:test", "{broken");
  await act(async () => {
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: document.createElement("div"), router: false }),
    );
    await _fixture.root0.rerender(<Probe _fixture={_fixture} />);
  });
  expect(order(_fixture)).toEqual(["a", "b", "x"]);
  window.localStorage.setItem = () => {
    throw Error("quota");
  };
  await act(() => dropRow(_fixture)("general", ["x", "a", "b"], "x", new Map()));
  expect(order(_fixture)).toEqual(["x", "a", "b"]);
});

it("turning off while disconnected and paused still discards old review deadlines", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  _fixture.input = { ..._fixture.input, groups: group(["b"]), openKey: "a" };
  await render(_fixture);
  _fixture.input = { ..._fixture.input, openKey: null };
  await render(_fixture);
  await act(() => _fixture.value.onInteractionChange(true));
  _fixture.input = { ..._fixture.input, ready: false };
  await render(_fixture);
  await act(() => useAutomaticPlacementPreference.getState().setEnabled(false));
  await act(() => useAutomaticPlacementPreference.getState().setEnabled(true));
  _fixture.input = { ..._fixture.input, ready: true };
  await render(_fixture);
  await act(() => _fixture.value.onInteractionChange(false));
  expect(order(_fixture)).toEqual(["b", "x", "a"]);
});

it("preserves an acknowledged manual drop while its old shell value is still rendered", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  await act(() => _fixture.value.onInteractionChange(true));
  await act(() => dropRow(_fixture)("general", ["b", "a", "x"], "b", new Map([["b", "0"]])));
  await act(() => _fixture.value.onInteractionChange(false));
  expect(order(_fixture)).toEqual(["b", "a", "x"]);
  _fixture.input = {
    ..._fixture.input,
    groups: [
      {
        id: "general",
        rows: group(["a", "b"])[0]!.rows.map((row) =>
          row.key === "b" ? { ...row, orderKey: "0" } : row,
        ),
      },
    ],
  };
  await render(_fixture);
  expect(order(_fixture)).toEqual(["b", "a", "x"]);
});
it("keeps a newly woken shelf row in its chosen slot until its membership and key arrive, and prunes a deletion", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  _fixture.input = { ..._fixture.input, knownKeys: ["x", "a", "b", "shelf"] };
  await render(_fixture);
  await act(() => _fixture.value.onInteractionChange(true));
  await act(() =>
    dropRow(_fixture)("general", ["a", "shelf", "b", "x"], "shelf", new Map([["shelf", "ab"]]), {
      key: "shelf",
      eligible: false,
      orderKey: null,
      activityAt: 0,
      arranged: false,
    }),
  );
  await act(() => _fixture.value.onInteractionChange(false));
  expect(order(_fixture)).toEqual(["a", "shelf", "b", "x"]);
  const withShelf = (orderKey: string | null) => [
    {
      id: "general",
      rows: [
        ...group(["a", "b"])[0]!.rows,
        // The server's un-settle time is later than the one the drop recorded.
        { key: "shelf", eligible: false, orderKey, activityAt: 5, arranged: orderKey !== null },
      ],
    },
  ];
  _fixture.input = { ..._fixture.input, groups: withShelf(null) };
  await render(_fixture);
  expect(order(_fixture)).toEqual(["a", "shelf", "b", "x"]);
  _fixture.input = { ..._fixture.input, groups: withShelf("ab") };
  await render(_fixture);
  expect(order(_fixture)).toEqual(["a", "shelf", "b", "x"]);
  _fixture.input = { ..._fixture.input, knownKeys: ["x", "a", "b"], groups: group(["a", "b"]) };
  await render(_fixture);
  expect(order(_fixture)).not.toContain("shelf");
});

it("keeps unrelated active positions when a bulk drop's shell echoes precede its command result", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
  await _setupFixture0(_fixture);

  await act(() => _fixture.value.onInteractionChange(true));
  const assignments = new Map([
    ["x", "d"],
    ["a", "m"],
    ["b", "t"],
  ]);
  _fixture.input = {
    ..._fixture.input,
    groups: [
      {
        id: "general",
        rows: group(["a", "b"])[0]!.rows.map((row) => ({
          ...row,
          orderKey: assignments.get(row.key)!,
        })),
      },
    ],
  };
  await render(_fixture);
  await act(() => dropRow(_fixture)("general", ["a", "x", "b"], "b", assignments));
  await act(() => _fixture.value.onInteractionChange(false));
  expect(order(_fixture)).toEqual(["a", "x", "b"]);
  expect(_fixture.value.state.groups[0]!.upper).toEqual(["a"]);
  expect(_fixture.value.state.groups[0]!.aside).toEqual(["b"]);
});

function _createFixture() {
  let _published_value = undefined! as ReturnType<typeof useAutomaticPlacement>;

  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    input: undefined! as Parameters<typeof useAutomaticPlacement>[0],
    get value() {
      return _published_value;
    },
    publishValue(next: typeof _published_value) {
      _published_value = next;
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
