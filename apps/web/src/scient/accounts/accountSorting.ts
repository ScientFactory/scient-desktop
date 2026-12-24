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

/** Where the account made of `ways` is, with what `said` of it knew of rows gone since. */
function servicesAt(
  { accounts }: Sortable,
  ways: ReadonlyArray<{ readonly way: AccountWayRef }>,
  said: AccountSet | undefined,
): Pick<AccountSet, "services"> {
  const keys = new Set(ways.map(({ way }) => wayKey(way)));
  const now = servicesOf(accounts.filter(({ accountId }) => keys.has(`account:${accountId}`)));
  const services = [...new Set([...(said?.services ?? []), ...now])];
  return services.length ? { services } : {};
}

function sorting({ sets }: Sortable, set: AccountSet): Sorting {
  const ways = set.ways.map(({ way }) => way);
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
  const ways = [...together.values()];
  return sorting(input, { ways, ...servicesAt(input, ways, said) });
}

/** "Not the same account": `way` is an account of its own, and not the one at these services. */
export function ownAccount(input: Sortable, way: AccountWayRef): Sorting | undefined {
  if (!named(input, way)) return undefined;
  const from = input.sets.find(({ ways }) => ways.some((each) => wayKey(each.way) === wayKey(way)));
  const beside = confirmedWays(input)(way).map((each) => ({ way: each }));
  const ways = inseparable(input, way).flatMap((each) => named(input, each) ?? []);
  return sorting(input, { ways, ...servicesAt(input, [...beside, ...ways], from) });
}
