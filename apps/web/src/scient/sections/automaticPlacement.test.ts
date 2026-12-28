import { expect, it } from "vitest";
import {
  EMPTY_PLACEMENT,
  displayedPlacementOrders,
  manualOrderForPlacement,
  manuallyPlaceThread,
  readPlacement,
  reconcilePlacement,
  type PlacementInput,
  type PlacementState,
} from "./automaticPlacement";
/** Fixed activity per row that falls in canonical order, so an untouched list keeps that order. */
const still = (key: string) => ({
  activityAt: 10 - "hxarybscnt".indexOf(key.at(-1)!),
  arranged: false,
});
const rows = (order: string[], eligible: string[]): PlacementInput[] => [
  {
    id: "general",
    rows: order.map((key) => ({
      ...still(key),
      key,
      eligible: eligible.includes(key),
      orderKey: key,
    })),
  },
];
const update = (state: PlacementState, eligible: string[], open: string | null = null, now = 0) =>
  reconcilePlacement(state, rows(["x", "a", "b", "c"], eligible), open, now);
const order = (state: PlacementState) => state.groups[0]!.order;
it("seeds equal priority, appends arrivals, and leaves eligible transitions stable", () => {
  const first = update(EMPTY_PLACEMENT, ["a"]);
  expect(order(first)).toEqual(["a", "x", "b", "c"]);
  const second = update(first, ["a", "b"]);
  expect(order(second)).toEqual(["a", "b", "x", "c"]);
  expect(update(second, ["a", "b"])).toBe(second);
});
it("holds read completion while open, then demotes exactly three seconds after leaving", () => {
  let state = update(update(EMPTY_PLACEMENT, ["a", "b"]), ["b"], "a");
  expect(order(state)).toEqual(["a", "b", "x", "c"]);
  state = update(state, ["b"], null, 50);
  expect(state.pending).toEqual([{ key: "a", dueAt: 3050 }]);
  expect(order(update(state, ["b"], null, 3049))).toEqual(["a", "b", "x", "c"]);
  expect(order(update(state, ["b"], null, 3050))).toEqual(["b", "a", "x", "c"]);
});
const drop = (state: PlacementState, displayed: string[], key: string, eligible: string[]) =>
  manuallyPlaceThread(state, "general", displayed, key, rows(["x", "a", "b", "c"], eligible));
it("sets aside an active thread dropped below inactive ones; arrivals still take the top", () => {
  let state = drop(update(EMPTY_PLACEMENT, ["a"]), ["x", "b", "c", "a"], "a", ["a"]);
  expect(state.groups[0]!.aside).toEqual(["a"]);
  state = update(state, ["a", "b"]);
  expect(order(state)).toEqual(["b", "x", "c", "a"]);
  // Going inactive ends the set-aside in place; the next activation rejoins the block.
  state = update(state, ["b"]);
  expect(order(state)).toEqual(["b", "x", "c", "a"]);
  expect(state.groups[0]!.aside).toEqual([]);
  expect(order(update(state, ["a", "b"]))).toEqual(["b", "a", "x", "c"]);
});
it("classifies a drop made on another device like a local one", () => {
  // `a` carries the order key another window wrote; `keys` is the resulting canonical order.
  const moved = (keys: string[], eligible: string[], aKey: string) =>
    reconcileWith(keys, eligible, (key) => (key === "a" ? aKey : key));
  let reconcileState = update(EMPTY_PLACEMENT, ["a"]);
  function reconcileWith(keys: string[], eligible: string[], orderKey: (key: string) => string) {
    reconcileState = reconcilePlacement(
      reconcileState,
      [
        {
          id: "general",
          rows: keys.map((key) => ({
            ...still(key),
            key,
            eligible: eligible.includes(key),
            orderKey: orderKey(key),
            arranged: orderKey(key) !== key,
          })),
        },
      ],
      null,
      0,
    );
    return reconcileState;
  }
  // Another window drags working a below inactive x, b and c: it is set aside here too.
  expect(moved(["x", "b", "c", "a"], ["a"], "z").groups[0]!.aside).toEqual(["a"]);
  expect(order(moved(["x", "b", "c", "a"], ["a", "b"], "z"))).toEqual(["b", "x", "c", "a"]);
  // Dragged back to the top elsewhere, it rejoins the block.
  const back = moved(["a", "b", "x", "c"], ["a", "b"], "0").groups[0]!;
  expect(back.upper).toEqual(["a", "b"]);
  expect(back.aside).toEqual([]);
});

it("does not re-form the block for a thread that both arrives and is dropped elsewhere", () => {
  const snapshot = (eligible: string[], bKey = "b") => [
    {
      id: "general",
      rows: ["x", "a", "y", "b"].map((key) => ({
        ...still(key),
        key,
        eligible: eligible.includes(key),
        orderKey: key === "b" ? bKey : key,
        arranged: key === "b" && bKey !== "b",
      })),
    },
  ];
  let state = reconcilePlacement(EMPTY_PLACEMENT, snapshot(["a"]), null, 0);
  // x is deliberately held above active a.
  state = manuallyPlaceThread(state, "general", ["x", "a", "y", "b"], "x", snapshot(["a"]));
  // Another window drops b, now active, below y.
  state = reconcilePlacement(state, snapshot(["a", "b"], "z"), null, 0);
  expect(order(state)).toEqual(["x", "a", "y", "b"]);
  expect(state.groups[0]!.aside).toEqual(["b"]);
});

it("manual movement cancels review grace and stays put on ordinary updates", () => {
  let state = update(update(EMPTY_PLACEMENT, ["a", "b"]), ["b"], "a");
  state = update(state, ["b"], null, 10);
  state = manuallyPlaceThread(
    state,
    "general",
    ["b", "x", "c", "a"],
    "a",
    rows(["x", "a", "b", "c"], ["b"]),
  );
  expect(state.pending).toEqual([]);
  expect(order(update(state, ["b"], null, 5000))).toEqual(["b", "x", "c", "a"]);
});
it("renders what reconciliation will commit, holding unacknowledged keys and paused rows", () => {
  const state = update(EMPTY_PLACEMENT, []);
  const shown = (input: PlacementInput[], live = true) =>
    displayedPlacementOrders(state, input, null, 0, () => false, live).get("general");
  // A known row's activation and an arrival in the same snapshot.
  const batch = rows(["x", "a", "b", "c", "n"], ["b", "n"]);
  expect(shown(batch)).toEqual(order(reconcilePlacement(state, batch, null, 0)));
  expect(shown(batch)).toEqual(["b", "n", "x", "a", "c"]);
  // A shell still carrying a pre-drop key is not a remote move.
  const promoted = update(EMPTY_PLACEMENT, ["b"]);
  const stale = rows(["x", "a", "b", "c"], ["b"]).map((group) => ({
    ...group,
    rows: group.rows.map((row) => (row.key === "b" ? { ...row, orderKey: "0" } : row)),
  }));
  expect(
    displayedPlacementOrders(promoted, stale, null, 0, () => false, true).get("general"),
  ).toEqual(["b", "x", "a", "c"]);
  // Paused or not ready: known rows hold; an unseen row joins its canonical neighbours.
  expect(shown(batch, false)).toEqual(["x", "a", "b", "c", "n"]);
});
it("judges a drop by the rows the user saw, not rows a filter hides", () => {
  const current = rows(["h", "x", "a"], ["a"]);
  const state: PlacementState = {
    groups: [
      { id: "general", rows: current[0]!.rows, order: ["h", "x", "a"], upper: [], aside: ["a"] },
    ],
    pending: [],
  };
  const dropped = manuallyPlaceThread(state, "general", ["a", "x"], "a", current);
  expect(order(dropped)).toEqual(["h", "a", "x"]);
  expect(dropped.groups[0]!.upper).toEqual(["a"]);
  expect(dropped.groups[0]!.aside).toEqual([]);
});
it("isolates sections/environments, prunes absent membership, and revalidates restart timers", () => {
  const input = [
    ...rows(["x", "a"], ["a"]),
    { id: "section", rows: rows(["remote:a", "local:a"], ["local:a"])[0]!.rows },
  ];
  const state = reconcilePlacement(EMPTY_PLACEMENT, input, null, 0);
  expect(state.groups[1]!.order).toEqual(["local:a", "remote:a"]);
  const loaded = readPlacement(
    JSON.parse(JSON.stringify({ ...state, pending: [{ key: "a", dueAt: 12 }] })),
  );
  expect(loaded.pending).toEqual([]);
  expect(loaded.groups).toEqual(state.groups);
  expect(reconcilePlacement(loaded, rows(["x"], []), null, 0).groups).toHaveLength(1);
  expect(readPlacement({ groups: [{ id: "bad", rows: [null], order: [4], upper: [4] }] })).toEqual(
    EMPTY_PLACEMENT,
  );
  // Placement saved before set-aside existed still loads.
  const legacy = {
    groups: [{ id: "g", rows: [{ ...still("a"), key: "a", eligible: true, orderKey: null }] }],
  };
  expect(
    readPlacement({ groups: [{ ...legacy.groups[0], order: ["a"], upper: ["a"] }] }).groups[0],
  ).toMatchObject({ order: ["a"], upper: ["a"], aside: [] });
});
it("holds an unsynchronized environment's rows at their last known state", () => {
  const general = (eligible: string[], keys = ["local:a", "remote:r", "local:b", "remote:s"]) =>
    [
      {
        id: "general",
        rows: keys.map((key) => ({
          ...still(key),
          key,
          eligible: eligible.includes(key),
          orderKey: null,
        })),
      },
    ] satisfies PlacementInput[];
  const remoteFrozen = (key: string) => key.startsWith("remote:");
  let state = reconcilePlacement(EMPTY_PLACEMENT, general(["remote:r"]), null, 0);
  expect(order(state)).toEqual(["remote:r", "local:a", "local:b", "remote:s"]);
  // A stale copy says r stopped and s started; neither is believed while remote is frozen.
  // Local work still rises, below r's last known activity.
  state = reconcilePlacement(state, general(["remote:s", "local:b"]), null, 10, remoteFrozen);
  expect(order(state)).toEqual(["remote:r", "local:b", "local:a", "remote:s"]);
  // A frozen environment whose threads are missing keeps them in place.
  const missing = reconcilePlacement(
    state,
    general(["local:b"], ["local:a", "local:b"]),
    null,
    20,
    remoteFrozen,
  );
  expect(order(missing)).toEqual(order(state));
  // A local drop meanwhile keeps them too.
  const dropped = manuallyPlaceThread(
    missing,
    "general",
    ["local:a", "local:b"],
    "local:a",
    general(["local:b"], ["local:a", "local:b"]),
    remoteFrozen,
  );
  expect(dropped.groups[0]!.rows.map((row) => row.key)).toEqual([
    "local:a",
    "local:b",
    "remote:r",
    "remote:s",
  ]);
  expect(dropped.groups[0]!.upper).toContain("remote:r");
  // So does a frozen environment's own section that is missing entirely.
  const remoteSection = { id: "section@remote", rows: rows(["remote:t"], ["remote:t"])[0]!.rows };
  const withSection = reconcilePlacement(EMPTY_PLACEMENT, [remoteSection], null, 0);
  expect(reconcilePlacement(withSection, [], null, 5, remoteFrozen).groups).toEqual(
    withSection.groups,
  );
  expect(reconcilePlacement(withSection, [], null, 5).groups).toEqual([]);
  // ...unless its thread is now listed elsewhere: it is never held in two places.
  const listedElsewhere = reconcilePlacement(
    withSection,
    [{ id: "general", rows: [{ ...still("t"), key: "remote:t", eligible: true, orderKey: null }] }],
    null,
    5,
    remoteFrozen,
  );
  expect(listedElsewhere.groups.map((group) => group.id)).toEqual(["general"]);
  // A carried section keeps its threads' review deadlines.
  const remoteRead = { ...remoteSection, rows: [{ ...remoteSection.rows[0]!, eligible: false }] };
  let reading = reconcilePlacement(withSection, [remoteRead], "remote:t", 1);
  reading = reconcilePlacement(reading, [remoteRead], null, 2);
  expect(reconcilePlacement(reading, [], null, 10, remoteFrozen).pending).toEqual([
    { key: "remote:t", dueAt: 3002 },
  ]);
  // A frozen thread's review deadline waits: it does not depart while its machine is away.
  let held = reconcilePlacement(EMPTY_PLACEMENT, general(["remote:r"]), null, 0);
  held = reconcilePlacement(held, general([]), "remote:r", 1);
  held = reconcilePlacement(held, general([]), null, 2);
  expect(held.pending).toEqual([{ key: "remote:r", dueAt: 3002 }]);
  const away = reconcilePlacement(held, general(["local:b"]), null, 9000, remoteFrozen);
  expect(away.groups[0]!.upper).toContain("remote:r");
  expect(away.pending).toEqual([{ key: "remote:r", dueAt: 3002 }]);
  // Back online, the elapsed deadline applies.
  expect(reconcilePlacement(away, general(["local:b"]), null, 9001).groups[0]!.upper).toEqual([
    "local:b",
  ]);
  // Once live again its rows are judged from current data.
  expect(order(reconcilePlacement(missing, general(["local:b"]), null, 30))).toEqual([
    "local:b",
    "remote:r",
    "local:a",
    "remote:s",
  ]);
});

type Live = { key: string; at: number; working?: boolean; arranged?: boolean };
/** Canonical (creation) order, as the sidebar passes it. */
const threads = (...list: Live[]): PlacementInput[] => [
  {
    id: "general",
    rows: list.map(({ key, at, working = false, arranged = false }) => ({
      key,
      eligible: working,
      orderKey: arranged ? key : null,
      activityAt: at,
      arranged,
    })),
  },
];
const settle = (state: PlacementState, input: PlacementInput[], now = 0) =>
  reconcilePlacement(state, input, null, now);

it("starts from last activity rather than creation", () => {
  const input = threads({ key: "new", at: 30 }, { key: "mid", at: 20 }, { key: "old", at: 90 });
  const seeded = settle(EMPTY_PLACEMENT, input);
  expect(order(seeded)).toEqual(["old", "new", "mid"]);
});
it("lifts threads that ran and were read while the view was hidden or closed", () => {
  const before = settle(
    EMPTY_PLACEMENT,
    threads(
      { key: "busy", at: 40, working: true },
      { key: "new", at: 30 },
      { key: "mid", at: 20 },
      { key: "old", at: 10 },
    ),
  );
  const after = threads(
    { key: "busy", at: 40, working: true },
    { key: "new", at: 30 },
    { key: "mid", at: 60 },
    { key: "old", at: 70 },
  );
  // Through storage, as after closing the app, and from the first render.
  const loaded = readPlacement(JSON.parse(JSON.stringify(before)));
  expect(
    displayedPlacementOrders(loaded, after, null, 0, () => false, true).get("general"),
  ).toEqual(["busy", "old", "mid", "new"]);
  const caughtUp = settle(loaded, after);
  expect(order(caughtUp)).toEqual(["busy", "old", "mid", "new"]);
  expect(settle(caughtUp, after)).toBe(caughtUp);
  // A frozen environment's copy is stale either way, so nothing moves on it.
  expect(order(reconcilePlacement(loaded, after, null, 0, () => true))).toEqual(order(before));
});
it("reseeds positions saved before activity was recorded", () => {
  const saved = {
    groups: [
      {
        id: "general",
        rows: ["new", "old"].map((key) => ({ key, eligible: false, orderKey: null })),
        order: ["new", "old"],
        upper: [],
        aside: [],
      },
    ],
  };
  const input = threads({ key: "new", at: 10 }, { key: "old", at: 90 });
  expect(order(settle(readPlacement(saved), input))).toEqual(["old", "new"]);
});
it("keeps an arranged thread under the one it was dropped below, or on top", () => {
  const input = threads(
    { key: "top", at: 1, arranged: true },
    { key: "new", at: 30 },
    { key: "old", at: 90 },
    { key: "dropped", at: 2, arranged: true },
  );
  expect(order(settle(EMPTY_PLACEMENT, input))).toEqual(["top", "old", "dropped", "new"]);
});
it("a drop elsewhere wins over earlier missed activity, and later activity over the drop", () => {
  const before = settle(
    EMPTY_PLACEMENT,
    threads({ key: "a", at: 30 }, { key: "b", at: 20 }, { key: "c", at: 10 }),
  );
  const dropped = (arranged: boolean) => {
    const input = threads({ key: "a", at: 30 }, { key: "b", at: 20 }, { key: "c", at: 50 });
    return [
      {
        ...input[0]!,
        rows: input[0]!.rows.map((row) =>
          row.key === "c" ? { ...row, orderKey: "z", arranged } : row,
        ),
      },
    ];
  };
  expect(order(settle(before, dropped(true)))).toEqual(["a", "b", "c"]);
  expect(order(settle(before, dropped(false)))).toEqual(["c", "a", "b"]);
});
it("places a thread first seen inactive by its activity, not its age", () => {
  const before = settle(EMPTY_PLACEMENT, threads({ key: "a", at: 30 }, { key: "b", at: 10 }));
  const joined = threads({ key: "a", at: 30 }, { key: "b", at: 10 }, { key: "woken", at: 20 });
  expect(order(settle(before, joined))).toEqual(["a", "woken", "b"]);
});

it("keeps remembered places when the list is briefly empty", () => {
  const input = threads({ key: "a", at: 30 }, { key: "b", at: 20 }, { key: "c", at: 10 });
  const read = settle(settle(EMPTY_PLACEMENT, input), [
    { ...input[0]!, rows: input[0]!.rows.map((row) => ({ ...row, eligible: row.key === "c" })) },
  ]);
  const lifted = settle(settle(read, input), input, 3_000);
  expect(order(lifted)).toEqual(["c", "a", "b"]);
  expect(order(settle(settle(lifted, threads()), input))).toEqual(["c", "a", "b"]);
  // Nothing is remembered for a row now listed in another section.
  const moved = settle(lifted, [...threads(), { ...threads({ key: "c", at: 10 })[0]!, id: "s" }]);
  expect(moved.groups[0]!.rows.map((row) => row.key)).toEqual(["a", "b"]);
});
it("keeps a drop when the server's un-settle time arrives after it", () => {
  const before = settle(EMPTY_PLACEMENT, threads({ key: "a", at: 30 }, { key: "b", at: 20 }));
  const shelf = (at: number) =>
    threads({ key: "a", at: 30 }, { key: "shelf", at, arranged: true }, { key: "b", at: 20 });
  const dropped = manuallyPlaceThread(before, "general", ["a", "shelf", "b"], "shelf", shelf(40));
  expect(order(settle(dropped, shelf(40.5)))).toEqual(["a", "shelf", "b"]);
});
it("orders missed runs and unseen threads as a fresh start would", () => {
  const hidden = settle(EMPTY_PLACEMENT, threads({ key: "mid", at: 30 }, { key: "old", at: 10 }));
  const after = threads({ key: "new", at: 100 }, { key: "mid", at: 30 }, { key: "old", at: 90 });
  expect(order(settle(hidden, after))).toEqual(["new", "old", "mid"]);
  expect(order(settle(EMPTY_PLACEMENT, after))).toEqual(["new", "old", "mid"]);
  // A machine that comes back with an older run does not jump over newer local work.
  const back = threads({ key: "mid", at: 30 }, { key: "old", at: 15 });
  expect(order(settle(hidden, back))).toEqual(["mid", "old"]);
});
it("does not split a dragged thread from the one it was dropped under", () => {
  const rows = [
    { key: "a", at: 30 },
    { key: "dropped", at: 1, arranged: true },
    { key: "b", at: 20 },
  ];
  const before = settle(EMPTY_PLACEMENT, threads(...rows));
  const joined = threads(...rows, { key: "incoming", at: 15 });
  expect(order(settle(before, joined))).toEqual(["a", "dropped", "b", "incoming"]);
  // Under a thread that is working now, it starts the inactive ones.
  const working = threads(
    { key: "new", at: 30 },
    { key: "busy", at: 20, working: true },
    { key: "dropped", at: 1, arranged: true },
  );
  expect(order(settle(EMPTY_PLACEMENT, working))).toEqual(["busy", "dropped", "new"]);
});
it("a drop at the top survives a fresh start", () => {
  const at = { a: 30, b: 20, c: 90, x: 10 };
  const rows = (keys: string[], arranged?: string) =>
    threads(
      ...keys.map((key) => ({
        key,
        at: at[key as keyof typeof at],
        arranged: key === arranged,
      })),
    );
  const canonical = ["a", "b", "c", "x"];
  const shown = order(settle(EMPTY_PLACEMENT, rows(canonical)));
  expect(shown).toEqual(["c", "a", "b", "x"]);
  const saved = manualOrderForPlacement(canonical, ["x", "c", "a", "b"], "x");
  expect(order(settle(EMPTY_PLACEMENT, rows(saved, "x")))).toEqual(["x", "c", "a", "b"]);
});
it("keeps threads the user set aside when positions saved without activity reseed", () => {
  const saved = {
    groups: [
      {
        id: "general",
        rows: [
          { key: "a", eligible: false, orderKey: null },
          { key: "x", eligible: true, orderKey: "m" },
        ],
        order: ["a", "x"],
        upper: [],
        aside: ["x"],
      },
    ],
  };
  const input = threads({ key: "a", at: 10 }, { key: "x", at: 90, working: true });
  const reseeded = settle(readPlacement(saved), input);
  expect(order(reseeded)).toEqual(["a", "x"]);
  expect(reseeded.groups[0]!.aside).toEqual(["x"]);
});

it("places a drop made elsewhere below a thread first seen with it, or with its key unchanged", () => {
  const before = settle(
    EMPTY_PLACEMENT,
    threads({ key: "a", at: 30 }, { key: "b", at: 20 }, { key: "x", at: 90 }),
  );
  expect(order(before)).toEqual(["x", "a", "b"]);
  const elsewhere = threads(
    { key: "new", at: 100 },
    { key: "x", at: 90, arranged: true },
    { key: "a", at: 30 },
    { key: "b", at: 20 },
  );
  expect(order(settle(before, elsewhere))).toEqual(["new", "x", "a", "b"]);
  // Dropped back between the same rows: only the arrangement is new.
  const keyed = (arranged: boolean) => {
    const [group] = threads(
      { key: "a", at: 30 },
      { key: "x", at: 90, arranged: true },
      { key: "b", at: 20 },
    );
    const rows = group!.rows.map((row) => (row.key === "x" ? { ...row, arranged } : row));
    return [{ ...group!, rows }];
  };
  const ran = settle(EMPTY_PLACEMENT, keyed(false));
  expect(order(ran)).toEqual(["x", "a", "b"]);
  expect(order(settle(ran, keyed(true)))).toEqual(["a", "x", "b"]);
});
it("keeps an older save's set-aside rows until their machine lists them", () => {
  const saved = readPlacement({
    groups: [
      {
        id: "general",
        rows: ["a", "x"].map((key) => ({ key, eligible: key === "x", orderKey: null })),
        order: ["a", "x"],
        upper: [],
        aside: ["x"],
      },
    ],
  });
  const offline = reconcilePlacement(saved, threads(), null, 0, () => true);
  const partly = reconcilePlacement(offline, threads({ key: "a", at: 10 }), null, 0, (key) =>
    key.startsWith("x"),
  );
  // Through a restart as well.
  const loaded = readPlacement(JSON.parse(JSON.stringify(partly)));
  const live = threads({ key: "a", at: 10 }, { key: "x", at: 90, working: true });
  expect(order(settle(loaded, live))).toEqual(["a", "x"]);
  // Dragging another thread meanwhile does not forget it.
  const two = (working: string[]) =>
    threads(
      { key: "a", at: 20 },
      { key: "b", at: 10 },
      ...working.map((key) => ({ key, at: 90, working: true })),
    );
  const waiting = reconcilePlacement(saved, two([]), null, 0, (key) => key === "x");
  const dragged = manuallyPlaceThread(waiting, "general", ["b", "a"], "b", two([]));
  expect(order(settle(dragged, two(["x"])))).toEqual(["b", "x", "a"]);
  // Gone for good once its machine is live without it.
  expect(settle(loaded, threads({ key: "a", at: 10 })).groups[0]!.aside).toEqual([]);
});

it("raises a thread that was dragged down elsewhere and has started working since", () => {
  const before = settle(EMPTY_PLACEMENT, threads({ key: "a", at: 30 }, { key: "x", at: 10 }));
  const now = (arranged: boolean) => [
    {
      id: "general",
      rows: [
        { key: "a", eligible: false, orderKey: null, activityAt: 30, arranged: false },
        { key: "x", eligible: true, orderKey: "z", activityAt: 90, arranged },
      ],
    },
  ];
  expect(order(settle(before, now(false)))).toEqual(["x", "a"]);
  // Already working when it was dragged down: it stays there.
  expect(settle(before, now(true)).groups[0]).toMatchObject({ order: ["a", "x"], aside: ["x"] });
});
