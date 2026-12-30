import "../../index.css";
import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { accountsAvailability, accountsNeedYou } from "../../scient/accounts/accountsState";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsSidebarNav } from "./SettingsSidebarNav";

const COMPUTER = EnvironmentId.make("lab-computer");

/** The nav scoped to one computer, which has Accounts with a request waiting, or is too old to. */
const renderNav = ({ accounts }: { accounts: boolean }) =>
  render(
    <RegistryProvider
      initialValues={[
        [accountsAvailability(COMPUTER), accounts],
        [accountsNeedYou(COMPUTER), accounts],
      ]}
    >
      <SidebarProvider defaultOpen>
        <SettingsSidebarNav pathname="/settings/general" />
      </SidebarProvider>
    </RegistryProvider>,
    { router: `/settings/general?machine=${COMPUTER}` },
  );

async function wideViewport() {
  const { innerWidth, innerHeight } = window;
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
}

it.each([
  { name: "offers Accounts and its waiting mark where the computer has them", accounts: true },
  { name: "leaves Accounts out of the nav and search on an older computer", accounts: false },
])("$name", async ({ accounts }) => {
  await using _viewport = await wideViewport();
  await using screen = await renderNav({ accounts });
  await expect.element(screen.getByRole("button", { name: "Extensions" })).toBeVisible();
  const count = accounts ? 1 : 0;
  expect(screen.getByRole("button", { name: /^Accounts & secrets/ }).elements()).toHaveLength(
    count,
  );
  expect(screen.getByRole("img", { name: "Needs you" }).elements()).toHaveLength(count);

  await screen.getByRole("combobox", { name: "Search settings" }).fill("accounts & secrets");
  const result = screen.getByRole("option", { name: /^Accounts & secrets/ }).first();
  if (accounts) await expect.element(result).toBeVisible();
  else await expect.element(screen.getByText("No settings found")).toBeVisible();
});

it("opens a page's outline, which the icon rail hides", async () => {
  await using _viewport = await wideViewport();
  await using screen = await renderNav({ accounts: false });
  await screen.getByRole("button", { name: "Show General sections" }).click();
  await screen.getByRole("button", { name: "Confirmations" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.hash).toBe("confirmations"));

  await page.viewport(640, 800);
  await expect.element(screen.getByText("Confirmations")).not.toBeVisible();
});
