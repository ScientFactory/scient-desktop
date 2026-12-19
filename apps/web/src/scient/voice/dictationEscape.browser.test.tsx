import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { describe, expect, it, vi } from "vite-plus/test";

import { dismissDictationErrorOnEscape } from "./dictationEscape";

/** A window with a composer whose dictation failed, plus whatever `build` adds around it. */
function windowWith(build: (composer: HTMLFormElement, root: HTMLElement) => void) {
  const root = document.createElement("div");
  const composer = document.createElement("form");
  const field = document.createElement("textarea");
  composer.append(field);
  root.append(composer);
  build(composer, root);
  document.body.append(root);
  const failed = {
    state: { phase: "error", error: "failed", errorAction: null } satisfies VoiceInputState,
    cancel: vi.fn(),
  };
  return {
    composer,
    field,
    failed,
    /** Esc pressed on `target`, as the composer's key handler hears it. */
    escape: (target: Element = field) =>
      dismissDictationErrorOnEscape(
        {
          key: "Escape",
          defaultPrevented: false,
          nativeEvent: { isComposing: false },
          currentTarget: composer,
          target,
          preventDefault: () => {},
        },
        failed,
        "environment:thread",
      ),
    [Symbol.dispose]: () => root.remove(),
  };
}

function stashDrawer(): HTMLElement {
  const drawer = document.createElement("div");
  drawer.dataset.composerStashDrawer = "true";
  drawer.append(document.createElement("button"));
  return drawer;
}

function openMenu(): HTMLElement {
  const menu = document.createElement("div");
  menu.dataset.slot = "menu-popup";
  menu.dataset.open = "";
  return menu;
}

describe("Esc on a failed dictation, with layers open", () => {
  it("dismisses it while another pane's stash drawer is open, which ignores this composer", () => {
    using window = windowWith((_, root) => {
      const otherPane = document.createElement("section");
      otherPane.append(document.createElement("form"), stashDrawer());
      root.prepend(otherPane);
    });
    expect(window.escape()).toBe(true);
    expect(window.failed.cancel).toHaveBeenCalledOnce();
  });

  it("leaves Esc to a stash drawer when the key comes from inside it", () => {
    using window = windowWith((composer) => composer.append(stashDrawer()));
    const inDrawer = window.composer.querySelector("[data-composer-stash-drawer] button")!;
    expect(window.escape(inDrawer)).toBe(false);
    expect(window.failed.cancel).not.toHaveBeenCalled();
  });

  it("leaves Esc to an open menu elsewhere", () => {
    using window = windowWith((_, root) => root.append(openMenu()));
    expect(window.escape()).toBe(false);
    expect(window.failed.cancel).not.toHaveBeenCalled();
  });

  it("dismisses it while the only open menu sits in an inert part of the window", () => {
    using window = windowWith((_, root) => {
      const behindDialog = document.createElement("div");
      behindDialog.inert = true;
      behindDialog.append(openMenu());
      root.append(behindDialog);
    });
    expect(window.escape()).toBe(true);
  });

  it("dismisses it inside a dialog that hosts the composer", () => {
    using window = windowWith((composer, root) => {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.append(composer);
      root.append(dialog);
    });
    expect(window.escape()).toBe(true);
  });
});
