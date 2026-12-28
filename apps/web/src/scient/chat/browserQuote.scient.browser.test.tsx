import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { BrowserQuoteSelection } from "@t3tools/contracts/ipc";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { useBrowserQuotes } from "./browserQuote";
import { SideChatCitationContext } from "./sideChatCitation";

type Receive = (id: string, selection: BrowserQuoteSelection, href: string, title: string) => void;
const bridge = vi.hoisted(() => ({
  subscribe: vi.fn<(listener: Receive) => () => void>(() => () => {}),
  configure: vi.fn(async () => {}),
  cite: vi.fn(() => true),
  warn: vi.fn(),
}));
vi.mock("~/components/preview/previewBridge", () => ({
  previewBridge: {
    onBrowserQuote: bridge.subscribe,
    setBrowserQuoteOptions: bridge.configure,
  },
}));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: bridge.warn } }));
vi.mock("~/composerHandleContext", () => ({
  useComposerHandleContext: () => ({ current: { citeText: bridge.cite } }),
}));

const ref = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("thread") };
const url = "https://example.com/page?query=private";
function Tab() {
  useBrowserQuotes(ref, "tab", "owner", url);
  return <div data-preview-tab="owner" />;
}

it("routes only the owning tab to the requested draft and warns on a stale address", async () => {
  const side = vi.fn();
  await using _screen = await render(
    <SideChatCitationContext value={side}>
      <Tab />
    </SideChatCitationContext>,
    { router: false },
  );
  const receive = bridge.subscribe.mock.calls.at(-1)![0];
  const selection = { x: 0.2, y: 0.3, bottom: 0.4, text: "A passage", side: false };
  receive("other", selection, url, url);
  expect(bridge.warn).not.toHaveBeenCalled();
  expect(bridge.cite).not.toHaveBeenCalled();
  receive("owner", selection, url + "#moved", url);
  expect(bridge.warn).toHaveBeenCalledOnce();
  expect(bridge.cite).not.toHaveBeenCalled();
  receive("owner", { ...selection, side: true }, url, url);
  expect(side).toHaveBeenCalledWith(
    expect.objectContaining({
      ...ref,
      source: "https://example.com/page",
      title: "",
      text: selection.text,
    }),
  );
  expect(bridge.cite).not.toHaveBeenCalled();
  receive("owner", selection, url, "Page");
  expect(bridge.cite).toHaveBeenCalledWith(
    expect.objectContaining({ ...ref, title: "Page", text: selection.text }),
    expect.objectContaining({ source: document.querySelector('[data-preview-tab="owner"]') }),
  );
  expect(side).toHaveBeenCalledOnce();
  bridge.cite.mockReturnValueOnce(false);
  receive("owner", selection, url, "Page");
  expect(bridge.warn).toHaveBeenCalledTimes(2);
});
