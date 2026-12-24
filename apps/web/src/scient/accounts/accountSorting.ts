import type {
  AccountSet,
  AccountSummary,
  AccountWayRef,
  AccountsSortInput,
  ConnectorSummary,
} from "@t3tools/contracts";
import {
  confirmedWays,
  connectorMark,
  rowMark,
  setsTouched,
  signInKey,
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

const sortedIn = (sets: ReadonlyArray<AccountSet>) =>
  new Set(sets.flatMap(({ ways }) => ways.map(({ way }) => wayKey(way))));

/**
 * The sets that lose all but one row to `sorted`, where the row was kept from a copy of itself: it
 * still is. Otherwise one way left says nothing.
 */
function leftApart({ accounts, sets }: Sortable, sorted: AccountsSortInput): AccountSet[] {
  const moved = sortedIn(sorted.sets);
  const still = sortedIn(withSorting(sets, sorted));
  return setsTouched(sets, sorted).flatMap(({ ways }) => {
    const [left, more] = ways.filter(({ way }) => !moved.has(wayKey(way)));
    const row =
      left?.way.type === "account" && more === undefined
        ? accounts.find((each) => wayKey(left.way) === `account:${each.accountId}`)
        : undefined;
    const key = row && rowMark(row) === left!.as ? signInKey(row) : undefined;
    return key !== undefined &&
      accounts.some(
        (each) =>
          each !== row && signInKey(each) === key && !still.has(`account:${each.accountId}`),
      )
      ? [{ ways: [left!] }]
      : [];
  });
}

function sorting(input: Sortable, set: AccountSet): Sorting {
  const { sets } = input;
  const ways = set.ways.map(({ way }) => way);
  const one = { ways, sets: [set], was: [] };
  const sorted = { ways, sets: [set, ...leftApart(input, one)] };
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
 * "Same account as…": `way` joins the account `target` is a way into. Each brings what it certainly
 * was already: `target` what the person had put with it, and a row nobody sorted its own copies. A
 * guess stays a guess. What they said when `target` was someone else goes: it was never said of who
 * it is now.
 */
export function sameAccount(
  input: Sortable,
  way: AccountWayRef,
  target: AccountWayRef,
): Sorting | undefined {
  const [one, other] = [named(input, way), named(input, target)];
  if (!one || !other) return undefined;
  const sorted = sortedIn(input.sets);
  const waysOf = confirmedWays(input);
  const copies = (of: AccountWayRef) =>
    of.type === "connector" || sorted.has(wayKey(of))
      ? []
      : waysOf(of).flatMap((each) => (each.type === "account" ? (named(input, each) ?? []) : []));
  const said =
    input.sets.find(({ ways }) =>
      ways.some((each) => wayKey(each.way) === wayKey(target) && each.as === other.as),
    )?.ways ?? [];
  const together = new Map(
    [...said, ...copies(target), ...copies(way), other, one].map((each) => [
      wayKey(each.way),
      each,
    ]),
  );
  return sorting(input, { ways: [...together.values()] });
}

/** "Not the same account": `way` is an account of its own. */
export function ownAccount(input: Sortable, way: AccountWayRef): Sorting | undefined {
  const one = named(input, way);
  return one && sorting(input, { ways: [one] });
}
