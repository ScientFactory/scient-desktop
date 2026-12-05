import { act, render, stubGlobal } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts";
import { useEffect, type ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn<() => Promise<string | null>>() }));

vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => refresh,
}));
// The real source view highlights through a worker pool; the text it receives is what matters here.
// Never load the original: its highlighter graph can outlast waitFor on a cold CI browser.
vi.mock(import("./ReadOnlySourcePreview"), () => ({
  default: ({ text }: { text: string }) => <pre>{text}</pre>,
}));

import { AttachmentFilePreview } from "./AttachmentFilePreview";
import {
  ScientDocumentShelf,
  ShelfItem,
  useShelfPlace,
} from "~/scient/documentShelf/ScientDocumentShelf";

// SCIENT-FORK:START
describe("Scient attachment recovery assertions", () => {
  function setup() {
    const stack = new DisposableStack();
    stack.use(vi.spyOn(Date, "now").mockReturnValue(0));
    refresh
      .mockReset()
      .mockResolvedValueOnce("https://environment.test/original.html")
      .mockResolvedValue("https://environment.test/renewed.html");
    const fetchAttachment = vi.fn<typeof fetch>(async () => new Response("<p>Captured HTML</p>"));
    const originalFetch = globalThis.fetch.bind(globalThis);
    stack.use(
      stubGlobal("fetch", ((input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url.startsWith("https://environment.test/")) return fetchAttachment(input, init);
        return originalFetch(input, init);
      }) satisfies typeof fetch),
    );
    return Object.assign(stack.move(), { fetchAttachment });
  }
  const click = async (container: HTMLElement, label: string) => {
    const el = [...container.querySelectorAll("button")].find(
      (el) => el.ariaLabel === label || el.textContent?.trim() === label,
    );
    expect(el).toBeDefined();
    await act(() => el!.click());
  };
  const open = () =>
    render(
      <AttachmentFilePreview
        name="document.html"
        mimeType="text/html"
        sizeBytes={100}
        asset={{ environmentId: EnvironmentId.make("test-environment"), attachmentId: "html" }}
      />,
    );
  it("keeps a renewed URL for subsequent rendered and source views with the original remote fixture", async () => {
    using fixture = setup();
    await using screen = await open();
    const { container } = screen;
    vi.mocked(Date.now).mockReturnValue(61 * 60_000);
    await click(container, "Show HTML source");
    expect(fixture.fetchAttachment).toHaveBeenCalledExactlyOnceWith(
      "https://environment.test/renewed.html",
      expect.any(Object),
    );
    await click(container, "Show rendered page");
    expect(container.querySelector("iframe")?.getAttribute("src")).toBe(
      "https://environment.test/renewed.html",
    );
    await click(container, "Show HTML source");
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(fixture.fetchAttachment.mock.calls.map(([url]) => url)).toEqual([
      "https://environment.test/renewed.html",
      "https://environment.test/renewed.html",
    ]);
  });
  it("keeps plain copy visible and the unavailable reauthorization reason behind Details", async () => {
    using fixture = setup();
    await using screen = await open();
    const { container } = screen;
    vi.mocked(Date.now).mockReturnValue(61 * 60_000);
    refresh.mockResolvedValue(null);
    await click(container, "Show HTML source");
    expect(fixture.fetchAttachment).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Scient couldn't load this attachment.",
    );
    await click(container, "Details");
    await vi.waitFor(() =>
      expect(container.querySelector("pre")?.textContent).toBe(
        "Reconnect to the environment and try again.",
      ),
    );
    await click(container, "Show rendered page");
    await click(container, "Show HTML source");
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(fixture.fetchAttachment).not.toHaveBeenCalled();
  });
  it("shows plain media copy and remounts a local Blob preview on retry", async () => {
    const file = new Blob([new Uint8Array([0x89, 0x50])], { type: "image/png" });
    // A valid URL keeps browser decoding from racing the explicit error event.
    using _setup = setup();
    using _url = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      );
    await using screen = await render(
      <AttachmentFilePreview name="photo.png" mimeType="image/png" sizeBytes={2} file={file} />,
    );
    const { container } = screen;
    await vi.waitFor(() => expect(container.querySelector("img")).not.toBeNull());
    const first = container.querySelector("img")!;
    const src = first.getAttribute("src");
    expect(src).toEqual(expect.any(String));
    await act(() => first.dispatchEvent(new Event("error")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't display this image",
    );
    expect(
      [...container.querySelectorAll("button")].some((el) => el.textContent === "Details"),
    ).toBe(false);
    await click(container, "Try again");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await vi.waitFor(() => expect(container.querySelector("img")?.getAttribute("src")).toBe(src));
    expect(container.querySelector("img")).not.toBe(first);
  });
  it("omits the subheader when embedded in Scient's file panel", async () => {
    using _setup = setup();
    await using screen = await render(
      <AttachmentFilePreview
        name="document.html"
        mimeType="text/html"
        sizeBytes={100}
        embedded
        asset={{ environmentId: EnvironmentId.make("test-environment"), attachmentId: "html" }}
      />,
    );
    await vi.waitFor(() => expect(screen.container.querySelector("iframe")).not.toBeNull());
    expect(screen.container.querySelector("[data-surface-subheader]")).toBeNull();
  });
  it("puts its actions in the host's header, and takes them out while the shelf hides it", async () => {
    const slot = document.createElement("div");
    document.body.append(slot);
    using _slot = { [Symbol.dispose]: () => slot.remove() };
    function KeptReader() {
      const place = useShelfPlace();
      useEffect(() => place?.keep({ hide: () => true, show: () => undefined }), [place]);
      return null;
    }
    const file = new Blob(["Kept notes\n"], { type: "text/plain" });
    const preview = (
      <ShelfItem shelfKey="notes.txt">
        <KeptReader />
        <AttachmentFilePreview
          name="notes.txt"
          mimeType="text/plain"
          sizeBytes={file.size}
          file={file}
          actionsTarget={slot}
        />
      </ShelfItem>
    );
    const shelf = (child: ReactNode) => <ScientDocumentShelf>{child}</ScientDocumentShelf>;
    const slotActions = () =>
      [...slot.querySelectorAll("button")].map((button) => button.ariaLabel);
    await using screen = await render(shelf(preview));
    await vi.waitFor(() => expect(slotActions()).toContain("Copy contents"));
    expect(screen.container.querySelector("[data-surface-subheader]")).toBeNull();

    await screen.rerender(shelf(<p>Other file</p>));
    expect(screen.container.querySelector("pre")?.textContent).toBe("Kept notes\n");
    expect(slotActions()).toEqual([]);

    await screen.rerender(shelf(preview));
    await vi.waitFor(() => expect(slotActions()).toContain("Copy contents"));
  });
});
// SCIENT-FORK:END
