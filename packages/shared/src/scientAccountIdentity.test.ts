import {
  type AccountDetails,
  AccountId,
  type AccountSet,
  type AccountWayRef,
} from "@t3tools/contracts/scient/accounts";
import { ConnectorId } from "@t3tools/contracts/scient/extensions";
import { describe, expect, it } from "@effect/vitest";

import {
  accountServices,
  confirmedWays,
  connectorMark,
  type IdentityConnector,
  rowMark,
  serviceOf,
  wayKey,
} from "./scientAccountIdentity.ts";

const row = (id: string, details: Partial<Extract<AccountDetails, { kind: "website" }>> = {}) => ({
  accountId: AccountId.make(`acc_${id.padEnd(8, "0")}`),
  name: id,
  details: {
    kind: "website" as const,
    sites: ["https://example.com"],
    username: "dana@example.com",
    ...details,
  },
  secrets: {},
});
const key = (id: string, sites = ["api.example.com"], hint = "1111") => ({
  accountId: AccountId.make(`acc_${id.padEnd(8, "0")}`),
  name: id,
  details: {
    kind: "api-key" as const,
    sites,
    auth: { type: "header" as const, name: "Authorization" },
  } as AccountDetails,
  secrets: { token: { source: { type: "scient" as const }, hint } },
});
const connector = (
  id: string,
  auth: IdentityConnector["auth"] = { type: "oauth", usesOwnClient: false },
  more: Partial<IdentityConnector> = {},
): IdentityConnector => ({
  connectorId: ConnectorId.make(`con_${id.padEnd(8, "0")}`),
  displayName: id,
  url: "https://mcp.example.com/mcp",
  auth,
  authRevision: 1,
  enabled: true,
  ...more,
});
type Row = ReturnType<typeof row> | ReturnType<typeof key>;
const of = (item: Row | IdentityConnector): AccountWayRef =>
  "connectorId" in item
    ? { type: "connector", connectorId: item.connectorId }
    : { type: "account", accountId: item.accountId };
const set = (...items: Array<Row | IdentityConnector>): AccountSet => {
  const rows = items.flatMap((item) => ("connectorId" in item ? [] : [item]));
  return {
    ways: items.map((item) => ({
      way: of(item),
      as: "connectorId" in item ? connectorMark(item, rows) : rowMark(item),
    })),
  };
};
const names = (ways: ReadonlyArray<AccountWayRef>) =>
  ways
    .map((way) =>
      wayKey(way)
        .replace(/^\w+:\w+_/u, "")
        .replace(/0+$/u, ""),
    )
    .toSorted();

describe("confirmedWays", () => {
  const confirmed = (
    from: Row | IdentityConnector,
    accounts: ReadonlyArray<Row>,
    more: { connectors?: IdentityConnector[]; sets?: AccountSet[] } = {},
  ) => names(confirmedWays({ accounts, ...more })(of(from)));

  it("knows one sign-in kept twice, and nothing short of it", () => {
    const main = row("main", { profileId: "default" as never });
    const work = row("work", { profileId: "work" as never, username: "Dana@Example.com" });
    const others = [
      row("other", { username: "noa@example.com" }),
      row("wider", { sites: ["https://example.com", "https://other.example.com"] }),
      row("tenant", { loginUrl: "https://example.com/acme" }),
      row("host", { loginUrl: "https://acme.example.com" }),
      row("query", { loginUrl: "https://example.com/?org=acme" }),
      row("fragment", { loginUrl: "https://example.com/#/login/acme" }),
      row("session", { username: undefined }),
      row("campus", { institution: { name: "U", domain: "example.com" } as never }),
    ];
    expect(confirmed(main, [main, work, ...others])).toEqual(["main", "work"]);
    // No name is nobody's: two such rows are never one account.
    const [a, b] = [row("a", { username: undefined }), row("b", { username: " " })];
    expect(confirmed(a, [a, b])).toEqual(["a"]);
  });

  it("never joins two sign-ins through a third that holds both their sites", () => {
    const a = row("a", { sites: ["https://a.example.com"] });
    const both = row("both", { sites: ["https://a.example.com", "https://b.example.com"] });
    const b = row("b", { sites: ["https://b.example.com"] });
    expect(confirmed(a, [a, both, b])).toEqual(["a"]);
  });

  it("follows what the person said, until it changes", () => {
    const site = row("site");
    const twin = row("twin");
    const idp = row("idp", { sites: ["https://idp.example.com"] });
    const drive = connector("drive");
    const sets = [set(site, idp, drive)];
    const accounts = [site, twin, idp];
    // Nothing is added to it for being like a part of it.
    expect(confirmed(idp, accounts, { connectors: [drive], sets })).toEqual([
      "drive",
      "idp",
      "site",
    ]);
    // Signed in again, the connector may be anyone's; another username is someone else.
    const again = { ...drive, authRevision: 2 };
    expect(confirmed(idp, accounts, { connectors: [again], sets })).not.toContain("drive");
    expect(confirmed(again, accounts, { connectors: [again], sets })).toEqual(["drive"]);
    // So is another organisation at the same address.
    const org = (name: string) => row("org", { loginUrl: `https://example.com/?org=${name}` });
    expect(confirmed(idp, [idp, org("acme")], { sets: [set(idp, org("acme"))] })).toHaveLength(2);
    expect(confirmed(idp, [idp, org("other")], { sets: [set(idp, org("acme"))] })).toEqual(["idp"]);
    const renamed = { ...site, details: { ...site.details, username: "noa@example.com" } };
    expect(confirmed(idp, [renamed, twin, idp], { sets })).toEqual(["idp"]);
    // Another key in a key's place is someone else's too, though it ends the same.
    const token = key("token");
    const replaced = {
      ...token,
      secrets: { token: { ...token.secrets.token, changedAt: "2026-01-02T00:00:00.000Z" } },
    };
    expect(confirmed(idp, [idp, token], { sets: [set(idp, token)] })).toHaveLength(2);
    expect(confirmed(idp, [idp, replaced], { sets: [set(idp, token)] })).toEqual(["idp"]);
    expect(confirmed(idp, [idp, replaced], { sets: [set(idp, replaced)] })).toHaveLength(2);
  });

  it("keeps apart what the person set apart, even one sign-in", () => {
    const [a, b, c] = [row("a"), row("b"), row("c")];
    const sets = [set(b)];
    expect(confirmed(a, [a, b, c], { sets })).toEqual(["a", "c"]);
    expect(confirmed(b, [a, b, c], { sets })).toEqual(["b"]);
    // One set apart stays so when something is put with it, and a third copy is neither's.
    const [drive, mail] = [connector("drive"), connector("mail")];
    const two = { connectors: [drive, mail], sets: [set(a, drive), set(b, mail)] };
    expect(confirmed(a, [a, b, c], two)).toEqual(["a", "drive"]);
    expect(confirmed(b, [a, b, c], two)).toEqual(["b", "mail"]);
    expect(confirmed(c, [a, b, c], two)).toEqual(["c"]);
    const one = { connectors: [drive], sets: [set(b, drive)] };
    expect(confirmed(b, [a, b, c], one)).toEqual(["b", "drive"]);
    expect(confirmed(a, [a, b, c], one)).toEqual(["a", "c"]);
  });

  it("takes a connector for the one row it acts as", () => {
    const token = key("token");
    const using = (id: string, ...rows: Row[]) =>
      connector(id, undefined, { usesAccounts: rows.map(({ accountId }) => accountId) });
    const byKey = using("bykey", token);
    expect(confirmed(byKey, [token], { connectors: [byKey] })).toEqual(["bykey", "token"]);
    const site = row("site");
    const local = using("local", site);
    expect(confirmed(site, [site], { connectors: [local] })).toEqual(["local", "site"]);
    // With a key too, it may be another person's.
    const both = using("local", site, token);
    expect(confirmed(site, [site, token], { connectors: [both] })).toEqual(["site"]);
    // Each setting counts: one row in two of them is still one, and which has which is told apart.
    const twice = using("twice", token, token);
    expect(confirmed(twice, [token], { connectors: [twice] })).toEqual(["token", "twice"]);
    expect(connectorMark(using("one", site, site, token), [])).not.toBe(
      connectorMark(using("one", site, token, token), []),
    );
    // regression: a restart or a new tool list moved the grant, and with it whose it was.
    const grant = (authRevision: number, toolsRevision?: number) =>
      connectorMark({ ...byKey, authRevision, toolsRevision }, [token]);
    expect(grant(5, 2)).toBe(grant(3));
    expect(grant(5, 1)).not.toBe(grant(3));
    // Another key put in its place may be anyone's, wherever the connector was put.
    const other = key("token", undefined, "2222");
    for (const uses of [byKey, both]) {
      const sets = [set(site, token, uses)];
      const now = (accounts: Row[]) => confirmed(site, accounts, { connectors: [uses], sets });
      expect(now([site, token])).toHaveLength(3);
      expect(now([site, other])).toEqual(["site"]);
    }
  });
});

describe("accountServices", () => {
  it("names one service for the addresses it signs in at", () => {
    expect(serviceOf("https://idp.cc.huji.ac.il")).toBe("huji.ac.il");
    expect(serviceOf("drive.googleapis.com")).toBe("google.com");
    expect(serviceOf("login.microsoftonline.com")).toBe("microsoft.com");
    expect(serviceOf("localhost")).toBe("localhost");
  });

  it("puts ways of one service and name together to look at, and says nothing of who they are", () => {
    const accounts = [
      row("idp", { sites: ["https://idp.example.com"] }),
      row("site"),
      row("noa", { username: "noa@example.com" }),
      row("session", { username: undefined }),
      key("token"),
    ];
    const uses = connector("uses", undefined, { usesAccounts: [accounts[4]!.accountId] });
    const shown = accountServices({ accounts, connectors: [uses] });
    expect(shown.map(({ service }) => service)).toEqual(["example.com"]);
    expect(shown[0]!.accounts.map(({ username, ways }) => [username, names(ways)])).toEqual([
      ["dana@example.com", ["idp", "site"]],
      ["noa@example.com", ["noa"]],
      [undefined, ["session"]],
      [undefined, ["token", "uses"]],
    ]);
  });

  it("reads one name through its domain forms, and never acts on it", () => {
    const at = (id: string, username: string, host = "sso.northfield.edu") =>
      row(id, { username, sites: [`https://${host}`] });
    const accounts = [
      at("plain", "ada"),
      at("domain", "CC\\Ada", "library.northfield.edu"),
      at("mail", "ada@northfield.edu", "mail.northfield.edu"),
      at("elsewhere", "ada@example.com"),
      at("other", "noa"),
    ];
    const [service] = accountServices({ accounts });
    expect(service!.accounts.map(({ ways }) => names(ways))).toEqual([
      ["domain", "mail", "plain"],
      ["elsewhere"],
      ["other"],
    ]);
    expect(names(confirmedWays({ accounts })(of(accounts[0]!)))).toEqual(["plain"]);
  });

  it("shows a key saved twice once, until the person sets one apart", () => {
    const [a, b] = [key("a"), key("b")];
    const input = { accounts: [a, b], sameKeys: [[a.accountId, b.accountId]] };
    const waysIn = (sets: AccountSet[]) =>
      accountServices({ ...input, sets })[0]!.accounts.map(({ ways }) => names(ways));
    expect(waysIn([])).toEqual([["a", "b"]]);
    expect(waysIn([set(b)]).toSorted()).toEqual([["a"], ["b"]]);
  });

  it("shows what the person sorted, and adds a later copy to it", () => {
    const [a, late] = [row("a"), row("late")];
    const other = row("other", { username: "noa@example.com" });
    const drive = connector("drive", undefined, { url: "https://mcp.elsewhere.org" });
    const input = { accounts: [a, late, other], connectors: [drive], sets: [set(a, drive)] };
    const [service, ...rest] = accountServices(input);
    expect(rest).toEqual([]);
    expect(service!.accounts.map(({ ways }) => names(ways))).toEqual([
      ["a", "drive", "late"],
      ["other"],
    ]);
    // One set apart with the connector that signs in with it is no less apart.
    const its = connector("its", undefined, { usesAccounts: [a.accountId] });
    expect(
      accountServices({ accounts: [a, late], connectors: [its], sets: [set(a, its)] })[0]!
        .accounts.map(({ ways }) => names(ways))
        .toSorted(),
    ).toEqual([["a", "its"], ["late"]]);
    // One set apart is alone, and takes no later copy with it.
    const apart = accountServices({ accounts: [a, late, other], sets: [set(a)] });
    expect(apart[0]!.accounts.map(({ ways }) => names(ways))).toEqual([["a"], ["late"], ["other"]]);
    // Someone else's by now, a sign-in leaves who it was put with; a connector, naming no one, stays.
    const noa = row("a", { username: "noa@example.com" });
    const again = { ...drive, authRevision: 2 };
    const later = accountServices({
      accounts: [noa, late],
      connectors: [again],
      sets: [set(a, drive, late)],
    });
    expect(later.flatMap(({ accounts }) => accounts.map(({ ways }) => names(ways)))).toEqual([
      ["drive", "late"],
      ["a"],
    ]);
  });

  it("shows every way exactly once, whatever the sorting says", () => {
    const accounts = Array.from({ length: 60 }, (_, index) =>
      index % 7 === 0
        ? key(`key${index}x`)
        : row(`row${index}x`, {
            username: index % 5 === 0 ? undefined : `person${index % 4}@example.com`,
            sites: [`https://${["a", "b", "c"][index % 3]}.example${index % 2}.com`],
          }),
    );
    const connectors = accounts
      .slice(0, 6)
      .map((item, index) =>
        connector(`con${index}x`, undefined, { usesAccounts: [item.accountId] }),
      );
    const sets = [
      set(accounts[1]!, accounts[2]!, connectors[0]!),
      // Named twice, and one that is gone: the first set naming a way has it.
      set(accounts[2]!, accounts[3]!),
      set(row("gone")),
      set(accounts[4]!),
    ];
    const shown = accountServices({ accounts, connectors, sets })
      .flatMap((service) => service.accounts)
      .flatMap((account) => account.ways.map(wayKey));
    expect(shown.toSorted()).toEqual(
      [...accounts, ...connectors].map((item) => wayKey(of(item))).toSorted(),
    );
  });
});
