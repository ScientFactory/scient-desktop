import "~/index.css";
import type { BrowserImportSource } from "@t3tools/contracts/browserImport";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render, stubGlobal } from "../../../test/render";
import { BrowserImportWizard } from "./BrowserImportWizard";

function wizard(id: BrowserImportSource["id"], onImport = vi.fn()) {
  return (
    <BrowserImportWizard
      source={{ id, name: id, profiles: [{ directory: "Default", name: "Personal" }] }}
      destinationEnvironmentName="This computer"
      targetProfiles={[{ id: "main", name: "Main" }]}
      canCreateProfile
      onImport={onImport}
      onRefreshSource={vi.fn()}
      onOpenFullDiskAccessSettings={vi.fn()}
      onClose={vi.fn()}
    />
  );
}

it("explains the macOS Keychain choices before a Chromium import without adding a step", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const onImport = vi.fn().mockResolvedValue({ kind: "blocked", reason: "needsKeychainApproval" });
  await using _screen = await render(wizard("brave", onImport));
  await expect
    .element(
      page.getByText(
        "macOS may ask for Keychain access. “Allow” grants access once. “Always Allow” gives the app named in the prompt ongoing access to that item. Deny unexpected prompts.",
      ),
    )
    .toBeVisible();
  expect(onImport).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(onImport).toHaveBeenCalledOnce();
});

it.each([
  ["darwin", "safari"],
  ["darwin", "firefox"],
  ["darwin", "zen"],
  ["linux", "chrome"],
  ["win32", "chromium"],
] as const)("omits the Keychain guidance on %s for %s", async (platform, source) => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => platform });
  await using _screen = await render(wizard(source));
  await expect.element(page.getByRole("button", { name: "Import", exact: true })).toBeEnabled();
  await expect.element(page.getByText(/Keychain/)).not.toBeInTheDocument();
});
