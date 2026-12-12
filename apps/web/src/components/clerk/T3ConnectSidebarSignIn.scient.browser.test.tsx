import type { ScientConnectHostStatus } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";

const testState = vi.hoisted(() => ({
  signedIn: false,
  clerkStatus: "ready" as "ready" | "error",
  host: null as ScientConnectHostStatus | null,
}));

vi.mock(import("@clerk/react"), async (original) => ({
  ...(await original()),
  useAuth: (() => ({ isLoaded: true, isSignedIn: testState.signedIn })) as never,
  useClerk: (() => ({ status: testState.clerkStatus })) as never,
}));
vi.mock(import("../../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock(import("../../cloud/publicConfig"), async (original) => ({
  ...(await original()),
  hasCloudPublicConfig: () => true,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: (() => "primary") as never,
}));
vi.mock(import("../../scient/connect/connectHost"), async (original) => ({
  ...(await original()),
  useScientConnectHost: () => testState.host,
}));
vi.mock(import("./useT3ConnectAuthPrompt"), () => ({
  useT3ConnectAuthPrompt: () => ({ authPrompt: null, openAuthPrompt: () => undefined }),
}));

import { T3ConnectRailAccount } from "./T3ConnectSidebarSignIn";

const connected: ScientConnectHostStatus = {
  managed: true,
  off: false,
  phase: "connected",
  linkedAccountId: "account-1",
  authorizationRequest: 0,
};

async function renderRail() {
  return render(
    <SidebarProvider defaultOpen>
      <SidebarMenu>
        <T3ConnectRailAccount />
      </SidebarMenu>
    </SidebarProvider>,
  );
}

describe("T3ConnectRailAccount", () => {
  it("asks to sign in to the account, not to Scient Connect, while this computer stays on it", async () => {
    Object.assign(testState, { signedIn: false, clerkStatus: "ready", host: connected });
    await using screen = await renderRail();

    const button = screen.getByRole("button", { name: "Sign in to your Scient account" });
    await expect.element(button).toBeVisible();
    await button.hover();
    await expect.element(page.getByText("Sign in to your Scient account")).toBeVisible();
    await expect.element(page.getByText("This computer is still on Scient Connect.")).toBeVisible();
    await expect
      .element(button)
      .toHaveAttribute("aria-description", "This computer is still on Scient Connect.");
  });

  it("says Scient Connect is off instead of implying the computer is on it", async () => {
    Object.assign(testState, {
      signedIn: false,
      clerkStatus: "ready",
      host: { ...connected, off: true },
    });
    await using screen = await renderRail();

    await expect
      .element(screen.getByRole("button", { name: "Sign in to your Scient account" }))
      .toHaveAttribute("aria-description", "Scient Connect is off on this computer.");
  });

  it("keeps the computer's state when the account fails to load", async () => {
    Object.assign(testState, { signedIn: false, clerkStatus: "error", host: connected });
    await using screen = await renderRail();

    await expect
      .element(screen.getByRole("button", { name: "Couldn't load your Scient account. Retry" }))
      .toHaveAttribute("aria-description", "This computer is still on Scient Connect.");
  });

  it("adds no Scient Connect note where this server does not manage it", async () => {
    Object.assign(testState, { signedIn: false, clerkStatus: "ready", host: null });
    await using screen = await renderRail();

    await expect
      .element(screen.getByRole("button", { name: "Sign in to your Scient account" }))
      .not.toHaveAttribute("aria-description");
  });
});
