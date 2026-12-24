import { act, render, stubGlobal } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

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
});
// SCIENT-FORK:END
