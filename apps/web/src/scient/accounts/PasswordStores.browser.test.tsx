import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId, type AccountsSnapshot } from "@t3tools/contracts";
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
  sameHostEnvironmentIdsAtom: (await import("effect/reactivity")).Atom.make(new Set(["synthetic"])),
}));
vi.mock("~/localApi", () => ({ readLocalApi: () => ({ shell: { openExternal: test.external } }) }));
function fixture(scient: AccountsSnapshot["stores"]["scient"], environment = "synthetic") {
  return (
    <main className="mx-auto max-w-3xl p-5">
      <PasswordStores
        environmentId={EnvironmentId.make(environment)}
        canWrite
        onConnect={() => {}}
        snapshot={
          {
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
const native = { protection: "keychain", credentialsHelper: true } as const;
it("checks the selected vault only on request, never treats a stale response as success", async () => {
  vi.stubGlobal("desktopBridge", { openExternal: test.external });
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  try {
    await using screen = await render(fixture(native));
    await button("Manage").click();
    expect(test.read).not.toHaveBeenCalled();
    await button("Open Keychain Access").click();
    expect(test.external).toHaveBeenCalledWith("scient-accounts://keychain");
    test.read.mockResolvedValueOnce({
      ok: true,
      value: { stores: { scient: { ...native, verified: true } } },
    });
    await button("Test access").click();
    expect(test.read).toHaveBeenCalledWith({ verifyVault: true, omitExternalIdentities: true });
    await expect.element(page.getByText("Verified access to the open vault.")).toBeVisible();
    test.read.mockResolvedValueOnce({ ok: true, value: { stores: { scient: native } } });
    await button("Test access").click();
    await expect.element(page.getByText(/Couldn’t verify/)).toBeVisible();
    await screen.rerender(fixture({ protection: "file", credentialsHelper: true }, "remote"));
    await button("Manage").click();
    await expect.element(page.getByText(/This vault uses a private file/)).toBeVisible();
    await expect.element(button("Open Keychain Access")).not.toBeInTheDocument();
    await expect.element(page.getByText(/Couldn’t verify/)).not.toBeInTheDocument();
    await screen.rerender(fixture({ protection: "keychain" }, "remote"));
    await button("Manage").click();
    await expect.element(button("Test access")).not.toBeInTheDocument();
  } finally {
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});
