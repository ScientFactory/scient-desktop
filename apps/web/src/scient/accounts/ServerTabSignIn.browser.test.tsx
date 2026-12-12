import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import {
  AccountId,
  EnvironmentId,
  ThreadId,
  defaultAccountControls,
  type AccountSummary,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { render } from "../../../test/render";
import { accountsState } from "./accountsState";
import { ServerTabSignIn } from "./ServerTabSignIn";

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  signIn: vi.fn(async () => ({ ok: true })),
  remove: vi.fn(async (_input: { accountId: string }) => ({
    ok: true,
    value: { removalId: "synthetic-removal" },
  })),
  accounts: [] as ReadonlyArray<object>,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({ data: { accountsProtocol: 2, accounts: state.accounts }, canWrite: true }),
  useAccountCommand: (command: unknown) =>
    command === accountsState.signInAsPerson
      ? state.signIn
      : command === accountsState.remove
        ? state.remove
        : vi.fn(),
}));

const login = (accountId: string, username: string, profileId = "main") =>
  ({
    accountId: AccountId.make(accountId),
    name: "idp.example.edu",
    details: { kind: "website", sites: ["idp.example.edu"], username, profileId },
    secrets: { password: { source: { type: "scient" } } },
    controls: defaultAccountControls("website"),
    status: "ok",
  }) as unknown as AccountSummary;

it("offers copies of one login as one choice", async () => {
  state.accounts = [
    // regression: one login imported twice, as CC\\corcosy and cc\\corcosy, was two choices.
    login("acc_synthupper", "CC\\corcosy"),
    login("acc_synthlower", "cc\\corcosy"),
    // With or without the domain may be one login saved twice: still two choices, for the person.
    login("acc_synthbare", "corcosy"),
  ];
  state.signIn.mockClear();
  const environmentId = EnvironmentId.make("synthetic-computer");
  await using _screen = await render(
    <ServerTabSignIn
      environmentId={environmentId}
      threadRef={scopeThreadRef(environmentId, ThreadId.make("synthetic-thread"))}
      previewTabId="synthetic-tab"
      profileId="main"
      url="https://idp.example.edu/login"
    />,
    { router: false },
  );
  await page.getByRole("button", { name: "Saved sign-ins for idp.example.edu" }).click();
  const fills = page.getByRole("button", { name: /^Fill / }).elements();
  expect(
    fills.map((button) => button.getAttribute("aria-label")?.toLowerCase()).toSorted(),
  ).toEqual(["fill cc\\corcosy", "fill corcosy"]);
  await page.getByRole("button", { name: /^Fill cc\\corcosy$/i }).click();
  expect(state.signIn).toHaveBeenCalledTimes(1);
});

it("removes the whole login from the key, its copies in other profiles too", async () => {
  state.accounts = [
    login("acc_synthmain1", "ada@example.edu"),
    login("acc_synthwork1", "Ada@Example.edu", "work"),
  ];
  state.remove.mockClear();
  const environmentId = EnvironmentId.make("synthetic-computer");
  await using _screen = await render(
    <ServerTabSignIn
      environmentId={environmentId}
      threadRef={scopeThreadRef(environmentId, ThreadId.make("synthetic-thread"))}
      previewTabId="synthetic-tab"
      profileId="main"
      url="https://idp.example.edu/login"
    />,
    { router: false },
  );
  await page.getByRole("button", { name: "Saved sign-ins for idp.example.edu" }).click();
  await page.getByRole("button", { name: "More for ada@example.edu" }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  // regression: only the copy that fills here went; Work's copy stayed in Saved passwords.
  await vi.waitFor(() =>
    expect(state.remove.mock.calls.map(([input]) => input.accountId).toSorted()).toEqual([
      "acc_synthmain1",
      "acc_synthwork1",
    ]),
  );
});
