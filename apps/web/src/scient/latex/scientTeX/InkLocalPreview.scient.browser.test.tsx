import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../../test/render";
import { InkLocalPreview } from "./InkLocalPreview";

const setup = "\\documentclass{article}\n\\begin{document}\n\\end{document}";

it("keeps a complete formula during a partial edit, then replaces it without showing raw source", async () => {
  const available = vi.fn();
  const preview = (draft: string) => (
    <InkLocalPreview draft={draft} wrap="inline" setup={setup} onAvailable={available} />
  );
  await using screen = await render(preview("\\frac{x}{2}"), { router: false });
  const panel = screen.container.querySelector<HTMLElement>(".scient-ink-local-preview")!;
  await expect.poll(() => panel.querySelector("mfrac")).toBeTruthy();
  expect(available).toHaveBeenLastCalledWith(true);
  expect(panel.hidden).toBe(false);
  await screen.rerender(preview("\\frac{y}{"));
  await expect.poll(() => panel.style.opacity).toBe("0.45");
  expect(panel.getAttribute("aria-busy")).toBe("true");
  expect(panel.querySelector("mfrac")).toBeTruthy();
  await screen.rerender(preview("z^2"));
  await expect.poll(() => panel.textContent).toContain("z");
  expect(panel.querySelector("mfrac")).toBeNull();
  expect(panel.hasAttribute("aria-busy")).toBe(false);
});

it("suppresses missing images, empty drafts and over-limit previews without a partial page", async () => {
  const available = vi.fn();
  const preview = (draft: string) => (
    <InkLocalPreview draft={draft} setup={setup} onAvailable={available} />
  );
  await using screen = await render(preview("\\[x^2\\]"), { router: false });
  const panel = screen.container.querySelector<HTMLElement>(".scient-ink-local-preview")!;
  await expect.poll(() => panel.querySelector("math")).toBeTruthy();
  for (const draft of [
    "\\includegraphics{private-image.png}",
    " ",
    "x".repeat(16385),
    Array.from({ length: 13 }, (_, index) => "Line " + index).join("\n\n"),
  ]) {
    available.mockClear();
    await screen.rerender(preview(draft));
    await expect.poll(() => available.mock.lastCall?.[0]).toBe(false);
    expect(panel.hidden).toBe(true);
    expect(panel.childElementCount).toBe(0);
    expect(panel.textContent).toBe("");
  }
});

it("paints an existing image without reading the path in the draft", async () => {
  const image = new Image();
  const artwork = document.createElement("span");
  image.src =
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="4"><rect width="6" height="4"/></svg>',
    );
  await image.decode();
  image.dataset.latexPreviewState = "ready";
  artwork.append(image);
  const available = vi.fn();
  await using screen = await render(
    <InkLocalPreview
      setup={setup}
      draft={"\\includegraphics{untouched.png}"}
      artwork={artwork}
      onAvailable={available}
    />,
    { router: false },
  );
  await expect.poll(() => screen.container.querySelector("canvas")?.width).toBe(6);
  expect(screen.container.textContent).not.toContain("untouched.png");
  expect(available).toHaveBeenLastCalledWith(true);
});
