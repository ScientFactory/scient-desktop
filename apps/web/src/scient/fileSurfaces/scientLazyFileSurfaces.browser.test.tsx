import { lazy, type ReactNode, useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { SurfaceErrorBoundary } from "~/scient/rightPanel/SurfaceErrorBoundary";

import { render } from "../../../test/render";
import { ScientSurfaceSuspense } from "./scientLazyFileSurfaces";

const surface = vi.hoisted(() => ({ fails: true, mounts: 0 }));

function Document(props: { readonly name: string }) {
  useEffect(() => {
    surface.mounts += 1;
  }, []);
  if (surface.fails) throw new Error("editor failed");
  return <p>{props.name}</p>;
}

const workspace = (name: string) => (
  <div>
    <nav>Files</nav>
    <ScientSurfaceSuspense>
      <Document key={name} name={name} />
    </ScientSurfaceSuspense>
  </div>
);

// regression: a render error in one open document took down the whole window.
describe("ScientSurfaceSuspense", () => {
  it("fails one document alone, reports it, and mounts it again on Try again", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await using screen = await render(workspace("paper.tex"));

    await expect
      .element(screen.getByRole("alert").getByText("Something went wrong."))
      .toBeVisible();
    await expect.element(screen.getByText("Files")).toBeVisible();
    expect(logged.mock.calls.flat()).toContainEqual(
      expect.objectContaining({ message: "editor failed" }),
    );

    surface.fails = false;
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect.element(screen.getByText("paper.tex")).toBeVisible();
    expect(surface.mounts).toBe(1);

    // Another file opening in the same place starts without the last one's failure.
    surface.fails = true;
    await screen.rerender(workspace("notes.md"));
    await expect.element(screen.getByRole("alert")).toBeVisible();
    surface.fails = false;
    await screen.rerender(workspace("draft.md"));
    await expect.element(screen.getByText("draft.md")).toBeVisible();
    logged.mockRestore();
  });

  // regression: Try again kept a failed module download, which only a page reload retries.
  it("leaves a module that failed to download to the route, through both boundaries", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Missing = lazy(() =>
      Promise.reject(new TypeError("Failed to fetch dynamically imported module: /notebook.js")),
    );
    // The route's boundary, around the panel's and the surface's, as in the files panel.
    const panel = (view: ReactNode) => (
      <RenderErrorBoundary fallback={<p>Route recovery</p>}>
        <SurfaceErrorBoundary resetKeys={[]}>
          <ScientSurfaceSuspense>{view}</ScientSurfaceSuspense>
        </SurfaceErrorBoundary>
      </RenderErrorBoundary>
    );
    await using screen = await render(panel(<Missing key="study.ipynb" />));
    await expect.element(screen.getByText("Route recovery")).toBeVisible();
    expect(screen.container.querySelector("[role=alert]")).toBeNull();

    // An ordinary render failure still stays with the surface, and Try again recovers it.
    surface.fails = true;
    await using local = await render(panel(<Document key="paper.tex" name="paper.tex" />));
    await expect.element(local.getByRole("alert")).toBeVisible();
    expect(local.container.textContent).not.toContain("Route recovery");
    surface.fails = false;
    await local.getByRole("button", { name: "Try again" }).click();
    await expect.element(local.getByText("paper.tex")).toBeVisible();
    logged.mockRestore();
  });
});
