import "~/index.css";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { StrictMode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import type { GuestView } from "./guestSignInSession";
import { FinishSignIn } from "./FinishSignIn";

const fixture = vi.hoisted(() => ({
  surface: vi.fn(),
  authenticated: vi.fn(),
  watch: vi.fn<(show: (view: GuestView) => void) => () => void>(() => () => {}),
}));

vi.mock("~/hostedPairing", () => ({ isHostedStaticApp: () => false }));
vi.mock("~/state/environments", () => ({ useEnvironments: fixture.authenticated }));
vi.mock("~/state/session", () => ({ useEnvironmentsWithScope: fixture.authenticated }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: fixture.authenticated }));
vi.mock("~/state/environmentAtomList", () => ({
  environmentAtomList: () => fixture.authenticated,
}));
vi.mock("~/hooks/useSettings", () => ({ useClientSettings: fixture.authenticated }));
vi.mock("./accountsState", () => ({ accountsState: { accessHandoff: {} } }));
vi.mock("~/browser/ServerBrowserSurface", () => ({
  ServerBrowserSurface: (props: unknown) => {
    fixture.surface(props);
    return <canvas />;
  },
}));

vi.mock("./guestSignInSession", () => ({ watchGuestSignIn: fixture.watch }));

const details = {
  state: "pending",
  site: "accounts.institution.long-host-name.example.org",
  computer: "Lab desktop",
  expiresAt: "2026-12-15T10:01:00.000Z",
} as const;

it.each(["existing", "whatsapp", "new"] as const)(
  "shows only the guest controls for %s on a narrow phone",
  async (kind) => {
    await page.viewport(320, 640);
    const container = document.createElement("div");
    container.className = "h-dvh";
    container.dir = "rtl";
    fixture.surface.mockClear();
    await using screen = await render(
      <StrictMode>
        <FinishSignIn />
      </StrictMode>,
      { container, router: false },
    );
    const show = fixture.watch.mock.calls.at(-1)![0];
    const review = {
      details: { ...details, kind },
      cancel: vi.fn(),
      connected: vi.fn(),
      open: vi.fn(),
    };
    await act(() => show({ kind: "review", ...review }));
    expect(fixture.authenticated).not.toHaveBeenCalled();
    await expect.element(screen.getByText(details.site)).toBeVisible();
    const fresh = kind === "new";
    expect(container.textContent?.includes("connected browser")).toBe(!fresh);
    if (fresh) {
      expect(container.textContent).toContain("separate browser profile");
      expect(container.textContent).toContain("for later use");
    }
    for (const element of container.querySelectorAll("section,dl,dd,button")) {
      expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
      expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(320);
    }
    await screen.getByRole("button", { name: /open sign-in page/i }).click();
    expect(review.open).toHaveBeenCalledOnce();
    if (!fresh) {
      await act(() => show({ kind: "approval", ...review, code: "01234567" }));
      expect(container.querySelector('[role="status"]')?.textContent).toBe(
        kind === "whatsapp" ? "/approve 01234567" : "01234567",
      );
      if (kind === "whatsapp") expect(container.textContent).toContain("reply directly");
    }
    expect(fixture.surface).not.toHaveBeenCalled();
    const claim = {
      state: "claimed",
      threadId: ThreadId.make("task"),
      tabId: PreviewTabId.make("tab"),
      viewerKey: "V".repeat(43),
    } as const;
    const finish = vi.fn();
    await act(() => show({ kind: "viewing", ...review, claim, finish }));
    expect(fixture.surface).toHaveBeenCalledWith(
      expect.objectContaining({
        guestSignIn: true,
        environmentId: "sign-in-guest",
        threadId: claim.threadId,
        tabId: claim.tabId,
        privateSignIn: claim.viewerKey,
      }),
    );
    expect(container.innerHTML).not.toContain(claim.viewerKey);
    expect(container.textContent).not.toContain("01234567");
    if (fresh) {
      await screen.getByRole("button", { name: "Finish" }).click();
      expect(finish).toHaveBeenCalledOnce();
    } else {
      await screen.getByRole("button", { name: "Stop viewing" }).click();
      expect(review.cancel).toHaveBeenCalledOnce();
    }
    await act(() => show({ kind: "ended" }));
    expect(container.querySelector("canvas")).toBeNull();
  },
);
