import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import {
  EMPTY_PLACEMENT,
  displayedPlacementOrders,
  manuallyPlaceThread,
  readPlacement,
  reconcilePlacement,
  type PlacementInput,
  type PlacementRow,
} from "./automaticPlacement";
import { useAutomaticPlacementPreference } from "./automaticPlacementPreference";

function load(key: string) {
  try {
    return readPlacement(JSON.parse(window.localStorage.getItem(key) ?? "null"));
  } catch {
    return EMPTY_PLACEMENT;
  }
}

export interface ManualPlacement {
  readonly groupId: string;
  /** The rows the user saw, with this one where it was dropped. */
  readonly order: readonly string[];
  readonly key: string;
  readonly movedRow?: PlacementRow | undefined;
}

/** A row as its server will report it once its new order key is saved. */
function withKey(row: PlacementRow, orderKeys: ReadonlyMap<string, string>): PlacementRow {
  const orderKey = orderKeys.get(row.key);
  return orderKey === undefined ? row : { ...row, orderKey, arranged: true };
}

type SavedPlacement = { key: string; state: ReturnType<typeof load> };
type PlacementAction =
  | { type: "disabled"; key: string }
  | {
      type: "snapshot";
      key: string;
      groups: readonly PlacementInput[];
      openKey: string | null;
      now: number;
      isFrozen: (key: string) => boolean;
    }
  | { type: "manual"; saved: SavedPlacement };

function reduceSavedPlacement(previous: SavedPlacement, action: PlacementAction): SavedPlacement {
  if (action.type === "manual") return action.saved;
  const state =
    action.type === "disabled"
      ? EMPTY_PLACEMENT
      : reconcilePlacement(
          previous.key === action.key ? previous.state : load(action.key),
          action.groups,
          action.openKey,
          action.now,
          action.isFrozen,
        );
  return previous.key === action.key && previous.state === state
    ? previous
    : { key: action.key, state };
}

export function useAutomaticPlacement(input: {
  readonly scope: string;
  readonly groups: readonly PlacementInput[];
  readonly openKey: string | null;
  readonly ready: boolean;
  readonly paused?: boolean;
  readonly knownKeys?: readonly string[];
  /** Environments without a live thread list; their rows keep their last known state. */
  readonly frozenEnvironmentIds?: readonly string[];
}) {
  const enabled = useAutomaticPlacementPreference((state) => state.enabled);
  const storageKey = `scient:sidebar:placement-order:${input.scope}`;
  const [saved, dispatchPlacement] = useReducer(reduceSavedPlacement, storageKey, (key) => ({
    key,
    state: load(key),
  }));
  const [interactionPaused, setPaused] = useState(false);
  const paused = interactionPaused || input.paused === true;
  const [clock, setClock] = useState(() => Date.now());
  // Shell updates that do not change placement must not reset timers or write storage.
  const signature = JSON.stringify(input.groups);
  const groups = JSON.parse(signature) as PlacementInput[];
  const knownSignature = JSON.stringify(input.knownKeys ?? null);
  const knownKeys = (() => {
    const keys = JSON.parse(knownSignature) as string[] | null;
    return keys === null ? null : new Set(keys);
  })();
  const frozenSignature = JSON.stringify(input.frozenEnvironmentIds ?? []);
  const isFrozen = (() => {
    const frozen = new Set(JSON.parse(frozenSignature) as string[]);
    return (key: string) =>
      frozen.size > 0 && frozen.has(parseScopedThreadKey(key)?.environmentId ?? "");
  })();
  const state = !enabled || saved.key !== storageKey ? EMPTY_PLACEMENT : saved.state;
  // Reconciliation commits in a layout effect; render shows its result from the first commit.
  const orders = enabled
    ? displayedPlacementOrders(
        state,
        groups,
        input.openKey,
        clock,
        isFrozen,
        input.ready && !paused,
      )
    : new Map<string, readonly string[]>();
  const writes = useRef(new Map<string, { before: PlacementRow; after: string }>());
  const moves = useRef(
    new Map<string, { before: string | null; after: string; row: PlacementRow }>(),
  );
  const latest = useRef({ ...input, groups, state, storageKey, enabled, isFrozen });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest ref holding current placement inputs for timers
  useLayoutEffect(() => {
    latest.current = { ...input, groups, state, storageKey, enabled, isFrozen };
  });

  // Reconcile synchronized external snapshots before paint. Transient renderer updates
  // keep the same signature, so neither this reconciliation nor persistence repeats.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles optimistic writes and moves with the incoming groups snapshot into the placement reducer
  useLayoutEffect(() => {
    if (!enabled) {
      writes.current.clear();
      moves.current.clear();
      dispatchPlacement({ type: "disabled", key: storageKey });
      return;
    }
    if (paused || !input.ready) return;
    if (saved.key !== storageKey) {
      writes.current.clear();
      moves.current.clear();
    }
    if (knownKeys !== null)
      for (const key of writes.current.keys()) if (!knownKeys.has(key)) writes.current.delete(key);
    const now = Math.max(clock, Date.now());
    // Successful commands precede shell delivery. Bridge only their old value;
    // the matching echo or a newer external value releases the bridge.
    let synchronized = groups.map((group) => ({
      ...group,
      rows: group.rows.map((row) => {
        const write = writes.current.get(row.key);
        if (!write) return row;
        // A drop that kept its key shows only as a renewed arrangement, which newer activity ends.
        const echoed =
          write.before.orderKey === write.after
            ? row.arranged || row.activityAt !== write.before.activityAt
            : row.orderKey !== write.before.orderKey;
        if (echoed) {
          writes.current.delete(row.key);
          return row;
        }
        return { ...row, orderKey: write.after, arranged: true };
      }),
    }));
    for (const [key, move] of moves.current) {
      const source = synchronized.find((group) => group.rows.some((row) => row.key === key));
      if (
        (knownKeys !== null && !knownKeys.has(key)) ||
        (source !== undefined && source.id !== move.before) ||
        (source === undefined && move.before !== null)
      ) {
        moves.current.delete(key);
        continue;
      }
      const row = source?.rows.find((row) => row.key === key) ?? move.row;
      synchronized = synchronized.map((group) => ({
        ...group,
        rows: [
          ...group.rows.filter((entry) => entry.key !== key),
          ...(group.id === move.after ? [row] : []),
        ],
      }));
    }
    dispatchPlacement({
      type: "snapshot",
      key: storageKey,
      groups: synchronized,
      openKey: input.openKey,
      now,
      isFrozen,
    });
  }, [
    clock,
    enabled,
    groups,
    input.openKey,
    input.ready,
    isFrozen,
    knownKeys,
    saved.key,
    paused,
    storageKey,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- arms a timer that advances the placement clock at the next pending deadline
  useEffect(() => {
    if (!enabled || !input.ready || paused) return;
    // A frozen row's deadline waits for its environment, so it never arms the timer.
    const deadlines = state.pending.flatMap((entry) =>
      entry.dueAt === null || isFrozen(entry.key) ? [] : [entry.dueAt],
    );
    if (deadlines.length === 0) return;
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      Math.max(0, Math.min(...deadlines) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [enabled, input.ready, isFrozen, paused, state.pending]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists placement groups to localStorage on a debounce timer
  useEffect(() => {
    if (!enabled || !input.ready || paused) return;
    const timer = window.setTimeout(() => {
      try {
        window.localStorage.setItem(storageKey, JSON.stringify({ groups: state.groups }));
      } catch {
        /* Placement works in memory without storage. */
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [enabled, input.ready, paused, state.groups, storageKey]);

  /** Rows dropped together: each is placed in the order the ones before it left. */
  const onManualPlacements = useStableCallback(
    (drops: readonly ManualPlacement[], orderKeys: ReadonlyMap<string, string>) => {
      const current = latest.current;
      if (!current.enabled || drops.length === 0) return;
      const listed = current.groups.flatMap((group) => group.rows);
      const placed = drops.map((drop) => ({
        ...drop,
        row: drop.movedRow ?? listed.find((row) => row.key === drop.key),
      }));
      const movedKeys = new Set(drops.map((drop) => drop.key));
      for (const [id, after] of orderKeys) {
        const before =
          listed.find((row) => row.key === id) ?? placed.find((drop) => drop.key === id)?.row;
        if (before && (before.orderKey !== after || !before.arranged))
          writes.current.set(id, { before, after });
      }
      for (const { groupId, key, row } of placed) {
        const source = current.groups.find((group) => group.rows.some((row) => row.key === key));
        // Until its membership arrives, the bridged row already carries its assigned key.
        if (row && source?.id !== groupId)
          moves.current.set(key, {
            before: source?.id ?? null,
            after: groupId,
            row: withKey(row, orderKeys),
          });
      }
      // A frozen row is placed by its last known eligibility, not its stale copy's.
      const placedRows = placed.map(({ groupId, key, row }) => {
        const saved = current.isFrozen(key)
          ? current.state.groups.flatMap((group) => group.rows).find((entry) => entry.key === key)
          : undefined;
        return { groupId, row: row && saved ? { ...row, eligible: saved.eligible } : row };
      });
      const inputs = current.groups.map((group) => ({
        ...group,
        rows: [
          ...group.rows.filter((row) => !movedKeys.has(row.key)),
          ...placedRows.flatMap(({ groupId, row }) => (group.id === groupId && row ? [row] : [])),
        ].map((row) => withKey(row, orderKeys)),
      }));
      // The drop alone places the moved rows: reconciling without them (and before the new
      // keys) keeps them from counting as arrivals and their re-keyed neighbours as remote drops.
      const previousRows = new Map(
        current.state.groups.flatMap((group) => group.rows.map((row) => [row.key, row])),
      );
      const reconciled = reconcilePlacement(
        current.state,
        current.groups.map((group) => ({
          ...group,
          rows: group.rows
            .filter((row) => !movedKeys.has(row.key))
            .map((row) => {
              const previous = previousRows.get(row.key);
              return previous && orderKeys.get(row.key) === row.orderKey
                ? { ...row, orderKey: previous.orderKey, arranged: previous.arranged }
                : row;
            }),
        })),
        current.openKey,
        Date.now(),
        current.isFrozen,
      );
      dispatchPlacement({
        type: "manual",
        saved: {
          key: current.storageKey,
          state: drops.reduce(
            (state, { groupId, order, key }) =>
              manuallyPlaceThread(state, groupId, order, key, inputs, current.isFrozen),
            reconciled,
          ),
        },
      });
    },
  );

  return {
    enabled,
    state,
    orders,
    onManualPlacements,
    onInteractionChange: setPaused,
    /** A drag, its writes or a native menu is in progress. */
    interacting: paused,
  };
}
