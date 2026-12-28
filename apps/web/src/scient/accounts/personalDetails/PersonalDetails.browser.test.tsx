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
const text = (value: string) => page.getByText(value, { exact: true });
const back = () => button("Back to Personal details").click();
const show = () => button("Try a form").click();
const preferences = () => button("Email preferences").click();
const choose = async (field: string, label: string) => {
  await page.getByRole("button", { name: new RegExp("^(Change|Choose) " + field + "$") }).click();
  await page
    .getByRole("group", { name: field + " choices", exact: true })
    .getByRole("button", { name: label, exact: false })
    .click();
};

it("keeps the current name visible above the editor and the example choices", async () => {
  using _server = installFakeEnvironment([]);
  await using _app = await openApp(path);
  await expect.element(text("Mira Vale")).toBeVisible();
  await expect.element(button("Fill once")).not.toBeInTheDocument();
  await expect.element(page.getByRole("combobox")).not.toBeInTheDocument();
  await button("Edit Full name").click();
  const name = page.getByRole("textbox", { name: "Full name" });
  await expect.element(name).toHaveValue("Mira Vale");
  expect(name.element().getBoundingClientRect().top).toBeGreaterThan(
    text("Mira Vale").element().getBoundingClientRect().bottom,
  );
  await name.fill("Mira J. Vale");
  await button("Save changes").click();
  await expect.element(text("Mira J. Vale")).toBeVisible();
  await show();
  await button("Change Name").click();
  const group = page.getByRole("group", { name: "Name choices" });
  expect(group.element().getBoundingClientRect().top).toBeGreaterThan(
    text("Mira J. Vale").first().element().getBoundingClientRect().bottom,
  );
  await group.getByRole("button", { name: /Publishing name/ }).click();
  await expect.element(group).not.toBeInTheDocument();
  await expect.element(text("M. J. Vale")).toBeVisible();
  await back();
  await expect.element(text("Mira J. Vale")).toBeVisible();
});

it("keeps decisions separate through the Accounts route with a fictional request", async () => {
  using _server = installFakeEnvironment([]);
  await using _app = await openApp(path);
  await show();
  await expect.element(button("Fill once")).toBeDisabled();
  await back();
  await preferences();
  await page.getByRole("radio", { name: /Bay University/ }).click();
  await expect.element(button("Confirm preference")).toBeEnabled();
  await button("Try example").click();
  await page.getByRole("radio", { name: /North University/ }).click();
  await back();
  await show();
  await expect.element(button("Fill once")).toBeDisabled();
  await back();
  await preferences();
  await page
    .getByRole("textbox", { name: "Email preference" })
    .fill("Use my North University email");
  await button("Confirm preference").click();
  await back();
  await show();
  await expect.element(text("mira@north.example").first()).toBeVisible();
  await choose("Receipt email", "receipts@lab.example");
  await choose("Email", "mira@mail.example");
  await expect.element(text("mira@mail.example")).toBeVisible();
  await choose("Email", "mira@bay.example");
  await choose("Phone", "Skip this field");
  await button("Fill once").click();
  await expect.element(page.getByRole("textbox", { name: "Phone" })).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "Email", exact: true }))
    .toHaveValue("mira@bay.example");
  await expect.element(page.getByText("Last simulated submission")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("textbox", { name: "Receipt email", exact: true }))
    .toHaveValue("receipts@lab.example");
  await choose("Example sign-in", "mira@mail.example");
  await expect.element(button("Simulate submit")).not.toBeInTheDocument();
  await expect.element(button("Choose Receipt email")).toBeVisible();
  await expect.element(text("mira@north.example").first()).toBeVisible();
  await back();
  await preferences();
  await page.getByRole("textbox", { name: "Email preference" }).fill("Use my Bay email");
  await expect.element(page.getByText(/Replace .* with/)).toBeVisible();
  await back();
  await show();
  await expect.element(text("mira@north.example").first()).toBeVisible();
  await button("Fill once").click();
  await button("Leave without submitting").click();
  await button("New request").click();
  await expect.element(text("mira@north.example").first()).toBeVisible();
  await back();
  await button("Edit North University").click();
  await page.getByRole("checkbox", { name: /Conference registration/ }).click();
  await button("Save changes").click();
  await show();
  await expect.element(button("Fill once")).toBeDisabled();
  await expect.element(page.getByText(/Preference unavailable/)).toBeVisible();
  await back();
  await preferences();
  await button("Clear preference").click();
  await back();
  await show();
  await expect.element(text("mira@bay.example").first()).toBeVisible();
  await choose("Form", "Travel booking");
  const metadata = page.getByRole("switch", { name: "Share field names" });
  await metadata.click();
  await expect.element(page.getByText(/Shared field names/)).not.toBeInTheDocument();
  await choose("Phone", "Skip this field");
  await choose("Government ID", "National ID");
  await button("Fill once").click();
  await expect
    .element(page.getByRole("textbox", { name: "Government ID" }))
    .toHaveValue("Private entry");
  await expect
    .element(page.getByText("Shared field names · Name, Email, Address", { exact: true }))
    .toBeVisible();
  await expect.element(metadata).not.toBeInTheDocument();
  await button("Leave without submitting").click();
  await expect.element(page.getByText("Filled without submission")).toBeVisible();
  await expect.element(page.getByText(/Shared field names/)).toBeVisible();
  await button("New request").click();
  await expect.element(page.getByText(/Shared field names/)).not.toBeInTheDocument();
  await choose("Form", "Campus access");
  await expect.element(button("Choose ID")).toBeVisible();
  await expect.element(page.getByText("Private sign-in · campus.example")).toBeVisible();
  await choose("Form", "Conference billing");
  await expect.element(metadata).not.toBeChecked();
  await expect.element(button("Simulate submit")).not.toBeInTheDocument();
  await expect.element(text("receipts@lab.example").first()).toBeVisible();
  await button("Fill once").click();
  await button("Simulate submit").click();
  await expect.element(page.getByText("Last simulated submission")).toBeVisible();
  await back();
  await button("Edit Mobile").click();
  await page.getByRole("textbox", { name: "Phone" }).fill("+1 202 555 0147");
  await button("Save changes").click();
  await show();
  await button("Fill once").click();
  await expect.element(page.getByRole("textbox", { name: "Phone" })).toHaveValue("+1 202 555 0147");
  await expect.element(page.getByText(/receipts@lab.example.*0116/)).toBeVisible();
  await back();
  await button("Undo last edit").click();
  await expect.element(page.getByText("+1 202 555 0116", { exact: true })).toBeVisible();
  await button("Reset demo").click();
  await show();
  await expect.element(button("Fill once")).toBeDisabled();
  await expect.element(page.getByText("Last simulated submission")).not.toBeInTheDocument();
  button("Cancel").element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Request cancelled")).toBeVisible();
});
