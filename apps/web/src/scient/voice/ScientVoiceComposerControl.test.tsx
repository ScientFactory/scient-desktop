// The Node test environment has no DOM runner; use server rendering for support gating and pure
// helpers for interaction branches. Stub desktop voice and getUserMedia at the boundary.

import { mSource } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ScientVoiceComposerControl } from "./ScientVoiceComposerControl.tsx";
import { describeVoiceError } from "./voiceErrorPresentation.ts";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const catalog = vi.hoisted(() => ({ setup: null as object | null }));
vi.mock("./catalogDictation", () => ({
  useCatalogDictation: () => ({ enabled: catalog.setup !== null, setup: catalog.setup }),
}));

afterEach(() => {
  catalog.setup = null;
  vi.unstubAllGlobals();
});

describe("ScientVoiceComposerControl rendering", () => {
  it("renders nothing when local catalog dictation is unavailable", () => {
    // The dictation shortcut reads its owner window while rendering.
    vi.stubGlobal("window", {});
    const markup = renderToStaticMarkup(
      <ScientVoiceComposerControl onTranscript={() => undefined} />,
    );
    expect(markup).toBe("");
  });
});

describe("describeVoiceError", () => {
  it("sanitizes a raw error message, stripping stack frames and paths", () => {
    const shown = describeVoiceError(
      new Error("No speech detected\n    at file:///Users/x/secret.ts:1:1"),
      mSource,
    );
    expect(shown).toBe("No speech detected");
    expect(shown).not.toContain("file://");
  });

  it("sanitizes safe messages as well as ordinary Error messages", () => {
    expect(
      describeVoiceError(
        {
          safeMessage:
            "Error: VoiceTranscriptionError: Model is warming up\n    at file:///secret.ts:1",
        },
        mSource,
      ),
    ).toBe("Model is warming up");
  });
});
