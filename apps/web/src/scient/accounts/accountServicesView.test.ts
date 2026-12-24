import {
  AccountId,
  ConnectorId,
  defaultAccountControls,
  type AccountSummary,
  type AccountTaskPin,
  type AccountsSnapshot,
  type ConnectorSummary,
} from "@t3tools/contracts";
import { accountServices, confirmedWays } from "@t3tools/shared/scientAccountIdentity";
import { describe, expect, it } from "vite-plus/test";

import { ownAccount, sameAccount } from "./accountSorting";
import {
  controllableWays,
  matchingServices,
  namingWay,
  serviceAccountName,
  serviceNames,
  serviceViews,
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
      ways: [wayOfDrive, refOf(mail)],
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
    const [shown] = viewOf([token, main], { sets: change.sets })[0]!.accounts;
    expect([serviceAccountName(shown!), wayName(shown!.ways[0]!)]).toEqual(["ada-lab", "Token"]);
    expect(namingWay(shown!)).toEqual(refOf(main));
  });

  it("sets one apart, and says nothing for a way that is gone", () => {
    const copy = site("GitHub", "ada-lab", "github.com", { profileId: "work" });
    const rows = { ...input, accounts: [main, copy] };
    const { change } = ownAccount(rows, refOf(copy))!;
    expect(confirmedWays({ ...rows, sets: change.sets })(refOf(main))).toEqual([refOf(main)]);
    expect(
      accountServices({ accounts: rows.accounts, sets: change.sets })[0]!.accounts,
    ).toHaveLength(2);
    expect(ownAccount(input, refOf(copy))).toBeUndefined();
    expect(sameAccount(input, refOf(main), refOf(copy))).toBeUndefined();
  });
});

describe("what a task can run as", () => {
  const snapshot = (
    accounts: AccountSummary[],
  ): Pick<AccountsSnapshot, "accounts" | "accountSets"> => ({
    accounts,
    accountSets: [],
  });
  const main = site("GitHub", "ada-lab", "github.com");
  const work = site("GitHub", "ada-lab", "github.com", { profileId: "work" });

  it("lists an account once, then each of its sign-ins, and tells two that read alike apart", () => {
    const moodle = site("Campus", "ada", "moodle.northfield.edu");
    const library = site("Campus", "ada", "library.northfield.edu");
    const nameless = site("Session", undefined, "example.com");
    const choices = taskAccountChoices(
      snapshot([work, main, moodle, library, nameless]),
      undefined,
    );
    expect(choices.map(({ value, place }) => [value, place])).toEqual([
      [`any:${main.accountId}`, "GitHub"],
      [`only:${work.accountId}`, "GitHub"],
      [`only:${main.accountId}`, "GitHub"],
      [`any:${moodle.accountId}`, "Campus · moodle.northfield.edu"],
      [`any:${library.accountId}`, "Campus · library.northfield.edu"],
    ]);
    // Two tenants of one site are told apart by where they sign in.
    const tenants = ["north", "south"].map((name) =>
      site("Lab", "ada", "example.com", { loginUrl: `https://example.com/login/${name}` }),
    );
    const places = taskAccountChoices(snapshot(tenants), undefined).map(({ place }) => place);
    expect(new Set(places).size).toBe(2);
  });

  it("always lists the one it runs as now", () => {
    const pinned = (accountId: AccountId, anyWay: boolean) =>
      ({ scheduledTaskId: "digest", accountId, anyWay }) as unknown as AccountTaskPin;
    for (const pin of [pinned(work.accountId, true), pinned(work.accountId, false)])
      expect(taskAccountChoices(snapshot([main, work]), pin).map(({ value }) => value)).toContain(
        taskPinValue(pin),
      );
    const alone = pinned(main.accountId, false);
    expect(taskAccountChoices(snapshot([main]), alone).map(({ value }) => value)).toEqual([
      `any:${main.accountId}`,
      `only:${main.accountId}`,
    ]);
  });
});
