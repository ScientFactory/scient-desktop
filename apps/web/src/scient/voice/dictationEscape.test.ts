import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { describe, expect, it, vi } from "vite-plus/test";

import { dismissDictationErrorOnEscape } from "./dictationEscape";

function keydown(key: string, options: { prevented?: boolean; composing?: boolean } = {}) {
  return {
    key,
    defaultPrevented: options.prevented === true,
    nativeEvent: { isComposing: options.composing === true },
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

    expect(dismissDictationErrorOnEscape(event, failed)).toBe(true);
    expect(failed.cancel).toHaveBeenCalledOnce();
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("leaves Esc to a menu, suggestion or held send that took it first", () => {
    const failed = speech("error");
    expect(dismissDictationErrorOnEscape(keydown("Escape", { prevented: true }), failed)).toBe(
      false,
    );
    expect(dismissDictationErrorOnEscape(keydown("Escape", { composing: true }), failed)).toBe(
      false,
    );
    expect(failed.cancel).not.toHaveBeenCalled();
  });

  it("does nothing while dictation runs or after it, nor for other keys", () => {
    for (const phase of ["idle", "recording", "transcribing"] as const) {
      const running = speech(phase);
      expect(dismissDictationErrorOnEscape(keydown("Escape"), running)).toBe(false);
      expect(running.cancel).not.toHaveBeenCalled();
    }
    const failed = speech("error");
    expect(dismissDictationErrorOnEscape(keydown("Enter"), failed)).toBe(false);
    expect(failed.cancel).not.toHaveBeenCalled();
  });
});
