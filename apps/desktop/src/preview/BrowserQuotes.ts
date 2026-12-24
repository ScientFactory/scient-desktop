import type { IpcRenderer } from "electron";
import type { BrowserQuoteOptions, BrowserQuoteSelection } from "@t3tools/contracts/ipc";
import { QUOTE_CHANNEL, QUOTE_OPTIONS_CHANNEL } from "./GuestProtocol.ts";

// Only the action bar lives on the page. The editor and its draft stay in Scient.
export function installBrowserQuotes(input: {
  ipc: Pick<IpcRenderer, "on" | "send">;
  annotating: () => boolean;
  theme: (host: HTMLElement) => void;
}) {
  let options: BrowserQuoteOptions | undefined;
  let host: HTMLElement | undefined;
  let frame = 0;
  const dismiss = () => {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    host?.remove();
    host = undefined;
  };
  const show = () => {
    frame = 0;
    if (!options?.ask || input.annotating() || document.contentType === "application/pdf") return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
    const range = selection.getRangeAt(0);
    const editable = (node: Node) => {
      const el = node instanceof HTMLElement ? node : node.parentElement;
      return el?.isContentEditable || el?.closest('input,textarea,select,[role="textbox"]');
    };
    if (
      editable(range.startContainer) ||
      editable(range.endContainer) ||
      document.activeElement?.matches("input,textarea,select") ||
      document.designMode === "on"
    )
      return;
    const text = selection.toString();
    const tooLong = text.length > options.limit;
    if (!text.trim()) return;
    const rects = range.getClientRects();
    const rect =
      selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
        ? rects[0]
        : rects[rects.length - 1];
    if (!rect || rect.bottom < 0 || rect.top > innerHeight || !innerWidth || !innerHeight) return;
    const fraction = (n: number) => Math.min(1, Math.max(0, n));
    const x = fraction(rect.left / innerWidth);
    const y = fraction(rect.top / innerHeight);
    const bottom = fraction(rect.bottom / innerHeight);
    const menu = document.createElement("div");
    menu.popover = "manual";
    menu.dir = "ltr";
    menu.setAttribute("role", "group");
    menu.style.cssText =
      "position:fixed;inset:auto;margin:0;padding:0;border:none;background:transparent;overflow:visible;max-width:calc(100vw - 12px)";
    input.theme(menu);
    const root = menu.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      div { display:flex; flex-wrap:wrap; border-radius:8px; overflow:hidden; background:var(--t3-popover,white);
        border:1px solid var(--t3-border,#ddd); box-shadow:0 2px 8px #0002 }
      button { color:var(--t3-foreground,#222); background:transparent; font:500 12px var(--t3-font-sans,system-ui);
        min-height:28px; padding:0 10px; cursor:pointer; border:0 }
      button + button { border-inline-start:1px solid var(--t3-border,#ddd) }
      button:hover,button:focus-visible { background:var(--t3-accent,#eee); outline-offset:-2px }
      button:disabled { color:var(--t3-muted-foreground,#777); cursor:default }
    `);
    root.adoptedStyleSheets = [sheet];
    const row = document.createElement("div");
    row.dir = menu.dir;
    root.append(row);
    const add = (label: string, side: boolean) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.disabled = tooLong;
      button.addEventListener("pointerdown", (e) => e.preventDefault());
      button.addEventListener("click", (e) => {
        if (
          !e.isTrusted ||
          host !== menu ||
          input.annotating() ||
          window.getSelection()?.toString() !== text
        )
          return;
        dismiss();
        // The native view takes a snapshot under the comment card. Let Chromium
        // paint the selection without the action bar before opening that card.
        const href = location.href;
        frame = window.requestAnimationFrame(() => {
          frame = window.requestAnimationFrame(() => {
            frame = 0;
            if (location.href === href && !input.annotating()) {
              input.ipc.send(QUOTE_CHANNEL, {
                text,
                side,
                x,
                y,
                bottom,
              } satisfies BrowserQuoteSelection);
            }
          });
        });
      });
      row.append(button);
    };
    if (tooLong) add(options.tooLong, false);
    else {
      add(options.ask, false);
      if (options.side) add(options.side, true);
    }
    host = menu;
    document.documentElement.append(menu);
    menu.showPopover();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(rect.left, innerWidth - width - 6)) + "px";
    menu.style.top =
      Math.max(
        6,
        rect.bottom + height + 12 < innerHeight ? rect.bottom + 6 : rect.top - height - 6,
      ) + "px";
  };
  const schedule = () => {
    dismiss();
    if (options?.ask && !input.annotating()) frame = window.requestAnimationFrame(show);
  };
  input.ipc.on(QUOTE_OPTIONS_CHANNEL, (_event, next: BrowserQuoteOptions) => {
    dismiss();
    options = next;
  });
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (e.target !== host) dismiss();
    },
    true,
  );
  window.addEventListener(
    "pointerup",
    (e) => {
      if (
        e.isTrusted &&
        e.button === 0 &&
        e.target !== host &&
        e.target instanceof Element &&
        !e.target.closest("input,textarea,select")
      )
        schedule();
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.isTrusted && (e.shiftKey || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a")))
        schedule();
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") dismiss();
    },
    true,
  );
  document.addEventListener("selectionchange", () => {
    if (host && window.getSelection()?.isCollapsed) dismiss();
  });
  window.addEventListener("scroll", dismiss, true);
  window.addEventListener("resize", dismiss);
  window.addEventListener("blur", () => {
    if (host) dismiss();
  });
  window.addEventListener("pagehide", dismiss);
  return dismiss;
}
