import type {
  AccountSet,
  AccountSummary,
  AccountWayRef,
  AccountsSortInput,
  ConnectorSummary,
} from "@t3tools/contracts";
import {
  connectorMark,
  rowMark,
  setsTouched,
  wayKey,
  withSorting,
} from "@t3tools/shared/scientAccountIdentity";

/** What sorting reads: the ways as they are now, and what the person said before. */
export interface Sortable {
  readonly accounts: ReadonlyArray<AccountSummary>;
  readonly connectors: ReadonlyArray<ConnectorSummary>;
  readonly sets: ReadonlyArray<AccountSet>;
}

/** A sorting, and the one that puts everything it touched back. */
export interface Sorting {
  readonly change: AccountsSortInput;
  readonly undo: AccountsSortInput;
}

/** What `way` is now, or nothing for one that is gone. */
function named({ accounts, connectors }: Sortable, way: AccountWayRef) {
  if (way.type === "account") {
    const row = accounts.find(({ accountId }) => accountId === way.accountId);
    return row && { way, as: rowMark(row) };
  }
  const connector = connectors.find(({ connectorId }) => connectorId === way.connectorId);
  return connector && { way, as: connectorMark(connector) };
}

/** Who `way` is now, to tell whether it still is when the person has chosen. */
export const wayMark = (input: Sortable, way: AccountWayRef) => named(input, way)?.as;

function sorting(
  sets: ReadonlyArray<AccountSet>,
  ways: ReadonlyArray<AccountWayRef>,
  set: AccountSet,
): Sorting {
  const sorted = { ways, sets: [set] };
  const before = setsTouched(sets, sorted);
  const touched = new Map(
    [...ways, ...before.flatMap((each) => each.ways.map(({ way }) => way))].map((way) => [
      wayKey(way),
      way,
    ]),
  );
  const back = { ways: [...touched.values()], sets: before };
  return {
    change: { ...sorted, was: before },
    undo: { ...back, was: setsTouched(withSorting(sets, sorted), back) },
  };
}

/**
 * "Same account as…": `way` joins the account `target` is a way into. Only the two the person
 * named are said to be one, with what they had said of `target` before; a guess stays a guess.
 * What they said when `target` was someone else goes: it was never said of who it is now.
 */
export function sameAccount(
  input: Sortable,
  way: AccountWayRef,
  target: AccountWayRef,
): Sorting | undefined {
  const [one, other] = [named(input, way), named(input, target)];
  if (!one || !other) return undefined;
  const pair = [wayKey(way), wayKey(target)];
  const said =
    input.sets.find(({ ways }) =>
      ways.some((each) => wayKey(each.way) === pair[1] && each.as === other.as),
    )?.ways ?? [];
  return sorting(input.sets, [way, target], {
    ways: [...said.filter((each) => !pair.includes(wayKey(each.way))), other, one],
  });
}

/** "Not the same account": `way` is an account of its own. */
export function ownAccount(input: Sortable, way: AccountWayRef): Sorting | undefined {
  const one = named(input, way);
  return one && sorting(input.sets, [way], { ways: [one] });
}
