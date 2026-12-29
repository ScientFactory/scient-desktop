import { useEffect, useState } from "react";
import { Tooltip, TooltipPopup } from "~/components/ui/tooltip";

// More and the Replace disclosure expand inline. Only popups take priority over the toolbar.
export function hasWordPopup(root: Element) {
  return Array.from(
    root.querySelectorAll('[aria-haspopup][aria-expanded="true"], [role="dialog"]'),
  ).some((el) => !el.closest("[inert]") && el.checkVisibility({ visibilityProperty: true }));
}

// The packaged editor owns these buttons, including the ones it moves as the
// pane resizes. Use their translated labels and shortcut hints for the toolbars and navigation pane.
export function WordTooltips({ root }: { root: Element }) {
  const [tip, setTip] = useState<{ anchor: HTMLElement; text: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bind hover and keyboard focus on the editor's native controls.
  useEffect(() => {
    let anchor: HTMLElement | null = null;
    let timer: number | undefined;
    let title = "";
    function dismiss() {
      if (!anchor) return;
      window.clearTimeout(timer);
      setTip(null);
    }
    function clear() {
      if (!anchor) return;
      dismiss();
      if (title && !anchor.title) anchor.title = title;
      anchor = null;
    }
    function enter(event: Event) {
      if (!(event.target instanceof Element)) return;
      const el = event.target.closest<HTMLElement>("button,input");
      if (
        !el ||
        el === anchor ||
        !el.closest(".scient-word-session, .docx-toolbar, .docx-nav__toggle, .docx-nav__close") ||
        el.closest('[role="menu"],[role="listbox"],[role="dialog"]') ||
        (event.type === "focusin" && !el.matches(":focus-visible")) ||
        (event instanceof PointerEvent && event.pointerType === "touch")
      )
        return;
      clear();
      const label = el.getAttribute("aria-label");
      const text =
        (el.matches(".docx-toolbar__font-family-trigger") && label) ||
        el.dataset.hint ||
        el.title ||
        label ||
        (el.matches(".docx-menubar__trigger") && el.textContent.trim());
      if (!text) return;
      anchor = el;
      title = el.title;
      if (title) el.removeAttribute("title");
      if (hasWordPopup(root)) return;
      timer = window.setTimeout(
        () => {
          if (el.isConnected && el.offsetWidth && !hasWordPopup(root)) setTip({ anchor: el, text });
        },
        event.type === "focusin" ? 0 : 450,
      );
    }
    function leave(event: Event) {
      if (
        event instanceof MouseEvent &&
        event.relatedTarget instanceof Node &&
        anchor?.contains(event.relatedTarget)
      )
        return;
      clear();
    }
    const events = new AbortController();
    const { signal } = events;
    // Navigation swaps its open and close buttons under a stationary pointer.
    // Wait for actual pointer movement before offering the new label.
    root.addEventListener("pointermove", enter, { signal });
    root.addEventListener("pointerout", leave, { signal });
    root.addEventListener("focusin", enter, { signal });
    // Keep the anchor (and its native title suppressed) until the pointer leaves.
    root.addEventListener("focusout", () => (anchor?.matches(":hover") ? dismiss() : clear()), {
      signal,
    });
    root.addEventListener("pointerdown", dismiss, { capture: true, signal });
    root.addEventListener("keydown", dismiss, { capture: true, signal });
    return () => {
      events.abort();
      clear();
    };
  }, [root]);
  return (
    tip && (
      <Tooltip
        open
        onOpenChange={(open) => {
          if (!open) setTip(null);
        }}
      >
        <TooltipPopup
          anchor={tip.anchor}
          side={tip.anchor.matches(".docx-nav__toggle") ? "inline-end" : "bottom"}
          size="compact"
          describesTrigger={false}
        >
          {tip.text}
        </TooltipPopup>
      </Tooltip>
    )
  );
}
