import "../../index.css";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ScientSurfaceLauncher } from "./SurfaceLauncher";

const photo =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
vi.mock("~/browser/browserDefaults", () => ({
  useBrowserDefaults: () => ({
    profileId: "default",
    profiles: [
      { id: "default", name: "Main" },
      { id: "private", kind: "incognito", name: "Incognito" },
      { id: "lab", name: "Lab" },
      { id: "other", name: "Personal" },
    ],
  }),
}));
vi.mock("../accounts/useAccounts", () => ({
  useAccounts: () => ({ data: { profiles: [{ profileId: "lab", picture: photo }] } }),
}));
it("opens the launcher's menus at their controls and keeps each choice actionable", async () => {
  await page.viewport(520, 760);
  const onAddBrowserInProfile = vi.fn(),
    onAddDocuments = vi.fn(),
    onAddSources = vi.fn(),
    noop = vi.fn();
  await using screen = await render(
    <div style={{ height: 760, display: "flex" }}>
      <ScientSurfaceLauncher
        environmentId={null}
        onAddBrowserInProfile={onAddBrowserInProfile}
        onAddDocuments={onAddDocuments}
        onAddSources={onAddSources}
        onAddPodcast={noop}
        onAddRecordings={noop}
        onAddBrowser={noop}
        onAddFiles={noop}
        onAddCompute={noop}
        onAddDiff={noop}
        onAddTerminal={noop}
        onAddDevice={noop}
        onAddPullRequest={noop}
        onAddPullRequests={noop}
        filesAvailable
        browserAvailable
        sourcesAvailable
        documentsAvailable
        computeAvailable
        terminalAvailable
        diffAvailable={false}
        pullRequestAvailable={false}
        pullRequestsAvailable={false}
        deviceAvailable={false}
      />
    </div>,
    { router: false },
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  const item = (name: string | RegExp) => page.getByRole("menuitem", { name });
  const capture = async (name: string) => {
    const dir = import.meta.env.VITE_LAUNCHER_SHOTS;
    if (!dir) return;
    const root = document.documentElement;
    const prior = root.classList.contains("dark");
    try {
      for (const dark of [false, true]) {
        root.classList.toggle("dark", dark);
        await expect.element(page.getByRole("menu")).toBeVisible();
        await Promise.allSettled(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished),
        );
        await page.screenshot({ path: dir + "/" + name + (dark ? "-dark" : "") + ".png" });
      }
    } finally {
      root.classList.toggle("dark", prior);
    }
  };
  await userEvent.keyboard("s");
  await expect.element(item("Library")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(item("Library")).not.toBeInTheDocument();
  await userEvent.hover(button("Collections"));
  await expect.element(item("Library")).toBeVisible();
  await capture("collections");
  const chevron = button("Collections")
    .element()
    .parentElement!.querySelector("span svg.lucide-chevron-down")!;
  await vi.waitFor(() =>
    expect(
      Math.abs(
        page.getByRole("menu").element().getBoundingClientRect().right -
          chevron.getBoundingClientRect().right,
      ),
    ).toBeLessThan(3),
  );
  await userEvent.click(item("Library"));
  expect(onAddSources).toHaveBeenCalledOnce();
  await userEvent.hover(button("Choose the document format"));
  await expect.element(item(/LaTeX/)).toBeVisible();
  await capture("document");
  for (const name of [/Markdown/, /LaTeX/, /Notebook/])
    expect(item(name).element().querySelector("svg")).toBeTruthy();
  await userEvent.click(item(/Notebook/));
  expect(onAddDocuments).toHaveBeenCalledWith("notebook");
  await userEvent.hover(button("Open browser in a profile"));
  await expect.element(item("Lab")).toBeVisible();
  await capture("browser");
  expect(item("Lab").element().querySelector("img")?.getAttribute("src")).toBe(photo);
  await expect.element(item("Incognito")).toBeVisible();
  await userEvent.click(item("Lab"));
  expect(onAddBrowserInProfile).toHaveBeenCalledWith("lab");
});
