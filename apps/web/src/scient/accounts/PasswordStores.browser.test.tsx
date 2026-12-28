import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AccountsSnapshot } from "@t3tools/contracts/scient/accounts";
import { render } from "../../../test/render";
import { PasswordStores } from "./PasswordStores";
import "~/index.css";
import "./accounts.css";

const test = vi.hoisted(() => ({ read: vi.fn(), external: vi.fn() }));
vi.mock("~/components/settings/useAvailableSettingsSearchItems", () => ({
  useHasSecretProvidersEnvironment: () => false,
}));
vi.mock("./useAccounts", () => ({
  usePasswordStorePermission: () => true,
  useAccountCommand: () => test.read,
}));
vi.mock("~/scient/sameHost", async () => ({
  // Vitest hoists this factory before the test module's static imports.
  sameHostEnvironmentIdsAtom: (await import("effect/reactivity")).Atom.make(new Set(["synthetic"])),
}));
vi.mock("~/localApi", () => ({ readLocalApi: () => ({ shell: { openExternal: test.external } }) }));
function fixture(
  scient: AccountsSnapshot["stores"]["scient"],
  environment = "synthetic",
  canWrite = true,
) {
  return (
    <main className="mx-auto max-w-3xl p-5">
      <PasswordStores
        environmentId={EnvironmentId.make(environment)}
        canWrite={canWrite}
        onConnect={() => {}}
        snapshot={
          {
            accountsProtocol: 6,
            agentAccess: true,
            stores: {
              scient,
              keychain: { platform: "macos", available: scient.protection === "keychain" },
              onePassword: { state: "not-connected" },
              cli: {
                bitwarden: { state: "not-connected" },
                "proton-pass": { state: "not-connected" },
              },
            },
          } as unknown as AccountsSnapshot
        }
      />
    </main>
  );
}
const button = (name: string) => page.getByRole("button", { name, exact: true });
const native = { protection: "keychain", credentialsHelper: true, usesHelper: true } as const;
const legacy = { ...native, usesHelper: false } as const;
const file = { ...legacy, protection: "file" } as const;
const encryptedStatus = "Built-in · Encrypted";
const vault = () => button("Manage Scient vault");
const advanced = async () => {
  await vault().click();
  await page.getByText("Advanced").click();
};
const standard = () => page.getByRole("radio", { name: /^Standard/ });
const enhanced = () => page.getByRole("radio", { name: /^Enhanced/ });

function mockMac() {
  test.read.mockReset();
  test.external.mockClear();
  return vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
}
it("keeps Apple password storage separate from Scient vault protection", async () => {
  vi.stubGlobal("desktopBridge", { openExternal: test.external });
  const platform = mockMac();
  try {
    await using screen = await render(fixture(native));
    await expect.element(page.getByText("Password managers")).toBeVisible();
    await button("Manage macOS Keychain").click();
    await expect.element(page.getByText(/select System keychain/)).toBeVisible();
    await expect.element(page.getByRole("radiogroup")).not.toBeInTheDocument();
    await expect.element(button("Check access")).not.toBeInTheDocument();
    expect(test.external).not.toHaveBeenCalled();
    await button("Open Keychain Access").click();
    expect(test.external).toHaveBeenCalledWith("scient-accounts://keychain");
    await button("Done").click();
    await screen.rerender(fixture(file));
    await button("Manage macOS Keychain").click();
    await expect
      .element(page.getByText(/Saving passwords to Keychain is unavailable/))
      .toBeVisible();
    await screen.rerender(fixture(native, "remote"));
    await expect.element(button("Manage macOS Keychain")).not.toBeInTheDocument();
    await expect.element(button("Open Keychain Access")).not.toBeInTheDocument();
    expect(test.read).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
it("shows agent status and requests no vault change when Advanced is collapsed", async () => {
  const move = vi.fn();
  vi.stubGlobal("desktopBridge", {
    openExternal: test.external,
    accounts: { moveVaultToKeychain: move },
  });
  const platform = mockMac();
  try {
    await using _screen = await render(fixture(legacy));
    await vault().click();
    await expect.element(page.getByText("Enabled", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Not checked")).toBeVisible();
    await expect.element(page.getByText(/To revoke access/)).not.toBeVisible();
    await expect.element(page.getByText(/Scient Credentials runs on your Mac/)).not.toBeVisible();
    const more = page.getByText("Advanced");
    await more.click();
    await enhanced().click();
    await expect.element(button("Continue")).toBeVisible();
    await more.click();
    await expect.element(button("Continue")).not.toBeInTheDocument();
    await button("Done").click();
    expect(test.read).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
it("checks the selected vault only on request, never treats a stale response as success", async () => {
  vi.stubGlobal("desktopBridge", { openExternal: test.external });
  const platform = mockMac();
  try {
    await using screen = await render(fixture(native));
    await advanced();
    expect(test.read).not.toHaveBeenCalled();
    await expect.element(standard()).not.toBeInTheDocument();
    await button("Open Keychain Access").click();
    expect(test.external).toHaveBeenCalledWith("scient-accounts://keychain");
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...native, verified: true } } },
    });
    await button("Check access").click();
    expect(test.read).toHaveBeenCalledWith({ verifyVault: true, omitExternalIdentities: true });
    await expect.element(page.getByText("Verified access to the open vault.")).toBeVisible();
    test.read.mockResolvedValueOnce({ ok: true, value: { stores: { scient: native } } });
    await button("Check access").click();
    await expect.element(page.getByText(/Couldn’t verify/)).toBeVisible();
    await screen.rerender(fixture({ protection: "file", credentialsHelper: true }, "remote"));
    await advanced();
    await expect.element(page.getByText(/This vault uses a private file/)).toBeVisible();
    await expect.element(button("Open Keychain Access")).not.toBeInTheDocument();
    await expect.element(page.getByText(/Couldn’t verify/)).not.toBeInTheDocument();
    await screen.rerender(fixture({ protection: "keychain" }, "remote"));
    await advanced();
    await expect.element(button("Check access")).not.toBeInTheDocument();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
it("distinguishes checking a private file, moving it, and silently probing Keychain", async () => {
  const move = vi.fn().mockResolvedValue(false);
  vi.stubGlobal("desktopBridge", {
    openExternal: test.external,
    accounts: { moveVaultToKeychain: move },
  });
  const platform = mockMac();
  try {
    const copy = { ...file, developmentIdentity: true };
    await using screen = await render(fixture(copy));
    await advanced();
    await expect.element(standard()).not.toBeInTheDocument();
    await button("Done").click();
    await screen.rerender(fixture(file));
    await expect.element(page.getByText(encryptedStatus)).not.toBeInTheDocument();
    await advanced();
    await expect.element(page.getByRole("radio", { name: /^Local file/ })).toBeChecked();
    await standard().click();
    expect(test.read).not.toHaveBeenCalled();
    // The standard move still uses the current server protocol, without restarting.
    test.read.mockClear().mockResolvedValueOnce({ ok: true });
    await button("Move protection to keychain").click();
    expect(test.read).toHaveBeenCalledWith({});
    await screen.rerender(fixture(copy));
    expect(move).not.toHaveBeenCalled();
    await advanced();
    await expect.element(standard()).not.toBeInTheDocument();
    await expect.element(button("Open Keychain Access")).not.toBeInTheDocument();
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...copy, verified: true } } },
    });
    await button("Check access").click();
    await expect.element(page.getByText("Verified access to the open vault.")).toBeVisible();
    expect(move).not.toHaveBeenCalled();
    await enhanced().click();
    await button("Continue").click();
    expect(move).toHaveBeenCalledTimes(1);
    await screen.rerender(fixture(native));
    await advanced();
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...native, verified: true, keychainCheck: "interaction" } } },
    });
    await button("Check access").click();
    await expect.element(page.getByText(/needs approval for a new session/)).toBeVisible();
    await screen.rerender(fixture({ ...file, protection: "keychain" }));
    await expect.element(button("Move protection to keychain")).not.toBeInTheDocument();
    await advanced();
    await expect.element(enhanced()).toBeVisible();
    await expect.element(page.getByText(/Older versions and the CLI/)).not.toBeInTheDocument();
    await screen.rerender(fixture(file, "remote"));
    await expect.element(button("Move protection to keychain")).not.toBeInTheDocument();
    await advanced();
    await expect.element(enhanced()).not.toBeInTheDocument();
    await expect.element(standard()).not.toBeInTheDocument();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("does not offer a switch without the matching local bridge and permission", async () => {
  const move = vi.fn();
  const platform = mockMac();
  vi.stubGlobal("desktopBridge", { openExternal: test.external });
  try {
    await using screen = await render(fixture(legacy));
    await advanced();
    await expect.element(enhanced()).not.toBeInTheDocument();
    await button("Done").click();
    vi.stubGlobal("desktopBridge", {
      openExternal: test.external,
      accounts: { moveVaultToKeychain: move },
    });
    for (const ineligible of [
      fixture(legacy, "remote"),
      fixture(legacy, "synthetic", false),
      fixture({ ...legacy, credentialsHelper: false }),
      fixture({ protection: "keychain", credentialsHelper: true }),
    ]) {
      await screen.rerender(ineligible);
      await advanced();
      await expect.element(enhanced()).not.toBeInTheDocument();
      await button("Done").click();
    }
    expect(move).not.toHaveBeenCalled();
    expect(test.read).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("reviews a legacy vault before requesting a move and never restores during upgrade", async () => {
  const move = vi.fn().mockResolvedValue(false);
  const restore = vi.fn();
  vi.stubGlobal("desktopBridge", {
    openExternal: test.external,
    accounts: { moveVaultToKeychain: move, restoreVaultCompatibility: restore },
  });
  const platform = mockMac();
  try {
    await using screen = await render(fixture(legacy));
    await expect.element(screen.getByText(encryptedStatus)).toBeVisible();
    await advanced();
    await expect.element(standard()).toBeChecked();
    await expect.element(page.getByText(/Older versions and the CLI/)).not.toBeInTheDocument();
    await expect.element(page.getByText(/Scient Credentials runs on your Mac/)).toBeVisible();
    await enhanced().click();
    await expect.element(page.getByText(/Older versions and the CLI/)).toBeVisible();
    await button("Cancel").click();
    await expect.element(standard()).toBeChecked();
    await expect.element(page.getByText(/Older versions and the CLI/)).not.toBeInTheDocument();
    expect(move).not.toHaveBeenCalled();
    expect(test.read).not.toHaveBeenCalled();
    await enhanced().click();
    await button("Continue").click();
    expect(move).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("restores compatibility only on request and returns to the standard status", async () => {
  const move = vi.fn();
  const restore = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopBridge", {
    openExternal: test.external,
    accounts: { moveVaultToKeychain: move, restoreVaultCompatibility: restore },
  });
  const platform = mockMac();
  try {
    await using screen = await render(fixture(native, "remote"));
    await advanced();
    await expect.element(standard()).not.toBeInTheDocument();
    await screen.rerender(fixture({ ...native, credentialsHelper: false }));
    await advanced();
    await expect.element(standard()).not.toBeInTheDocument();
    await screen.rerender(fixture(native, "synthetic", false));
    await advanced();
    await expect.element(standard()).not.toBeInTheDocument();
    await screen.rerender(fixture({ ...native, developmentIdentity: true }));
    await expect.element(standard()).not.toBeInTheDocument();
    await screen.rerender(fixture({ ...native, moveFailed: true }));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The move did not finish. Your original vault is still in use.");
    await expect.element(enhanced()).toBeChecked();
    await expect.element(page.getByText(/Previous Keychain permissions/)).not.toBeInTheDocument();
    await standard().click();
    await expect.element(page.getByText(/Previous Keychain permissions/)).toBeVisible();
    expect(restore).not.toHaveBeenCalled();
    expect(test.read).not.toHaveBeenCalled();
    await button("Continue").click();
    expect(restore).toHaveBeenCalledTimes(1);
    await expect.element(button("Continue")).toBeDisabled();
    await screen.rerender(fixture(legacy));
    await expect.element(page.getByText(encryptedStatus)).toBeVisible();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await advanced();
    await expect.element(standard()).toBeChecked();
    await expect.element(enhanced()).toBeVisible();
    expect(move).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
