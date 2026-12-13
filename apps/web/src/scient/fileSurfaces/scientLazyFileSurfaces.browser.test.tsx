import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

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
});
