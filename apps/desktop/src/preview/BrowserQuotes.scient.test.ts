import { expect, it, vi } from "vite-plus/test";
import { installBrowserQuotes } from "./BrowserQuotes.ts";
import { QUOTE_OPTIONS_CHANNEL, QUOTE_CHANNEL } from "./GuestProtocol.ts";

it("only an explicit choice sends a selection and annotation mode owns its gestures", () => {
  const send = vi.fn();
  const on = vi.fn();
  const page = document.createElement("p");
  page.textContent = "Read this passage";
  document.body.append(page);
  const range = document.createRange();
  range.selectNodeContents(page);
  range.getClientRects = () => [new DOMRect(16, 30, 100, 20)] as unknown as DOMRectList;
  window.getSelection()!.addRange(range);
  const frames: FrameRequestCallback[] = [];
  const flush = () => {
    while (frames.length) frames.shift()!(0);
  };
  using _frame = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((f) => frames.push(f));
  using _style = vi.spyOn(CSSStyleSheet.prototype, "replaceSync").mockImplementation(() => {});
  HTMLElement.prototype.showPopover ??= () => {};
  using shadow = vi.spyOn(Element.prototype, "attachShadow");
  using events = vi.spyOn(window, "addEventListener").mockImplementation(() => {});
  using actions = vi.spyOn(HTMLButtonElement.prototype, "addEventListener");
  let annotating = false;
  const dismiss = installBrowserQuotes({
    ipc: { send, on },
    annotating: () => annotating,
    theme: (host) => {
      host.dir = "rtl";
    },
  });
  const release = () => {
    const listener = events.mock.calls.find(([type]) => type === "pointerup")![1] as EventListener;
    listener({ button: 0, target: page, isTrusted: true } as unknown as PointerEvent);
    flush();
  };
  const configure = on.mock.calls.find(([type]) => type === QUOTE_OPTIONS_CHANNEL)![1];
  try {
    configure({}, { ask: "Ask", side: "Side", tooLong: "Too long", limit: 8000 });
    annotating = true;
    release();
    expect(shadow).not.toHaveBeenCalled();
    annotating = false;
    release();
    const menu: ShadowRoot = shadow.mock.results.at(-1)!.value;
    expect(menu.querySelector("div")?.dir).toBe("rtl");
    const buttons = menu.querySelectorAll("button");
    expect(Array.from(buttons, (b) => b.textContent)).toEqual(["Ask", "Side"]);
    buttons[1]!.click();
    expect(send).not.toHaveBeenCalled();
    const index = actions.mock.contexts.findIndex(
      (button, i) => button === buttons[1] && actions.mock.calls[i]![0] === "click",
    );
    const choose = actions.mock.calls[index]![1] as EventListener;
    choose({ isTrusted: true } as Event);
    flush();
    expect(send).toHaveBeenCalledExactlyOnceWith(
      QUOTE_CHANNEL,
      expect.objectContaining({ text: page.textContent, side: true }),
    );
    configure({}, { ask: "Ask", side: null, tooLong: "Too long", limit: 2 });
    release();
    const blocked: ShadowRoot = shadow.mock.results.at(-1)!.value;
    expect(blocked.querySelector("button")?.disabled).toBe(true);
    expect(blocked.textContent).toBe("Too long");
  } finally {
    dismiss();
    window.getSelection()?.removeAllRanges();
    page.remove();
  }
});
