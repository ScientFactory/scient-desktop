import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScientLinkPreview } from "@t3tools/contracts/scientSources";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { fakeTimers, render } from "../../../test/render";
import { advanceTestClock } from "../../../test/testClock";
import "../../index.css";
import { applyPreviewServerSnapshot, clearThreadPreviewState } from "~/previewStateStore";
import { WebLinkPreview } from "./WebLinkPreview";

import { getLink, cachedLink, readLink } from "./linkData";
const env = EnvironmentId.make("link-test");
const href = "https://doi.org/10.1136/bmj.n71";
it("shares concurrent reads and reuses the hovered card on keyboard focus", async () => {
  const read = vi.fn(async () => ({
    title: "The PRISMA statement",
    description: "",
    kind: "Article",
    details: ["Page et al.", "BMJ", "2021"],
    doi: "10.1136/bmj.n71",
    image: false,
    thumbnail: "",
    cacheMs: 60000,
  }));
  await Promise.all([getLink(env, href, false, read), getLink(env, href, false, read)]);
  await using screen = await render(
    <div>
      <WebLinkPreview environmentId={env} link={<a href={href}>Statement</a>} href={href} />
      <button type="button">Next</button>
    </div>,
  );
  const link = screen.container.querySelector("a")!;
  expect(document.querySelector("[data-scient-link-preview]")).toBeNull();
  await userEvent.hover(link);
  const preview = () => document.querySelector("[data-scient-link-preview]");
  await vi.waitFor(() => expect(preview()?.textContent).toContain("The PRISMA statement"), {
    timeout: 2500,
  });
  expect(preview()?.textContent).toContain("Page et al. · BMJ · 2021");
  expect(link.getAttribute("href")).toBe(href);
  await userEvent.hover(screen.container.querySelector("button")!);
  await vi.waitFor(() => expect(preview()).toBeNull());
  link.focus();
  await vi.waitFor(() => expect(preview()?.textContent).toContain("The PRISMA statement"));
  expect(read).toHaveBeenCalledTimes(1);
});
it("says where a private link goes without calling a metadata provider", async () => {
  const url = "https://school.edu/login?token=private";
  await using screen = await render(
    <WebLinkPreview environmentId={env} link={<a href={url}>School</a>} href={url} />,
  );
  await userEvent.hover(screen.container.querySelector("a")!);
  await vi.waitFor(() =>
    expect(document.querySelector("[data-scient-link-preview]")?.textContent).toBe(
      "school.edu/login?token=private",
    ),
  );
  expect(cachedLink(env, url)).toBeUndefined();
});
it("shows the destination for a slow page, keeps it for that hover, and has the details for the next", async () => {
  const url = "https://example.org/slow";
  const work = Promise.withResolvers<ScientLinkPreview>();
  const pending = getLink(env, url, false, () => work.promise);
  await using screen = await render(
    <div>
      <WebLinkPreview environmentId={env} link={<a href={url}>Slow</a>} href={url} />
      <button type="button">Away</button>
    </div>,
  );
  const link = screen.container.querySelector("a")!;
  const card = () => document.querySelector("[data-scient-link-preview]");
  await userEvent.hover(link);
  await vi.waitFor(() => expect(card()?.textContent).toBe("example.org/slow"), { timeout: 2500 });
  work.resolve({
    title: "A slow page",
    kind: "",
    description: "",
    details: [],
    doi: "",
    image: false,
    thumbnail: "",
    cacheMs: 60000,
  });
  await pending;
  expect(cachedLink(env, url)?.title).toBe("A slow page");
  expect(card()?.textContent).toBe("example.org/slow");
  await userEvent.hover(screen.container.querySelector("button")!);
  await vi.waitFor(() => expect(card()).toBeNull());
  await userEvent.hover(link);
  await vi.waitFor(() => expect(card()?.textContent).toContain("A slow page"));
});
it("opens YouTube in preview only on an explicit play click", async () => {
  const url = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
  const onWatch = vi.fn();
  await getLink(env, url, false, async () => ({
    title: "A film",
    kind: "Video",
    description: "",
    details: ["Creator"],
    image: false,
    thumbnail: "",
    cacheMs: 60000,
    doi: "",
  }));
  await using screen = await render(
    <WebLinkPreview
      environmentId={env}
      href={url}
      link={<a href={url}>A film</a>}
      onWatch={onWatch}
    />,
  );
  await userEvent.hover(screen.container.querySelector("a")!);
  const play = () => document.querySelector<HTMLButtonElement>('[aria-label="Watch in Scient"]');
  await vi.waitFor(() => expect(play()).not.toBeNull());
  expect(onWatch).not.toHaveBeenCalled();
  await userEvent.click(play()!);
  expect(onWatch).toHaveBeenCalledOnce();
});

const point = (link: Element, type: string) =>
  link.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));

async function hoverPendingLink(link: Element, signal: AbortSignal) {
  // Stop after the hover delay, before the one-second fallback clears aria-busy.
  point(link, "pointerover");
  point(link, "pointermove");
  await advanceTestClock(signal, 300);
  await vi.waitFor(() => expect(link.getAttribute("aria-busy")).toBe("true"));
}

it("reveals a complete paper once and switches cleanly to a blog", async ({ signal }) => {
  const threadRef = { environmentId: env, threadId: ThreadId.make("test-thread") };
  const urls = ["https://arxiv.org/pdf/1706.03762", "https://example.org/blog"];
  // The paper's address is open in a tab that has moved on to something else.
  applyPreviewServerSnapshot(threadRef, {
    threadId: threadRef.threadId,
    tabId: "tab-paper",
    navStatus: { _tag: "Success", url: urls[0]!, title: "Another title" },
    canGoBack: false,
    canGoForward: false,
    updatedAt: "2026-12-26T00:00:00.000Z",
  });
  using _tabs = { [Symbol.dispose]: () => clearThreadPreviewState(threadRef) };
  const work = Promise.withResolvers<ScientLinkPreview>();
  const pending = getLink(env, urls[0]!, false, () => work.promise);
  const result = {
    title: "An unusually long title ".repeat(12),
    kind: "Article",
    description: "Long abstract ".repeat(50),
    details: ["Author et al.", "Scientific Reports", "2023"],
    doi: "10.1038/test",
    image: false,
    thumbnail: "",
    cacheMs: 60000,
  };
  await getLink(env, urls[1]!, false, async () => ({
    ...result,
    title: "Ordinary article",
    doi: "",
    details: [],
  }));
  await using screen = await render(
    <div>
      {urls.map((url, i) => (
        <WebLinkPreview
          key={url}
          threadRef={threadRef}
          href={url}
          link={<a href={url}>Link {i}</a>}
        />
      ))}
    </div>,
  );
  const [paper, blog] = screen.container.querySelectorAll("a");
  const card = () => document.querySelector<HTMLElement>("[data-scient-link-preview]")!;
  expect(card()).toBeNull();
  await import("./LinkPopup");
  {
    using _timers = fakeTimers();
    await hoverPendingLink(paper!, signal);
    expect(card()).toBeNull();
    work.resolve({ ...result, kind: "Preprint", publication: { venue: "Scientific Reports" } });
    await pending;
    await vi.waitFor(() => expect(card().textContent).toContain("Scientific Reports"));
  }
  const height = card().offsetHeight;
  expect(card().textContent).toContain("Author et al.");
  expect(card().textContent).toContain("2023");
  // Saving sends the paper's title, so that is the one to show.
  expect(card().textContent).toContain("An unusually long title");
  expect(card().textContent).not.toContain("Another title");
  expect(card().querySelector("img")?.alt).toBe("arXiv");
  await vi.waitFor(() => expect(paper!.hasAttribute("aria-busy")).toBe(false));
  expect(card().offsetHeight).toBe(height);
  expect(card().scrollHeight).toBeLessThanOrEqual(height + 1);
  expect(height).toBeLessThan(155);
  expect(card().textContent).not.toContain("https://");
  expect(card().textContent).not.toContain("10.1038/test");
  expect(card().textContent).not.toContain("Long abstract");
  // The real pointer never entered the paper, so it cannot send the matching leave.
  point(paper!, "pointerout");
  await userEvent.hover(blog!);
  await vi.waitFor(() => expect(card()?.textContent).toContain("Ordinary article"), {
    timeout: 2500,
  });
  expect(card().querySelector('[aria-label="Save to Library"]')).toBeNull();
  expect(card().textContent).not.toContain("Scientific Reports");
  expect(document.querySelectorAll("[data-scient-link-preview]")).toHaveLength(1);
});

it("fits a single line to its contents, leaves the title in place and dismisses on Escape", async () => {
  const url = "https://web.archive.org/";
  await getLink(env, url, false, async () => ({
    title: "Wayback Machine",
    kind: "",
    description: "",
    details: [],
    image: false,
    thumbnail: "",
    cacheMs: 60000,
    doi: "",
  }));
  await using screen = await render(
    <WebLinkPreview environmentId={env} href={url} link={<a href={url}>Archive</a>} />,
  );
  const anchor = screen.container.querySelector("a")!;
  await userEvent.hover(anchor);
  const preview = () => document.querySelector<HTMLElement>("[data-scient-link-preview]");
  await vi.waitFor(() => expect(preview()?.textContent).toContain("Wayback Machine"), {
    timeout: 3000,
  });
  const card = preview()!;
  expect(card.offsetHeight).toBeLessThan(85);
  // A Library answer changes the card's words after it opened, but not its width.
  const title = card.querySelector("a")!.firstElementChild!;
  const opened = card.offsetWidth;
  title.textContent = "Way";
  expect(card.offsetWidth).toBe(opened);
  title.textContent = "Wayback Machine";
  const link = card.querySelector("a")!;
  expect(parseInt(getComputedStyle(link).fontWeight)).toBeLessThan(600);
  expect(
    link.getBoundingClientRect().top - card.querySelector("bdi")!.getBoundingClientRect().bottom,
  ).toBeLessThan(10);
  await userEvent.hover(link);
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(preview()).toBeNull());
});

it("discards a late lookup when a thread switch unmounts its anchor", async ({ signal }) => {
  // Keep a cold import out of the interval between opening the popup and its fallback.
  await import("./LinkPopup");
  using _timers = fakeTimers();
  const url = "https://example.org/previous-thread";
  const work = Promise.withResolvers<ScientLinkPreview>();
  const pending = getLink(env, url, false, () => work.promise);
  await using screen = await render(
    <WebLinkPreview environmentId={env} href={url} link={<a href={url}>Previous</a>} />,
  );
  const link = screen.container.querySelector("a")!;
  await hoverPendingLink(link, signal);
  await screen.rerender(<div>New thread</div>);
  work.resolve({
    title: "Old title",
    kind: "",
    details: [],
    doi: "",
    thumbnail: "",
    image: false,
    cacheMs: 5000,
    description: "",
  });
  await pending;
  expect(link.hasAttribute("aria-busy")).toBe(false);
  expect(document.querySelector("[data-scient-link-preview]")).toBeNull();
});

it("asks for a picture only while someone is still on the link", async () => {
  const text = {
    title: "A page",
    kind: "",
    description: "",
    details: [],
    doi: "",
    image: true,
    thumbnail: "",
    cacheMs: 60000,
  };
  const read = vi.fn(async (_env: EnvironmentId, _url: string, thumbnail: boolean) =>
    thumbnail ? { ...text, image: false, thumbnail: "data:image/png;base64,AA" } : text,
  );
  const url = "https://example.org/pictured";
  expect((await readLink(env, url, () => false, undefined, read))?.title).toBe("A page");
  expect(read.mock.calls.map((call) => call[2])).toEqual([false]);
  expect((await readLink(env, url, () => true, undefined, read))?.thumbnail).not.toBe("");
  expect(read.mock.calls.map((call) => call[2])).toEqual([false, true]);
});

it("ignores a link that arrives under a resting pointer until the pointer moves", async () => {
  const urls = ["https://school.edu/login?resting", "https://school.edu/login?moved"];
  await using screen = await render(
    <div>
      {urls.map((url) => (
        <WebLinkPreview key={url} environmentId={env} href={url} link={<a href={url}>School</a>} />
      ))}
    </div>,
  );
  const [resting, moved] = screen.container.querySelectorAll("a");
  const cards = () =>
    [...document.querySelectorAll("[data-scient-link-preview]")].map((card) => card.textContent);
  point(resting!, "pointerover");
  point(moved!, "pointerover");
  point(moved!, "pointermove");
  // The first link had the pointer for longer, so its card would be here by now.
  await vi.waitFor(() => expect(cards()).toEqual(["school.edu/login?moved"]));
  point(resting!, "pointermove");
  await vi.waitFor(() => expect(cards()).toContain("school.edu/login?resting"));
});
