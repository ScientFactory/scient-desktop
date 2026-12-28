import "~/index.css";

import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { installFakeEnvironment, type FakeDriver } from "../../../../test/fakeEnvironment";
import { loadAppCode, openApp } from "../../../../test/openApp";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the fake environment replaces only the connection driver.
vi.mock(
  "../../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const path = "/settings/accounts?personalDetails=demo";
await loadAppCode("/settings/accounts");

const button = (name: string) => page.getByRole("button", { name, exact: true });
const select = (name: string) => page.getByRole("combobox", { name, exact: true });

it("keeps decisions separate through the Accounts route with a fictional request", async () => {
  using _server = installFakeEnvironment([]);
  await using _app = await openApp(path);
  await expect.element(button("Fill once")).toBeDisabled();
  await button("Preferences").click();
  await button("Try example").click();
  await select("Which university?").selectOptions("north");
  await button("Request").click();
  await expect.element(button("Fill once")).toBeDisabled();
  await button("Preferences").click();
  await page
    .getByRole("textbox", { name: "Email preference" })
    .fill("Use my North University email");
  await button("Confirm preference").click();
  await button("Request").click();
  await expect.element(select("Email")).toHaveValue("north");
  await select("Receipt email").selectOptions("finance");
  await select("Email").selectOptions("bay");
  await select("Phone").selectOptions("");
  await button("Fill once").click();
  await expect.element(page.getByRole("textbox", { name: "Phone" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "Email", exact: true }))
    .toHaveValue("mira@bay.example");
  await expect.element(page.getByText("Last simulated submission")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "Receipt email", exact: true }))
    .toHaveValue("receipts@lab.example");
  await select("Signed in as").selectOptions("personal");
  await expect.element(button("Simulate submit")).not.toBeInTheDocument();
  await expect.element(select("Receipt email")).toHaveValue("");
  await expect.element(select("Email")).toHaveValue("north");
  await button("Preferences").click();
  await page.getByRole("textbox", { name: "Email preference" }).fill("Use my Bay email");
  await expect.element(page.getByText(/Replace .* with/)).toBeVisible();
  await button("Request").click();
  await expect.element(select("Email")).toHaveValue("north");
  await button("Fill once").click();
  await button("Discard form").click();
  await button("New request").click();
  await expect.element(select("Email")).toHaveValue("north");
  await button("Details").click();
  await button("Edit North University").click();
  await page.getByRole("checkbox", { name: /Conference registration/ }).click();
  await button("Save changes").click();
  await button("Request").click();
  await expect.element(button("Fill once")).toBeDisabled();
  await expect.element(page.getByText(/Preference unavailable/)).toBeVisible();
  await button("Preferences").click();
  await button("Clear preference").click();
  await button("Request").click();
  await expect.element(select("Email")).toHaveValue("bay");
  await select("Example task").selectOptions("travel");
  const metadata = page.getByRole("switch", { name: "Share field names" });
  await metadata.click();
  await expect
    .element(page.getByText("Available fields · Name, Email, Phone, Address"))
    .toBeVisible();
  await metadata.click();
  await expect.element(page.getByText(/Available fields/)).not.toBeInTheDocument();
  await metadata.click();
  await select("Government ID").selectOptions("id");
  await button("Fill once").click();
  await expect
    .element(page.getByRole("textbox", { name: "Government ID" }))
    .toHaveValue("Private entry");
  expect(document.body.innerHTML).not.toContain("FICTIONAL-ID-000");
  await select("Example task").selectOptions("billing");
  await expect.element(metadata).not.toBeChecked();
  await expect.element(button("Simulate submit")).not.toBeInTheDocument();
  await expect.element(select("Email")).toHaveValue("finance");
  await button("Fill once").click();
  await button("Simulate submit").click();
  await expect.element(page.getByText("Last simulated submission")).toBeVisible();
  await button("Details").click();
  await button("Edit Mobile").click();
  await select("Sample value").selectOptions("+1 202 555 0147");
  await button("Save changes").click();
  await button("Request").click();
  await button("Fill once").click();
  await expect.element(page.getByRole("textbox", { name: "Phone" })).toHaveValue("+1 202 555 0147");
  await expect.element(page.getByText(/receipts@lab.example.*0116/)).toBeVisible();
  await button("Details").click();
  await button("Undo last edit").click();
  await expect.element(page.getByText("+1 202 555 0116", { exact: true })).toBeVisible();
  await button("Reset demo").click();
  await expect.element(button("Fill once")).toBeDisabled();
  await expect.element(page.getByText("Last simulated submission")).not.toBeInTheDocument();
  button("Cancel").element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Request cancelled")).toBeVisible();
});
