import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ComputerControlPermissionNotice } from "./ComputerControlPermissions";

vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: () => "local" }));

it("keeps setup on the owning Mac and never equates opening a pane with a grant", async () => {
  const open = vi.fn(async () => true).mockRejectedValueOnce(new Error("Settings unavailable"));
  const grants = new Set<string>(["accessibility"]);
  const check = vi.fn(async (pane: string) => grants.has(pane));
  vi.stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    openSystemSettings: open,
    checkSystemPermission: check,
  });
  const notice = (id: string) => (
    <ComputerControlPermissionNotice
      environmentId={EnvironmentId.make(id)}
      permissions={["screen-recording"]}
    />
  );
  try {
    await using screen = await render(notice("remote"));
    await expect.element(screen.getByText(/on the Mac running this conversation/)).toBeVisible();
    expect(check).not.toHaveBeenCalled();
    await screen.rerender(notice("local"));
    const setup = screen.getByRole("button", { name: /Set up Screen/ });
    await expect.element(screen.getByText("One more permission to go")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    await setup.click();
    await expect.element(setup).toBeEnabled();
    await expect.element(screen.getByText(/Use the top list/)).not.toBeInTheDocument();
    await setup.click();
    await expect.element(screen.getByText(/Use the top list/)).toBeVisible();
    await expect.element(setup).toBeEnabled();
    await screen.getByRole("button", { name: "Not now" }).click();
    grants.add("screen-recording");
    await screen.getByRole("button", { name: "Resume setup" }).click();
    await expect.element(screen.getByText(/Ask the agent to try again/)).toBeVisible();
    expect(open.mock.calls).toEqual([["screen-recording"], ["screen-recording"]]);
  } finally {
    vi.unstubAllGlobals();
  }
});
