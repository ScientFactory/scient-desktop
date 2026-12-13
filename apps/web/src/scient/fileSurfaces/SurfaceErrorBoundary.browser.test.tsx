import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { SurfaceErrorBoundary } from "./SurfaceErrorBoundary";

const view = vi.hoisted(() => ({ fails: false }));

/** A view with a field; it fails in an effect once asked to, as a broken editor does. */
function Editor() {
  const [text, setText] = useState("");
  useEffect(() => {
    if (view.fails && text) throw new Error("editor failed");
  }, [text]);
  return (
    <textarea aria-label="Draft" value={text} onChange={(event) => setText(event.target.value)} />
  );
}

// regression: keyboard focus fell to the page on failure and again on Try again.
describe("SurfaceErrorBoundary", () => {
  it("moves focus the failed view held to Try again, and back once it recovers", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await using screen = await render(
      <SurfaceErrorBoundary resetKeys={[]}>
        <Editor />
      </SurfaceErrorBoundary>,
    );
    const draft = screen.getByRole("textbox", { name: "Draft" });
    await userEvent.click(draft);
    await expect.element(draft).toHaveFocus();

    view.fails = true;
    await userEvent.keyboard("x");
    await expect.element(screen.getByRole("button", { name: "Try again" })).toHaveFocus();

    view.fails = false;
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByRole("textbox", { name: "Draft" })).toHaveFocus();
    logged.mockRestore();
  });
});
