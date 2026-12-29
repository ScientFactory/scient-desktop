import "~/index.css";

import {
  ACCOUNTS_PROTOCOL_14,
  AccountId,
  AccountsError,
  defaultAccountControls,
  type PersonalDetailsInput,
  type AccountControls,
  type AccountSetControlsInput,
  type AccountSummary,
  type AccountsPinTaskInput,
  type AccountsSnapshot,
  type AccountsSortInput,
  type AccountTaskPin,
} from "@t3tools/contracts/scient/accounts";
import { BrowserProfileId } from "@t3tools/contracts/browserProfile";
import {
  ConnectorId,
  type ConnectorSummary,
  type ConnectorUpdateInput,
} from "@t3tools/contracts/scient/extensions";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  confirmedWays,
  sameSets,
  setsTouched,
  withSorting,
} from "@t3tools/shared/scientAccountIdentity";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { answerRpc, installFakeEnvironment, type FakeDriver } from "../../../test/fakeEnvironment";
import { loadAppCode, openApp } from "../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the one seam `fakeEnvironment` plugs into; everything above the wire is the app's own.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

await loadAppCode("/settings/accounts");

const AT = "2026-12-24T00:00:00.000Z";
const DRIVE = ConnectorId.make("con_drive000");
const drive: ConnectorSummary = {
  connectorId: DRIVE,
  serverName: "drive",
  displayName: "Drive",
  url: "https://drive.example.com/mcp",
  source: { type: "url" },
  auth: { type: "oauth", usesOwnClient: false },
  status: "connected",
  enabled: true,
  authRevision: 1,
  availability: { type: "all-projects" },
  createdAt: AT,
  updatedAt: AT,
};

const site = (
  name: string,
  username: string,
  host: string,
  controls: Partial<AccountControls> = {},
): AccountSummary => ({
  accountId: AccountId.make(`acc_${name.toLowerCase().padEnd(8, "0")}`),
  name,
  details: {
    kind: "website",
    sites: [`https://${host}`],
    username,
    profileId: BrowserProfileId.make("default"),
  },
  secrets: { password: { source: { type: "scient" } } },
  controls: { ...defaultAccountControls("website"), ...controls },
  status: "ready",
  createdAt: AT,
  updatedAt: AT,
});
const pin = (accountId: AccountId, anyWay: boolean): AccountTaskPin => ({
  scheduledTaskId: "digest",
  accountId,
  anyWay,
  mark: `${accountId} ${anyWay}`,
});

/** A server that keeps what Services sends it, with `accounts`, one connector and one task. */
function accountsServer(accounts: ReadonlyArray<AccountSummary>, pins: AccountTaskPin[] = []) {
  let kept = { accounts, accountSets: [], taskPins: pins } as Pick<
    AccountsSnapshot,
    "accounts" | "accountSets" | "taskPins"
  >;
  const watching = new Set<Queue.Enqueue<AccountsSnapshot, Cause.Done>>();
  const now = (): AccountsSnapshot => ({
    ...kept,
    accountsProtocol: ACCOUNTS_PROTOCOL_14,
    agentAccess: true,
    profiles: [],
    approvals: [],
    recentActivity: [],
    customModelKeys: [],
    stores: {
      scient: { protection: "keychain" },
      keychain: { available: false, platform: "linux" },
      onePassword: { state: "not-connected" },
    },
  });
  const keep = (next: Partial<typeof kept>) =>
    Effect.suspend(() => {
      kept = { ...kept, ...next };
      return Effect.forEach(watching, (queue) => Queue.offer(queue, now())).pipe(Effect.as({}));
    });
  const edited = (accountId: AccountId, change: Partial<AccountSummary>) => ({
    accounts: kept.accounts.map((row) =>
      row.accountId === accountId ? { ...row, ...change } : row,
    ),
  });
  /** Changed by something else, before the app hears of it. */
  const editElsewhere = (...change: Parameters<typeof edited>) => {
    kept = { ...kept, ...edited(...change) };
  };
  const sort = (input: AccountsSortInput) => {
    expect(sameSets(setsTouched(kept.accountSets ?? [], input), input.was)).toBe(true);
    return keep({ accountSets: withSorting(kept.accountSets ?? [], input) });
  };
  const setControls = ({ target, updatedAt, ...controls }: AccountSetControlsInput) => {
    const row = kept.accounts.find(
      ({ accountId }) => target.type === "account" && accountId === target.accountId,
    )!;
    if (updatedAt !== row.updatedAt)
      return Effect.fail(new AccountsError({ reason: "conflict", message: "This copy changed." }));
    const changed = new Date(Date.parse(row.updatedAt) + 1).toISOString();
    const next = { ...row.controls, ...controls } as AccountControls;
    return keep(edited(row.accountId, { controls: next, updatedAt: changed })).pipe(
      Effect.as({ updatedAt: changed }),
    );
  };
  const pinTask = ({ accountId, only, was, undo }: AccountsPinTaskInput) => {
    const next = accountId === null ? [] : [pin(accountId, !only)];
    // Each change names the pin it replaces, and Undo the one it gives back.
    expect(was).toBe(kept.taskPins?.[0]?.mark ?? null);
    if (was === null) expect(undo).toBe(next[0]!.mark);
    return keep({ taskPins: next });
  };
  const inventory = {
    revision: 1,
    connectors: [drive],
    providerSupport: [],
    plugins: [],
    diagnostics: [],
  };
  const connectorWrites: ConnectorUpdateInput[] = [];
  const updateConnector = (input: ConnectorUpdateInput) =>
    Effect.sync(() => {
      connectorWrites.push(input);
      const updatedAt = `2026-12-24T00:00:0${connectorWrites.length}.000Z`;
      inventory.connectors = [{ ...drive, enabled: input.enabled ?? true, updatedAt }];
      return { ...inventory, updatedAt };
    });
  const server = new DisposableStack();
  server.use(installFakeEnvironment([]));
  const answers: ReadonlyArray<readonly [string, (input: never) => unknown]> = [
    [WS_METHODS.accountsSnapshot, () => Effect.sync(now)],
    [
      WS_METHODS.accountsSubscribeChanges,
      () => Stream.callback<AccountsSnapshot>((queue) => Effect.sync(() => watching.add(queue))),
    ],
    [WS_METHODS.accountsSort, sort],
    [WS_METHODS.accountsSetControls, setControls],
    [WS_METHODS.accountsPinTask, pinTask],
    [WS_METHODS.extensionsList, () => Effect.succeed(inventory)],
    [WS_METHODS.extensionsConnectorUpdate, updateConnector],
    [
      WS_METHODS.scheduledTasksSubscribe,
      () =>
        Stream.concat(
          Stream.make({ tasks: [{ id: "digest", title: "Weekly digest" }], timeZone: "UTC" }),
          Stream.never,
        ),
    ],
  ];
  for (const [method, answer] of answers) server.use(answerRpc(method, answer));
  return { now, editElsewhere, connectorWrites, [Symbol.dispose]: () => server.dispose() };
}

const group = (name: string) => page.getByRole("group", { name });
const menuOf = (name: string, index = 0) =>
  group(name).getByRole("button", { name: "Account menu" }).nth(index);
/** The newest notice's Undo, or that of one `before` it. */
const undo = (before = 0) => page.getByRole("button", { name: "Undo" }).nth(before).click();
const services = () => page.getByRole("button", { name: /^example\.com/ });

// One flow, one app: the app keeps what it read from its server for as long as the page lives.
it("sorts, turns off and runs a task as an account, each with a way back", async () => {
  const journal = site("Journal", "ada", "journal.example.com", { access: "ask" });
  const noa = site("Other", "noa", "journal.example.com");
  using server = accountsServer(
    [
      journal,
      site("Archive", "ada", "archive.example.com"),
      site("Forum", "ada", "forum.example.com", { access: "off" }),
      noa,
    ],
    [pin(journal.accountId, true)],
  );
  await using _app = await openApp("/settings/accounts");
  await page.getByRole("button", { name: "Show services" }).click();
  await services().click();

  // Off covers every way into the account, and nobody else's; Undo gives each its own back.
  const access = () => server.now().accounts.map(({ controls }) => controls.access);
  const turn = (to: "on" | "off", name = "ada") =>
    group(name).getByRole("button", { name: `Turn ${to} for agents` });
  await turn("off").click();
  await expect.element(turn("on")).toBeVisible();
  expect(access()).toEqual(["off", "off", "off", "allowed"]);
  await undo();
  await expect.element(turn("off")).toBeVisible();
  expect(access()).toEqual(["ask", "allowed", "off", "allowed"]);

  // Changed since it was turned off, a way is left as it is, and the person is told.
  await turn("off").click();
  await expect.element(turn("on")).toBeVisible();
  server.editElsewhere(journal.accountId, { updatedAt: "2026-12-25T00:00:00.000Z" });
  await undo();
  await expect.element(page.getByText("Changed access for 1 of 2 items").first()).toBeVisible();
  expect(access()).toEqual(["off", "allowed", "off", "allowed"]);

  // The task is held to one sign-in, let go of the account, and given back as it was.
  const held = group("ada").getByText("Runs only with Journal · Main");
  await expect.element(group("ada").getByText("Runs as this account")).toBeVisible();
  await menuOf("ada", 3).click();
  await page.getByRole("menuitemcheckbox", { name: "Only with Journal · Main" }).click();
  await expect.element(held).toBeVisible();
  await page.getByRole("menuitem", { name: "Stop running as this account" }).click();
  await expect.element(group("ada").getByText("Weekly digest")).not.toBeInTheDocument();
  await undo();
  await expect.element(held).toBeVisible();

  // The person says whose the connector is.
  const waysOfNoa = () =>
    confirmedWays({
      accounts: server.now().accounts,
      connectors: [drive],
      sets: server.now().accountSets,
    })({ type: "account", accountId: noa.accountId });
  await menuOf("Drive").click();
  await page.getByRole("menuitem", { name: "Same account as…" }).click();
  await expect.element(page.getByRole("heading", { name: "Same account as Drive" })).toBeVisible();
  await userEvent.fill(page.getByRole("searchbox", { name: "Find an account" }), "noa");
  await page.getByRole("button", { name: /^noa/ }).click();
  await expect.element(group("noa").getByRole("switch")).toBeChecked();
  expect(waysOfNoa()).toHaveLength(2);

  // Both go off with one press, and the connector only as it was shown, in the first change too.
  await turn("off", "noa").click();
  await expect.element(page.getByText("Agents can't use noa").first()).toBeVisible();
  await undo();
  await expect.element(turn("off", "noa")).toBeVisible();
  expect(server.connectorWrites).toEqual([
    { connectorId: DRIVE, enabled: false, ifUpdatedAt: AT },
    { connectorId: DRIVE, enabled: true, ifUpdatedAt: "2026-12-24T00:00:01.000Z" },
  ]);
  // The notice of the sorting is the one before that.
  await undo(1);
  await expect.element(group("Drive")).toBeVisible();
  expect(waysOfNoa()).toHaveLength(1);
});

it("opens Personal details from the ordinary Accounts list and returns to it", async () => {
  using _server = accountsServer([]);
  let saved: Extract<PersonalDetailsInput, { action: "save" }> | undefined;
  using _details = answerRpc(WS_METHODS.accountsDetails, (input: PersonalDetailsInput) =>
    Effect.sync(() => {
      if (input.action === "save") saved = input;
      if (input.action === "remove") saved = undefined;
      return {
        revision: "sample",
        items: saved ? [{ ...saved.fields, id: "entry" }] : [],
        ...(input.action === "show" ? { value: saved?.value } : {}),
      };
    }),
  );
  await using _app = await openApp("/settings/accounts");
  await page.getByRole("button", { name: "Personal details", exact: true }).click();
  await expect.element(page.getByRole("heading", { name: "Personal details" })).toBeVisible();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Add detail").click();
  await expect.element(button("By type")).not.toBeInTheDocument();
  await button("Email").click();
  const label = page.getByRole("textbox", { name: "Label", exact: true });
  await expect.element(label).toHaveFocus();
  await label.fill("Campus");
  await page.getByRole("textbox", { name: "Value", exact: true }).fill("contact@campus.example");
  for (const profile of ["University", "Work"]) {
    await button("Add to profile").click();
    await page.getByRole("textbox", { name: "Profile name", exact: true }).fill(profile);
    if (profile === "University")
      await page.getByRole("textbox", { name: "Role (optional)" }).fill("Teaching");
    if (profile === "University") await button("Add profile").click();
  }
  await button("Save").click();
  expect(saved?.fields.cards).toEqual(["University / Teaching", "Work"]);
  await button("By profile").click();
  await button("Unassigned").click();
  await expect.element(page.getByText("No matching details")).toBeVisible();
  await button("Work").click();
  await expect.element(page.getByText("Campus", { exact: true })).toBeVisible();
  await button("University").click();
  await button("Teaching").click();
  await button("By type").click();
  await expect.element(button("Filter by ID number")).not.toBeInTheDocument();
  await button("Filter by Email").click();
  await button("Show").click();
  await expect.element(page.getByText("contact@campus.example", { exact: true })).toBeVisible();
  await button("Edit").click();
  await expect.element(button("Edit")).not.toBeInTheDocument();
  await expect.element(button("Show")).not.toBeInTheDocument();
  await expect.element(label).toHaveValue("Campus");
  await button("Cancel").click();
  await expect.element(button("Filter by Email")).toHaveAttribute("aria-pressed", "true");
  await expect
    .element(page.getByText("contact@campus.example", { exact: true }))
    .not.toBeInTheDocument();
  await button("Edit").click();
  await button("Remove detail").click();
  await button("Remove everywhere").click();
  await expect.element(page.getByText("No details yet")).toBeVisible();
  await page.getByRole("button", { name: "Back to Accounts" }).click();
  await expect
    .element(page.getByRole("button", { name: "Personal details", exact: true }))
    .toBeVisible();
});

it("shows account dependencies without revealing values and edits through the owner", async () => {
  const journal = site("Journal", "ada", "journal.example.com");
  using _server = accountsServer([journal], [pin(journal.accountId, true)]);
  const reads: string[] = [];
  using _details = answerRpc(WS_METHODS.accountsDetails, (input: PersonalDetailsInput) =>
    Effect.sync(() => {
      reads.push(input.action);
      return {
        revision: "rev",
        items: [
          {
            kind: "email",
            id: "author",
            version: "1",
            label: "Author correspondence",
            cards: ["Campus / Research"],
            profiles: [],
            accounts: [journal.accountId],
            projects: [],
            purpose: "Submissions",
          },
        ],
      };
    }),
  );
  await using _app = await openApp("/settings/accounts");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Used by").click();
  const panel = page.getByRole("dialog", { name: "Used by" });
  await expect.element(panel.getByRole("link", { name: "Weekly digest" })).toBeVisible();
  const search = panel.getByRole("searchbox", { name: "Search connections" });
  await search.fill("Journal");
  await expect.element(panel.getByText("Author correspondence")).toBeVisible();
  await search.fill("Research");
  await expect.element(panel.getByRole("link", { name: "Weekly digest" })).not.toBeInTheDocument();
  await panel.getByRole("button", { name: "Manage" }).click();
  await expect.element(button("Show")).toBeVisible();
  await button("Back to connections").click();
  await expect.element(panel.getByText("Author correspondence")).toBeVisible();
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every((action) => action === "list")).toBe(true);
});

it("adds an existing ID to a role without reading the value or changing access", async () => {
  using _server = accountsServer([]);
  const metadata = { profiles: [], accounts: [], projects: [], purpose: "", version: "1" };
  const role = "University / Research";
  const research = { ...metadata, id: "study", kind: "name", label: "Researcher", cards: [role] };
  const governmentId = { ...metadata, id: "gov", kind: "id", label: "National ID", cards: [] };
  const calls: PersonalDetailsInput[] = [];
  using _details = answerRpc(WS_METHODS.accountsDetails, (input: PersonalDetailsInput) =>
    Effect.sync(() => {
      calls.push(input);
      return {
        revision: "sample",
        items: [
          research,
          input.action === "save" ? { ...governmentId, ...input.fields } : governmentId,
        ],
      };
    }),
  );
  await using _app = await openApp("/settings/accounts");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Personal details").click();
  await button("Filter by ID number").click();
  await expect.element(page.getByText("National ID", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Researcher", { exact: true })).not.toBeInTheDocument();
  await button("By profile").click();
  await button("University").click();
  await button("Research").click();
  await button("Add detail").click();
  await button("Add National ID to University / Research").click();
  await expect.element(page.getByText("National ID", { exact: true })).toBeVisible();
  const { id, version, ...fields } = governmentId;
  expect(calls.filter((item) => item.action !== "list")).toEqual([
    { action: "save", id, version, revision: "sample", fields: { ...fields, cards: [role] } },
  ]);
});

it("offers reload for a stale edit and a replacement field only for an unavailable value", async () => {
  using _server = accountsServer([]);
  let reason: "conflict" | "unavailable" = "conflict";
  using _details = answerRpc(WS_METHODS.accountsDetails, (input: PersonalDetailsInput) => {
    if (input.action === "show")
      return Effect.fail(new AccountsError({ reason, message: "Cannot open." }));
    return Effect.succeed({
      revision: "sample",
      items: [
        {
          id: "one",
          kind: "email",
          version: "one",
          label: "Contact",
          purpose: "",
          projects: [],
          accounts: [],
          profiles: [],
          cards: [],
        },
      ],
    });
  });
  await using _app = await openApp("/settings/accounts");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const value = page.getByRole("textbox", { name: "Value", exact: true });
  await button("Personal details").click();
  await button("Edit").click();
  await expect.element(button("Reload saved details")).toBeVisible();
  expect(value.query()).toBeNull();
  await button("Reload saved details").click();
  reason = "unavailable";
  await button("Edit").click();
  await expect.element(value).toBeVisible();
  await expect.element(button("Save")).toBeDisabled();
});
