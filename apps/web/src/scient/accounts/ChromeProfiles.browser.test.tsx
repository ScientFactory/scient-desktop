import "~/index.css";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId } from "@t3tools/contracts";
import { render, stubGlobal } from "../../../test/render";
import { ChromeProfiles } from "./ChromeProfiles";

vi.mock("~/scient/sameHost", () => ({ sameHostEnvironmentIdsAtom: Atom.make(new Set(["local"])) }));

it("discovers only when opened, manages the selected profile and refreshes on return", async () => {
  const chromeProfiles = vi.fn(async () => [
    { id: "a", name: "University" as string | null },
    { id: "b", name: null },
  ]);
  const openChromeSettings = vi.fn(async () => true);
  using _bridge = stubGlobal("desktopBridge", { accounts: { chromeProfiles, openChromeSettings } });
  await using _screen = await render(
    <ChromeProfiles environmentId={EnvironmentId.make("local")} disabled={false} />,
  );
  expect(chromeProfiles).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Manage Chrome" }).click();
  const manage = page.getByRole("button", { name: "Open sharing settings for University" });
  await expect.element(manage).toBeVisible();
  expect(openChromeSettings).not.toHaveBeenCalled();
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
  await expect
    .element(page.getByText("scient-agent browser-relay install --no-chrome"))
    .toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

it("does not expose the local browser in another computer's settings", async () => {
  const chromeProfiles = vi.fn();
  using _bridge = stubGlobal("desktopBridge", {
    accounts: { chromeProfiles, openChromeSettings: vi.fn() },
  });
  await using _screen = await render(
    <ChromeProfiles environmentId={EnvironmentId.make("remote")} disabled={false} />,
  );
  expect(page.getByRole("button", { name: "Manage Chrome" }).query()).toBeNull();
  expect(chromeProfiles).not.toHaveBeenCalled();
});
