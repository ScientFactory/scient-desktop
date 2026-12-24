import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { browserSurfaceElementId, useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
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
const runtimeId = JSON.stringify(["synthetic", "scient-paper-get", "one", "first"]);

function PublisherPage() {
  const surface = useBrowserSurfaceStore((state) => state.byTabId[runtimeId]);
  const rect = surface?.rect;
  if (!surface?.visible || !rect) return null;
  return (
    <div
      id={browserSurfaceElementId(runtimeId)}
      className="pointer-events-auto fixed grid place-items-center bg-background"
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
        zIndex: surface.zIndex,
      }}
    >
      Publisher verification
    </div>
  );
}

it("shows the original background tab without displacing an active check", async () => {
  const environmentId = EnvironmentId.make("synthetic");
  await using _screen = await render(
    <AppAtomRegistryProvider>
      <div data-chat-composer-stack="true" style={{ position: "fixed", top: "65vh" }}>
        Composer
      </div>
      <PublisherPage />
      <BackgroundBrowserHost />
    </AppAtomRegistryProvider>,
  );
  showPublisher(environmentId, "first", "journal.test");
  showPublisher(environmentId, "second", "other.test", true);
  await expect.element(page.getByRole("dialog", { name: "journal.test" })).toBeVisible();
  const publisher = page.getByText("Publisher verification");
  await expect.element(publisher).toBeVisible();
  const element = publisher.element();
  await expect
    .poll(() => {
      const rect = element.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    })
    .toBe(element);
  expect(document.querySelector("[data-browser-surface-slot]")?.getAttribute("aria-owns")).toBe(
    element.id,
  );
  await page.getByRole("button", { name: "Close" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});
