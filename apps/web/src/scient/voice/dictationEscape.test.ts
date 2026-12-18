import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { describe, expect, it, vi } from "vite-plus/test";

import { threadFindStoreOf } from "../../components/chat/threadFindStore";
import { dismissDictationErrorOnEscape } from "./dictationEscape";

const THREAD = "environment:thread";

function keydown(
  key: string,
  options: {
    prevented?: boolean;
    composing?: boolean;
    openLayer?: boolean;
    view?: Window;
  } = {},
) {
  return {
    key,
    defaultPrevented: options.prevented === true,
    nativeEvent: { isComposing: options.composing === true },
    currentTarget: {
      ownerDocument: {
        querySelector: () => (options.openLayer ? ({} as Element) : null),
        defaultView: options.view ?? null,
      },
    },
    preventDefault: vi.fn(),
  };
}

function speech(phase: VoiceInputState["phase"]) {
  return {
    state: { phase, error: phase === "error" ? "failed" : null, errorAction: null },
    cancel: vi.fn(),
  };
}

describe("Esc on a failed dictation", () => {
  it("dismisses it, as the pill's × does, and keeps the key from going further", () => {
    const event = keydown("Escape");
    const failed = speech("error");

    expect(dismissDictationErrorOnEscape(event, failed, THREAD)).toBe(true);
    expect(failed.cancel).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("leaves Esc to a menu, suggestion or held send that took it first", () => {
    const failed = speech("error");
    expect(
      dismissDictationErrorOnEscape(keydown("Escape", { prevented: true }), failed, THREAD),
    ).toBe(false);
    expect(
      dismissDictationErrorOnEscape(keydown("Escape", { composing: true }), failed, THREAD),
    ).toBe(false);
    expect(failed.cancel).not.toHaveBeenCalled();
  });

  it("leaves Esc to an open dialog, menu or popover, and to this thread's find", () => {
    const failed = speech("error");
    expect(
      dismissDictationErrorOnEscape(keydown("Escape", { openLayer: true }), failed, THREAD),
    ).toBe(false);

    const view = {} as Window;
    const find = threadFindStoreOf(view);
    find.setState({ threadKey: THREAD });
    expect(dismissDictationErrorOnEscape(keydown("Escape", { view }), failed, THREAD)).toBe(false);
    expect(failed.cancel).not.toHaveBeenCalled();
    // Find open in another thread of the window leaves this composer's Esc alone.
    find.setState({ threadKey: "environment:other" });
    expect(dismissDictationErrorOnEscape(keydown("Escape", { view }), failed, THREAD)).toBe(true);
    expect(failed.cancel).toHaveBeenCalledOnce();
  });

  it("does nothing while dictation runs or after it, nor for other keys", () => {
    for (const phase of ["idle", "recording", "transcribing"] as const) {
      const running = speech(phase);
      expect(dismissDictationErrorOnEscape(keydown("Escape"), running, THREAD)).toBe(false);
      expect(running.cancel).not.toHaveBeenCalled();
    }
    const failed = speech("error");
    expect(dismissDictationErrorOnEscape(keydown("Enter"), failed, THREAD)).toBe(false);
    expect(failed.cancel).not.toHaveBeenCalled();
  });
});
