import {
  AccountId,
  defaultAccountControls,
  type AccountSummary,
  type AccountTaskPin,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { ConnectorId, type ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import {
  accountServices,
  confirmedWays,
  connectorMark,
  sameSets,
  wayKey,
  withSorting,
} from "@t3tools/shared/scientAccountIdentity";
import { describe, expect, it } from "vite-plus/test";

import { ownAccount, sameAccount } from "./accountSorting";
import {
  accountTargets,
  canBeApart,
  controllableWays,
  matchesServiceAccount,
  matchingServices,
  serviceAccountName,
  serviceNames,
  serviceViews,
  signedInConnectors,
  wayName,
} from "./accountServicesView";
import type { GitHubIdentity } from "./accountsView";
import { taskAccountChoices, taskPinValue } from "./taskAccountChoices";

const at = (minute: number) => `2026-12-24T00:${String(minute).padStart(2, "0")}:00.000Z`;
let made = 0;
function site(
  name: string,
  username: string | undefined,
  host: string,
  more: Partial<AccountSummary> & { profileId?: string; loginUrl?: string } = {},
): AccountSummary {
  const { profileId, loginUrl, ...rest } = more;
  made += 1;
  return {
    accountId: AccountId.make(`acc_${String(made).padStart(8, "0")}`),
    name,
    details: {
      kind: "website",
      sites: [`https://${host}`],
      ...(username ? { username } : {}),
      ...(profileId ? { profileId } : {}),
      ...(loginUrl ? { loginUrl } : {}),
    } as AccountSummary["details"],
    secrets: {},
    controls: defaultAccountControls("website"),
    status: "ready",
    createdAt: at(made % 60),
    updatedAt: at(made % 60),
    ...rest,
  };
}
const connector = (id: string, url: string): ConnectorSummary =>
  ({
    connectorId: ConnectorId.make(`con_${id.padEnd(8, "0")}`),
    displayName: id,
    url,
    auth: { type: "oauth", usesOwnClient: false },
    authRevision: 1,
    enabled: true,
    createdAt: at(1),
    updatedAt: at(1),
  }) as unknown as ConnectorSummary;
const refOf = ({ accountId }: AccountSummary) => ({ type: "account" as const, accountId });
const viewOf = (
  accounts: ReadonlyArray<AccountSummary>,
  more: Partial<Parameters<typeof serviceViews>[0]> = {},
) => serviceViews({ accounts, connectors: [], sets: [], pins: [], github: [], ...more });

describe("services", () => {
  it("lists each way under its account, with Source Control's login and the tasks beside it", () => {
    const main = site("GitHub", "ada-lab", "github.com");
    const work = site("GitHub", "Ada-Lab", "github.com", { profileId: "work" });
    const pin = {
      scheduledTaskId: "digest",
      accountId: work.accountId,
      anyWay: true,
    } as unknown as AccountTaskPin;
    const github = ["ada-lab", "northfield-bot"].map(
      (login) =>
        ({ id: login, login, host: "github.com", sourceControl: { via: "gh" } }) as GitHubIdentity,
    );
    // Listed last-changed first, as the server does: the rows keep their own order.
    const [service] = viewOf([work, main], {
      github,
      pins: [pin],
      connectors: [connector("Drive", "https://drive.example.com/mcp")],
    }).filter((each) => each.service === "github.com");
    const [ada, bot] = service!.accounts;
    expect(ada!.ways.map((way) => (way.type === "account" ? way.account : way.type))).toEqual([
      main,
      work,
      "source-control",
    ]);
    expect(ada!.pins).toEqual([pin]);
    expect([serviceAccountName(bot!), bot!.ways.map(wayName)]).toEqual([
      "northfield-bot",
      ["northfield-bot"],
    ]);
    // Source Control's login is managed there.
    expect(controllableWays(ada!.ways)).toHaveLength(2);
    expect(matchingServices([service!], "NORTHFIELD")).toEqual([service]);
    expect(matchingServices([service!], "gitlab")).toEqual([]);
  });

  it("names who is at a service, and finds the service itself before who else has its name", () => {
    const views = viewOf([
      site("shop.example.com", undefined, "shop.example.com"),
      site("Shop", "ada@example.com", "shop.example.com"),
      site("northfield.edu", undefined, "northfield.edu"),
      site("Archive", "ada@northfield.edu", "archive.org"),
    ]);
    expect(views.map(serviceNames)).toEqual(["ada@northfield.edu", "ada@example.com", ""]);
    expect(matchingServices(views, "northfield.edu").map(({ service }) => service)).toEqual([
      "northfield.edu",
      "archive.org",
    ]);
  });

  it("leaves out saved secrets, and a key kept for one use has no switch", () => {
    const secret = {
      ...site("Token", undefined, "x"),
      details: { kind: "cli-login", simpleSecret: true },
    } as unknown as AccountSummary;
    const key = {
      ...site("OpenAI", undefined, "x"),
      details: { kind: "api-key", sites: ["api.openai.com"], privateTo: "transcription" },
    } as unknown as AccountSummary;
    const views = viewOf([secret, key]);
    expect(views.map(({ service }) => service)).toEqual(["openai.com"]);
    expect(controllableWays(views[0]!.accounts[0]!.ways)).toEqual([]);
  });
});

describe("connectors that are a way in", () => {
  it("counts a sign-in, a key or a secret header, never a public server", () => {
    const open = { ...connector("Open", "https://open.example.com/mcp"), auth: { type: "none" } };
    const named = { ...open, headers: [{ name: "X-Region", secret: false }] };
    // regression: a service that takes its key in a request header was left out of Services.
    const keyed = { ...open, headers: [{ name: "X-Tenant-Key", secret: true }] };
    const local = (field: { sensitive: boolean }) => ({ ...open, local: { setup: [{ field }] } });
    const ways = [
      connector("Drive", "https://drive.example.com/mcp"),
      keyed,
      local({ sensitive: true }),
    ];
    const all = [open, named, local({ sensitive: false }), ...ways] as ConnectorSummary[];
    expect(signedInConnectors(all)).toEqual(ways);
    const [service] = viewOf([], { connectors: signedInConnectors([keyed] as ConnectorSummary[]) });
    expect(controllableWays(service!.accounts[0]!.ways)).toHaveLength(1);
  });
});

describe("sorting", () => {
  const main = site("GitHub", "ada-lab", "github.com");
  const drive = connector("Drive", "https://drive.example.com/mcp");
  const mail = site("Webmail", "ada@northfield.edu", "mail.northfield.edu");
  const wayOfDrive = { type: "connector" as const, connectorId: drive.connectorId };
  const input = { accounts: [main, mail], connectors: [drive], sets: [] };

  it("joins only the two that were named, keeps what was said before, and undoes to it", () => {
    const first = sameAccount(input, wayOfDrive, refOf(mail))!;
    expect(first.change.sets.map(({ ways }) => ways.map(({ way }) => way))).toEqual([
      [refOf(mail), wayOfDrive],
    ]);
    expect(first.undo).toEqual({
      ways: [refOf(mail), wayOfDrive],
      sets: [],
      was: first.change.sets,
    });

    const sets = first.change.sets;
    const second = sameAccount({ ...input, sets }, refOf(main), refOf(mail))!;
    const together = confirmedWays({ ...input, sets: second.change.sets });
    expect(together(refOf(main))).toHaveLength(3);
    // Undone, the set it joined is back, and what joined is no one's again.
    expect(second.undo.sets).toEqual(sets);
    expect([second.change.was, second.undo.was]).toEqual([sets, second.change.sets]);
    expect(second.undo.ways).toContainEqual(refOf(main));

    // Someone else's by now, the sign-in named takes none of the ways it was the same as before.
    const noa = { ...main, details: { ...main.details, username: "noa" } } as AccountSummary;
    const later = { ...input, accounts: [noa, mail], sets: second.change.sets };
    const third = sameAccount(later, wayOfDrive, refOf(noa))!;
    expect(confirmedWays({ ...later, sets: third.change.sets })(refOf(noa))).toEqual([
      refOf(noa),
      wayOfDrive,
    ]);

    // What the person picks is the way that names the account, not one shown first beside it.
    const token = site("Token", undefined, "github.com", { createdAt: at(0) });
    const { change } = sameAccount(
      { ...input, accounts: [token, main] },
      refOf(main),
      refOf(token),
    )!;
    const views = viewOf([token, main], { sets: change.sets });
    const [shown] = views[0]!.accounts;
    expect([serviceAccountName(shown!), wayName(shown!.ways[0]!)]).toEqual(["ada-lab", "Token"]);
    const sorted = { accounts: [token, main], connectors: [drive], sets: change.sets };
    expect(accountTargets(views, sorted, wayOfDrive, String).map(({ way }) => way)).toEqual([
      refOf(main),
    ]);
  });

  it("offers each account certainly one, so a tenant found by name is the one joined", () => {
    const lab = (name: string, more: Parameters<typeof site>[3] = {}) =>
      site(`${name} lab`, "ada", "example.com", {
        loginUrl: `https://example.com/login/${name}`,
        ...more,
      });
    const [north, south, copy] = [lab("North"), lab("South"), lab("South", { profileId: "work" })];
    const accounts = [north, south, copy, mail];
    const targets = (from: typeof wayOfDrive | ReturnType<typeof refOf>, rows = accounts) =>
      accountTargets(
        viewOf(rows, { connectors: [drive] }),
        { ...input, accounts: rows },
        from,
        String,
      );
    const found = (query: string) =>
      targets(wayOfDrive)
        .filter(({ service, account }) => matchesServiceAccount(service, account, query))
        .map(({ way, place }) => [way, place]);
    expect(viewOf(accounts)[0]!.accounts).toHaveLength(1);
    expect(found("south lab")).toEqual([[refOf(south), "South lab"]]);
    expect(found("ada")).toEqual([
      [refOf(north), "North lab"],
      [refOf(south), "South lab"],
      [refOf(mail), ""],
    ]);
    // Shown with it only by its name, another tenant can be said to be it; its own copy already is.
    expect(targets(refOf(copy)).map(({ way }) => way)).toEqual([
      refOf(north),
      wayOfDrive,
      refOf(mail),
    ]);
    const same = [lab("North"), { ...lab("South"), name: "North lab" }];
    expect(new Set(targets(wayOfDrive, same).map(({ place }) => place)).size).toBe(2);
  });

  it("sets one apart, and says nothing for a way that is gone", () => {
    const copy = site("GitHub", "ada-lab", "github.com", { profileId: "work" });
    const rows = { ...input, accounts: [main, copy] };
    const { change } = ownAccount(rows, refOf(copy))!;
    expect(confirmedWays({ ...rows, sets: change.sets })(refOf(main))).toEqual([refOf(main)]);
    expect(
      accountServices({ accounts: rows.accounts, sets: change.sets })[0]!.accounts,
    ).toHaveLength(2);
    // Still so with a connector put beside it, and once that is taken away again.
    const beside = sameAccount({ ...rows, sets: change.sets }, wayOfDrive, refOf(copy))!.change
      .sets;
    const without = ownAccount({ ...rows, sets: beside }, wayOfDrive)!;
    for (const sets of [beside, withSorting(beside, without.change)])
      expect(confirmedWays({ ...rows, sets })(refOf(main))).toEqual([refOf(main)]);
    expect(withSorting(withSorting(beside, without.change), without.undo)).toEqual(beside);
    // Nor does an Undo of the other one's own sorting bring the two together.
    const at = (sets: AccountsSnapshot["accountSets"] = []) => ({ ...rows, sets });
    const drive = sameAccount(
      at(ownAccount(at(), refOf(main))!.change.sets),
      wayOfDrive,
      refOf(main),
    )!;
    const second = ownAccount(at(drive.change.sets), refOf(copy))!;
    const both = withSorting(drive.change.sets, second.change);
    const detached = withSorting(both, ownAccount(at(both), wayOfDrive)!.change);
    const undone = withSorting(detached, second.undo);
    expect(confirmedWays(at(undone))(refOf(main))).toEqual([refOf(main)]);
    // Whichever of the two is set apart, the connector is known not to be at the other's service.
    const mcp = connector("lab", "https://mcp.example.net");
    const lab = { ...rows, accounts: [main], connectors: [mcp] };
    const wayOfMcp = { type: "connector" as const, connectorId: mcp.connectorId };
    const { sets: paired } = sameAccount(lab, wayOfMcp, refOf(main))!.change;
    for (const way of [refOf(main), wayOfMcp]) {
      const apart = withSorting(paired, ownAccount({ ...lab, sets: paired }, way)!.change);
      const left = apart.find(({ ways }) => ways.some((each) => each.way.type === "connector"));
      expect(left).toEqual({
        ways: [{ way: wayOfMcp, as: connectorMark(mcp, []) }],
        services: ["github.com"],
      });
    }
    // An Undo from before one of them moved in and out again is a late one: the services differ.
    const wider = sameAccount(
      { ...lab, accounts: [main, mail], sets: paired },
      refOf(mail),
      wayOfMcp,
    )!;
    const widened = withSorting(paired, wider.change);
    const parted = ownAccount({ ...lab, accounts: [main, mail], sets: widened }, refOf(mail))!;
    const later = withSorting(widened, parted.change).filter(({ ways }) => ways.length > 1);
    expect(later[0]!.ways).toHaveLength(paired[0]!.ways.length);
    expect(sameSets(later, paired)).toBe(false);
    // A connector that is only its one row's is never offered to be told from it.
    const itsOwn = { ...mcp, usesAccounts: [main.accountId] };
    const [shown] = viewOf([main], { connectors: [itsOwn] })[0]!.accounts;
    expect(shown!.ways.map((way) => canBeApart(way, shown!.ways))).toEqual([false, false]);
    const [three] = viewOf([main, copy], { connectors: [itsOwn] })[0]!.accounts;
    expect(three!.ways.map((way) => canBeApart(way, three!.ways))).toEqual([true, true, true]);
    // It is sorted with that row, whichever of them is named, and set apart with it: given another
    // key later, it is known to have been this account's.
    const near = { ...lab, accounts: [main, mail], connectors: [itsOwn] };
    for (const way of [refOf(main), wayOfMcp]) {
      const both = [wayKey(refOf(main)), wayKey(wayOfMcp)];
      const { sets } = sameAccount(near, way, refOf(mail))!.change;
      expect(sets[0]!.ways.map((each) => wayKey(each.way)).toSorted()).toEqual(
        [...both, wayKey(refOf(mail))].toSorted(),
      );
      const [parting] = ownAccount({ ...near, sets }, way)!.change.sets;
      expect(parting!.ways.map((each) => wayKey(each.way))).toEqual(both);
      expect(parting!.services).toEqual(sets[0]!.services);
    }
    // A key says no site, so what it was put with is remembered through every later sorting.
    const keyRow = (name: string): AccountSummary => ({
      ...site(name, undefined, "unused.example"),
      details: { kind: "api-key", sites: [], auth: { type: "bearer" } } as never,
    });
    const [token, spare] = [keyRow("token"), keyRow("spare")];
    const local = { ...mcp, usesAccounts: [token.accountId] };
    const keys = { accounts: [main, token, spare], connectors: [local] };
    let said: AccountsSnapshot["accountSets"] = [];
    const servicesOfConnector = (next: ReturnType<typeof sameAccount>) => {
      said = withSorting(said ?? [], next!.change);
      return said.find(({ ways }) => ways.some((each) => wayKey(each.way) === wayKey(wayOfMcp)))!
        .services;
    };
    const now = () => ({ ...keys, sets: said ?? [] });
    for (const next of [
      () => sameAccount(now(), refOf(token), refOf(main)),
      () => ownAccount(now(), refOf(token)),
      () => sameAccount(now(), refOf(token), refOf(spare)),
      () =>
        ownAccount(
          { ...now(), connectors: [{ ...mcp, usesAccounts: [spare.accountId] }] },
          refOf(spare),
        ),
    ])
      expect(servicesOfConnector(next())).toEqual(["github.com"]);
    // Not set apart, the copy comes along with what is said of either.
    for (const way of [main, copy]) {
      const { sets } = sameAccount(rows, wayOfDrive, refOf(way))!.change;
      expect(confirmedWays({ ...rows, sets })(refOf(main))).toHaveLength(3);
    }
    const joined = sameAccount(
      { ...rows, accounts: [main, copy, mail] },
      refOf(main),
      refOf(mail),
    )!;
    expect(joined.change.sets[0]!.ways).toHaveLength(3);
    expect(ownAccount(input, refOf(copy))).toBeUndefined();
    expect(sameAccount(input, refOf(main), refOf(copy))).toBeUndefined();
  });
});

describe("what a task can run as", () => {
  const snapshot = (
    accounts: AccountSummary[],
    accountSets: AccountsSnapshot["accountSets"] = [],
  ): Pick<AccountsSnapshot, "accounts" | "accountSets"> => ({
    accounts,
    accountSets,
  });
  const named = (id: string) => (id === "work" ? "Fieldwork" : "Main");

  const main = site("GitHub", "ada-lab", "github.com");
  const work = site("GitHub", "ada-lab", "github.com", { profileId: "work" });

  it("lists an account once, then each of its sign-ins, and tells two that read alike apart", () => {
    const moodle = site("Campus", "ada", "moodle.northfield.edu");
    const library = site("Campus", "ada", "library.northfield.edu");
    const nameless = site("Session", undefined, "example.com");
    const choices = taskAccountChoices(
      snapshot([work, main, moodle, library, nameless]),
      undefined,
      named,
    );
    expect(choices.map(({ value, place }) => [value, place])).toEqual([
      [`any:${main.accountId}`, "GitHub"],
      [`only:${work.accountId}`, "GitHub · Fieldwork"],
      [`only:${main.accountId}`, "GitHub · Main"],
      [`any:${moodle.accountId}`, "Campus · moodle.northfield.edu"],
      [`any:${library.accountId}`, "Campus · library.northfield.edu"],
    ]);
    // Two tenants of one site are told apart by where they sign in.
    const tenants = ["north", "south"].map((name) =>
      site("Lab", "ada", "example.com", { loginUrl: `https://example.com/login/${name}` }),
    );
    const places = (of: Parameters<typeof taskAccountChoices>[0]) =>
      taskAccountChoices(of, undefined, named).map(({ place }) => place);
    expect(new Set(places(snapshot(tenants))).size).toBe(2);
    // One sign-in in two profiles, said to be two people, by its profile.
    const { change } = ownAccount(
      { accounts: [main, work], connectors: [], sets: [] },
      refOf(main),
    )!;
    expect(places(snapshot([main, work], change.sets))).toEqual([
      "GitHub · Main",
      "GitHub · Fieldwork",
    ]);
  });

  it("always lists the one it runs as now", () => {
    const pinned = (accountId: AccountId, anyWay: boolean) =>
      ({ scheduledTaskId: "digest", accountId, anyWay }) as unknown as AccountTaskPin;
    for (const pin of [pinned(work.accountId, true), pinned(work.accountId, false)])
      expect(
        taskAccountChoices(snapshot([main, work]), pin, named).map(({ value }) => value),
      ).toContain(taskPinValue(pin));
    const alone = pinned(main.accountId, false);
    expect(taskAccountChoices(snapshot([main]), alone, named).map(({ value }) => value)).toEqual([
      `any:${main.accountId}`,
      `only:${main.accountId}`,
    ]);
  });
});
