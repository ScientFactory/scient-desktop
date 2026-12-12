import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../test/render";
import { BackgroundBrowserHost, showPublisher } from "./BackgroundBrowser";

vi.mock("~/components/preview/usePreviewSession", () => ({ usePreviewSession: () => undefined }));
vi.mock("~/previewStateStore", () => ({
  useThreadPreviewState: () => ({
    listLoaded: true,
    serverEpoch: "one",
    desktopByTabId: { first: { hasWebContents: true } },
    sessions: {
      first: { navStatus: { url: "https://journal.test/article" } },
      second: { navStatus: { url: "https://other.test/article" } },
    },
  }),
}));
vi.mock("~/browser/previewRuntime", () => ({ useRendersServerTabNatively: () => false }));
vi.mock("~/browser/ServerBrowserSurface", () => ({ ServerBrowserSurface: () => null }));
vi.mock("~/browser/BrowserSurfaceSlot", () => ({
  BrowserSurfaceSlot: ({ tabId, visible }: { tabId: string; visible: boolean }) => (
    <div hidden={!visible} data-testid={tabId} className="size-full">
      Publisher verification
    </div>
  ),
}));

it("shows the original background tab without displacing an active check", async () => {
  const environmentId = EnvironmentId.make("synthetic");
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <div data-chat-composer-stack="true" style={{ position: "fixed", top: "65vh" }}>
        Composer
      </div>
      <BackgroundBrowserHost />
    </AppAtomRegistryProvider>,
  );
  showPublisher(environmentId, "first", "journal.test");
  showPublisher(environmentId, "second", "other.test", true);
  await expect.element(page.getByRole("dialog", { name: "journal.test" })).toBeVisible();
  await expect
    .element(page.getByTestId(JSON.stringify(["synthetic", "scient-paper-get", "one", "first"])))
    .toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
