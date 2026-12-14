import "~/index.css";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId, defaultBrowserProfileRecord } from "@t3tools/contracts";
import { render, stubGlobal } from "../../../test/render";
import { ChromeProfiles } from "./ChromeProfiles";

vi.mock("~/scient/sameHost", () => ({ sameHostEnvironmentIdsAtom: Atom.make(new Set(["local"])) }));

it("discovers only when opened, manages the selected profile and refreshes on return", async () => {
  const chromeProfiles = vi.fn(async () => [
    { id: "a", name: "University" as string | null },
    { id: "b", name: null },
  ]);
  const openChromeSettings = vi.fn(async () => true);
  const prepareChromeExtension = vi.fn();
  const existingChromeExtension = vi.fn(async () => "/existing/extension");
  using _bridge = stubGlobal("desktopBridge", {
    accounts: {
      chromeProfiles,
      openChromeSettings,
      prepareChromeExtension,
      existingChromeExtension,
    },
  });
  await using _screen = await render(
    <ChromeProfiles environmentId={EnvironmentId.make("local")} disabled={false} />,
  );
  expect(chromeProfiles).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Connect Chrome" }).click();
  const manage = page.getByRole("button", { name: "Open sharing settings for University" });
  await expect.element(manage).toBeVisible();
  expect(openChromeSettings).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Add another profile" }).click();
  await expect.element(page.getByText("/existing/extension")).toBeVisible();
  expect(prepareChromeExtension).not.toHaveBeenCalled();
  await manage.click();
  expect(openChromeSettings).toHaveBeenCalledWith("a");
  openChromeSettings.mockResolvedValueOnce(false);
  chromeProfiles.mockResolvedValueOnce([{ id: "c", name: "Lab" }]);
  await manage.click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Open sharing settings for Lab" }))
    .toBeVisible();
  await expect.element(manage).not.toBeInTheDocument();
  chromeProfiles.mockResolvedValue([]);
  window.dispatchEvent(new Event("focus"));
  await expect.element(page.getByRole("button", { name: "Prepare extension" })).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

it("guides manual loading and opens only the profile chosen after discovery", async () => {
  const chromeProfiles = vi
    .fn<() => Promise<{ id: string; name: string | null; profileId?: string }[]>>()
    .mockResolvedValue([]);
  const prepareChromeExtension = vi
    .fn()
    .mockResolvedValueOnce({ status: "missing" })
    .mockResolvedValueOnce({ status: "outdated" })
    .mockRejectedValueOnce(new Error("private installer output"))
    .mockResolvedValueOnce({ status: "ready", folder: "/synthetic/Scient Agent/extension" });
  const revealChromeExtension = vi.fn(async () => true);
  const openChromeSettings = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { chromeProfiles, prepareChromeExtension, revealChromeExtension, openChromeSettings },
  });
  await using _screen = await render(
    <ChromeProfiles environmentId={EnvironmentId.make("local")} disabled={false} />,
  );
  await page.getByRole("button", { name: "Connect Chrome" }).click();
  const prepare = page.getByRole("button", { name: "Prepare extension" });
  await expect.element(prepare).toBeVisible();
  expect(prepareChromeExtension).not.toHaveBeenCalled();
  await prepare.click();
  const retry = page.getByRole("button", { name: "Try again" });
  await expect.element(page.getByText("Install Scient Agent", { exact: false })).toBeVisible();
  await retry.click();
  await expect.element(page.getByText("Update it", { exact: false })).toBeVisible();
  await retry.click();
  await expect.element(page.getByText("Couldn’t prepare", { exact: false })).toBeVisible();
  expect(page.getByText("private installer output").query()).toBeNull();
  await retry.click();
  await expect.element(page.getByText("/synthetic/Scient Agent/extension")).toBeVisible();
  await page.getByRole("button", { name: "Show folder" }).click();
  expect(revealChromeExtension).toHaveBeenCalledExactlyOnceWith();
  chromeProfiles.mockResolvedValue([
    { id: "session-a", name: "Lab", profileId: "stable-a" },
    { id: "session-b", name: null },
  ]);
  window.dispatchEvent(new Event("focus"));
  const select = page.getByRole("button", { name: "Open sharing settings for Chrome profile 2" });
  await expect.element(select).toBeVisible();
  expect(openChromeSettings).not.toHaveBeenCalled();
  await select.click();
  expect(openChromeSettings).toHaveBeenCalledExactlyOnceWith("session-b");
  await page.getByRole("button", { name: "Open sharing settings for Lab" }).click();
  expect(openChromeSettings).toHaveBeenLastCalledWith("session-a");
});

it("matches permissions by the stable profile id while consent follows the current session", async () => {
  const profileId = "chrome-" + "a".repeat(32);
  const id = "chrome-" + "b".repeat(32);
  const chromeProfiles = vi.fn(async () => [{ id, profileId, name: "Lab" }]);
  const openChromeSettings = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", { accounts: { chromeProfiles, openChromeSettings } });
  await using _screen = await render(
    <ChromeProfiles
      environmentId={EnvironmentId.make("local")}
      disabled={false}
      records={[{ ...defaultBrowserProfileRecord(profileId), access: "off" }]}
    />,
  );
  await expect.element(page.getByRole("button", { name: "Off" })).toBeVisible();
  expect(openChromeSettings).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Connect Chrome" }).click();
  await page.getByRole("button", { name: "Open sharing settings for Lab" }).click();
  expect(openChromeSettings).toHaveBeenCalledExactlyOnceWith(id);
});

it("does not expose the local browser in another computer's settings", async () => {
  const chromeProfiles = vi.fn();
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { chromeProfiles, openChromeSettings: vi.fn() },
  });
  await using _screen = await render(
    <ChromeProfiles environmentId={EnvironmentId.make("remote")} disabled={false} records={[]} />,
  );
  expect(page.getByRole("button", { name: "Connect Chrome" }).query()).toBeNull();
  expect(chromeProfiles).not.toHaveBeenCalled();
});
