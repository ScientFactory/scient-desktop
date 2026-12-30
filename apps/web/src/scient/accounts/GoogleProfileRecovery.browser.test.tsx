import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, stubGlobal } from "../../../test/render";
import { GoogleProfileRecovery } from "./GoogleProfileRecovery";

it("checks the requested addresses, keeps working sessions and offers no replacement for unknown results", async () => {
  const googleSessions = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([
      { email: "one@example.org", valid: true },
      { email: "other@example.org", valid: true },
    ])
    .mockResolvedValueOnce([
      { email: "one@example.org", valid: true },
      { email: "TWO@example.org", valid: true },
    ])
    .mockResolvedValueOnce([]);
  using _bridge = stubGlobal("desktopBridge", { accounts: { googleSessions } });
  const copy = vi.fn();
  const connect = vi.fn();
  await using _screen = await render(
    <GoogleProfileRecovery
      environmentId={EnvironmentId.make("synthetic")}
      profileId="work"
      onChecked={vi.fn().mockResolvedValue(true)}
      name="Work"
      addresses={["one@example.org", "two@example.org"]}
      disabled={false}
      signIn={vi.fn()}
      newProfile={vi.fn()}
      connectChrome={connect}
      copy={{ label: "Copy from Work", run: copy }}
    />,
  );
  const start = page.getByRole("button", { name: "Check Google sign-in" });
  const again = page.getByRole("button", { name: "Check again" });
  const replace = page.getByRole("button", { name: "Copy from Work" });
  expect(googleSessions).not.toHaveBeenCalled();
  await start.click();
  await expect.element(page.getByText("Couldn't check").first()).toBeVisible();
  expect(googleSessions).toHaveBeenCalledExactlyOnceWith("work", "synthetic");
  expect(replace.query()).toBeNull();
  await again.click();
  await expect.element(page.getByText("Signed out", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Signed in", { exact: true }).first()).toBeVisible();
  await expect.element(page.getByText("other@example.org")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "New profile" })).toBeVisible();
  expect(replace.query()).toBeNull();
  expect(page.getByText("New Google sign-in").query()).toBeNull();
  await again.click();
  await page.getByRole("button", { name: "Done" }).click();
  await start.click();
  await expect.element(replace).toBeVisible();
  await page.getByRole("button", { name: "Connect Chrome" }).click();
  expect(connect).toHaveBeenCalledOnce();
  expect(copy).not.toHaveBeenCalled();
});

it("ignores a response from a dismissed check", async () => {
  const first = Promise.withResolvers<[]>();
  const seen = vi.fn().mockResolvedValue(true);
  const googleSessions = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce([]);
  using _bridge = stubGlobal("desktopBridge", { accounts: { googleSessions } });
  await using _screen = await render(
    <GoogleProfileRecovery
      environmentId={EnvironmentId.make("synthetic")}
      profileId="home"
      onChecked={seen}
      name="Home"
      addresses={["two@example.org"]}
      disabled={false}
      signIn={vi.fn()}
    />,
  );
  const start = page.getByRole("button", { name: "Check Google sign-in" });
  await start.click();
  await expect.element(page.getByText("Checking…")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await start.click();
  await expect.element(page.getByText("New Google sign-in")).toBeVisible();
  first.resolve([]);
  await first.promise;
  expect(seen).toHaveBeenCalledOnce();
  await expect.element(page.getByText("Signed out", { exact: true })).toBeVisible();
});

it("keeps a confirmed address visible while another awaits a second check", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { googleSessions: async () => [{ email: "ONE@example.org", valid: true }] },
  });
  await using _screen = await render(
    <GoogleProfileRecovery
      environmentId={EnvironmentId.make("synthetic")}
      profileId="work"
      name="Work"
      addresses={["one@example.org", "two@example.org"]}
      onChecked={async () => false}
      disabled={false}
      signIn={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Check Google sign-in" }).click();
  await expect.element(page.getByText("Signed in", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Couldn't check")).toBeVisible();
  expect(page.getByText("New Google sign-in").query()).toBeNull();
});

it("keeps recovery available for the signed-out address while a different address is pending", async () => {
  using _bridge = stubGlobal("desktopBridge", { accounts: { googleSessions: async () => [] } });
  await using _screen = await render(
    <GoogleProfileRecovery
      environmentId={EnvironmentId.make("synthetic")}
      profileId="work"
      name="Work"
      addresses={["one@example.org", "two@example.org"]}
      states={[
        { email: "one@example.org", state: "signed-out" },
        { email: "two@example.org", state: "pending" },
      ]}
      onChecked={async () => "pending" as const}
      disabled={false}
      signIn={vi.fn()}
    />,
  );
  await page.getByRole("button", { name: "Check Google sign-in" }).click();
  await expect.element(page.getByText("Signed out", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Checking again within a minute")).toBeVisible();
  await expect.element(page.getByText("New Google sign-in")).toBeVisible();
  expect(page.getByText("Couldn't check").query()).toBeNull();
});
