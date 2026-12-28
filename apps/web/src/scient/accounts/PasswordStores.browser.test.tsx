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
  sameHostEnvironmentIdsAtom: (await import("effect/reactivity")).Atom.make(
    new Set(["synthetic", "second-local"]),
  ),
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
const offerKey = "scient.accounts.credentials-offer.v1:synthetic";

function mockMac() {
  test.read.mockReset();
  localStorage.removeItem(offerKey);
  localStorage.removeItem("scient.accounts.credentials-offer.v1:second-local");
  return vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
}
it("checks the selected vault only on request, never treats a stale response as success", async () => {
  vi.stubGlobal("desktopBridge", { openExternal: test.external });
  const platform = mockMac();
  try {
    await using screen = await render(fixture(native));
    await button("Manage").click();
    expect(test.read).not.toHaveBeenCalled();
    await expect.element(button("Use standard Keychain")).not.toBeInTheDocument();
    await button("Open Keychain Access").click();
    expect(test.external).toHaveBeenCalledWith("scient-accounts://keychain");
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...native, verified: true } } },
    });
    await button("Check Keychain").click();
    expect(test.read).toHaveBeenCalledWith({ verifyVault: true, omitExternalIdentities: true });
    await expect.element(page.getByText("Verified access to the open vault.")).toBeVisible();
    test.read.mockResolvedValueOnce({ ok: true, value: { stores: { scient: native } } });
    await button("Check Keychain").click();
    await expect.element(page.getByText(/Couldn’t verify/)).toBeVisible();
    await screen.rerender(fixture({ protection: "file", credentialsHelper: true }, "remote"));
    await button("Manage").click();
    await expect.element(page.getByText(/This vault uses a private file/)).toBeVisible();
    await expect.element(button("Open Keychain Access")).not.toBeInTheDocument();
    await expect.element(page.getByText(/Couldn’t verify/)).not.toBeInTheDocument();
    await screen.rerender(fixture({ protection: "keychain" }, "remote"));
    await button("Manage").click();
    await expect.element(button("Check Keychain")).not.toBeInTheDocument();
    await expect.element(button("Check open vault")).not.toBeInTheDocument();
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
    await expect.element(button("Move protection to keychain")).not.toBeInTheDocument();
    await screen.rerender(fixture(file));
    await expect.element(button("Review upgrade")).toBeVisible();
    // The standard move still uses the current server protocol, without restarting.
    test.read.mockClear().mockResolvedValueOnce({ ok: true });
    await button("Move protection to keychain").click();
    expect(test.read).toHaveBeenCalledWith({});
    await screen.rerender(fixture(copy));
    expect(move).not.toHaveBeenCalled();
    await expect.element(button("Review upgrade")).not.toBeInTheDocument();
    await button("Manage").click();
    await expect.element(button("Open Keychain Access")).not.toBeInTheDocument();
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...copy, verified: true } } },
    });
    await button("Check open vault").click();
    await expect.element(page.getByText("Verified access to the open vault.")).toBeVisible();
    expect(move).not.toHaveBeenCalled();
    await button("Use Scient Credentials").click();
    expect(move).toHaveBeenCalledTimes(1);
    await screen.rerender(fixture(native));
    await button("Manage").click();
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...native, verified: true, keychainCheck: "interaction" } } },
    });
    await button("Check Keychain").click();
    await expect.element(page.getByText(/needs approval for a new session/)).toBeVisible();
    await screen.rerender(fixture({ ...file, protection: "keychain" }));
    await expect.element(button("Move protection to keychain")).not.toBeInTheDocument();
    await button("Manage").click();
    await expect.element(button("Use Scient Credentials")).toBeVisible();
    await expect.element(page.getByText(/Older versions and the CLI/)).toBeVisible();
    await screen.rerender(fixture(file, "remote"));
    await expect.element(button("Move protection to keychain")).not.toBeInTheDocument();
    await button("Manage").click();
    await expect.element(button("Use Scient Credentials")).not.toBeInTheDocument();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("offers a review once per eligible local environment and keeps Manage after dismissal", async () => {
  const move = vi.fn().mockResolvedValue(false);
  const platform = mockMac();
  vi.stubGlobal("desktopBridge", { openExternal: test.external });
  try {
    const review = button("Review upgrade");
    await using screen = await render(fixture(legacy));
    await expect.element(review).not.toBeInTheDocument();
    vi.stubGlobal("desktopBridge", {
      openExternal: test.external,
      accounts: { moveVaultToKeychain: move },
    });
    for (const ineligible of [
      fixture(legacy, "remote"),
      fixture(legacy, "synthetic", false),
      fixture({ ...legacy, developmentIdentity: true }),
      fixture({ ...legacy, credentialsHelper: false }),
      fixture({ protection: "keychain", credentialsHelper: true }),
      fixture(native),
    ]) {
      await screen.rerender(ineligible);
      await expect.element(review).not.toBeInTheDocument();
    }
    await screen.rerender(fixture(legacy));
    await expect.element(review).toBeVisible();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    // Merely scrolling past the offer is not a decision.
    await screen.rerender(null);
    await screen.rerender(fixture(legacy));
    await expect.element(review).toBeVisible();
    await review.click();
    await expect.element(button("Use Scient Credentials")).toBeVisible();
    await screen.rerender(null);
    await screen.rerender(fixture(legacy));
    await expect.element(review).not.toBeInTheDocument();

    await screen.rerender(fixture(file, "second-local"));
    await expect.element(review).toBeVisible();
    await button("Dismiss").click();
    await expect.element(review).not.toBeInTheDocument();
    await screen.rerender(null);
    await screen.rerender(fixture(file, "second-local"));
    await expect.element(review).not.toBeInTheDocument();
    await button("Manage").click();
    await expect.element(button("Use Scient Credentials")).toBeVisible();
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
    await screen.getByRole("button", { name: "Review upgrade" }).click();
    await expect.element(page.getByText(/Older versions and the CLI/)).toBeVisible();
    await expect.element(button("Use standard Keychain")).not.toBeInTheDocument();
    expect(move).not.toHaveBeenCalled();
    expect(test.read).not.toHaveBeenCalled();
    await button("Use Scient Credentials").click();
    expect(move).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("restores compatibility only on request and does not offer an immediate upgrade back", async () => {
  const move = vi.fn();
  const restore = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopBridge", {
    openExternal: test.external,
    accounts: { moveVaultToKeychain: move, restoreVaultCompatibility: restore },
  });
  const platform = mockMac();
  try {
    const standard = button("Use standard Keychain");
    await using screen = await render(fixture(native, "remote"));
    await button("Manage").click();
    await expect.element(standard).not.toBeInTheDocument();
    await screen.rerender(fixture({ ...native, credentialsHelper: false }));
    await button("Manage").click();
    await expect.element(standard).not.toBeInTheDocument();
    await screen.rerender(fixture(native, "synthetic", false));
    await button("Manage").click();
    await expect.element(standard).not.toBeInTheDocument();
    await screen.rerender(fixture({ ...native, developmentIdentity: true }));
    await expect.element(standard).not.toBeInTheDocument();
    await screen.rerender(fixture({ ...native, moveFailed: true }));
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("The move did not finish. Your original vault is still in use.");
    await expect.element(page.getByText(/Previous access grants/)).toBeVisible();
    await expect.element(button("Use Scient Credentials")).not.toBeInTheDocument();
    expect(restore).not.toHaveBeenCalled();
    expect(test.read).not.toHaveBeenCalled();
    await standard.click();
    expect(restore).toHaveBeenCalledTimes(1);
    await expect.element(standard).toBeDisabled();
    await screen.rerender(fixture(legacy));
    await expect.element(button("Review upgrade")).not.toBeInTheDocument();
    await button("Manage").click();
    await expect.element(button("Use Scient Credentials")).toBeVisible();
    expect(move).not.toHaveBeenCalled();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
