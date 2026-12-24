import type {
  AccountSet,
  AccountSummary,
  AccountWayRef,
  AccountsSortInput,
} from "@t3tools/contracts/scient/accounts";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import {
  confirmedWays,
  connectorMark,
  connectorRow,
  rowMark,
  servicesOf,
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
  return connector && { way, as: connectorMark(connector, accounts) };
}

/** Who `way` is now, to tell whether it still is when the person has chosen. */
export const wayMark = (input: Sortable, way: AccountWayRef) => named(input, way)?.as;

/** Puts `ways` in one set, which remembers every service the sets they come from were at. */
function sorting({ accounts, sets }: Sortable, named: AccountSet["ways"]): Sorting {
  const ways = named.map(({ way }) => way);
  const before = setsTouched(sets, { ways, sets: [] });
  const known = new Set(
    [...named, ...before.flatMap((each) => each.ways)].map(({ way }) => wayKey(way)),
  );
  const services = [
    ...new Set([
      ...before.flatMap((each) => each.services ?? []),
      ...servicesOf(accounts.filter(({ accountId }) => known.has(`account:${accountId}`))),
    ]),
  ];
  const sorted = { ways, sets: [{ ways: named, ...(services.length ? { services } : {}) }] };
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
 * `way` with what can only be the same account as it: a connector signs in with the one row it uses,
 * so the two are sorted together, and one given another row later is known to have been put here.
 */
function inseparable({ accounts, connectors }: Sortable, way: AccountWayRef): AccountWayRef[] {
  const row =
    way.type === "account"
      ? way.accountId
      : connectorRow(connectors.find(({ connectorId }) => connectorId === way.connectorId) ?? {});
  if (!accounts.some(({ accountId }) => accountId === row)) return [way];
  return [
    { type: "account", accountId: row! },
    ...connectors
      .filter((connector) => connectorRow(connector) === row)
      .map(({ connectorId }) => ({ type: "connector" as const, connectorId })),
  ];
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
  const sorted = new Set(input.sets.flatMap(({ ways }) => ways.map((each) => wayKey(each.way))));
  const waysOf = confirmedWays(input);
  const certain = (of: AccountWayRef) =>
    inseparable(input, of)
      .flatMap((each) =>
        each.type === "connector" || sorted.has(wayKey(each)) ? [each] : waysOf(each),
      )
      .flatMap((each) => named(input, each) ?? []);
  const said = input.sets.find(({ ways }) =>
    ways.some((each) => wayKey(each.way) === wayKey(target) && each.as === other.as),
  );
  const together = new Map(
    [...(said?.ways ?? []), ...certain(target), ...certain(way)].map((each) => [
      wayKey(each.way),
      each,
    ]),
  );
  return sorting(input, [...together.values()]);
}

/** "Not the same account": `way` is an account of its own. */
export function ownAccount(input: Sortable, way: AccountWayRef): Sorting | undefined {
  if (!named(input, way)) return undefined;
  return sorting(
    input,
    inseparable(input, way).flatMap((each) => named(input, each) ?? []),
  );
}
