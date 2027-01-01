import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { appleTranscriber } from "./appleDictation";
import { chooseDictationEngine, chosenDictationEngine } from "./dictationEngine";
import { voiceErrorKind } from "./voiceErrorPresentation";
import { encodeWavClip } from "./voiceWavEncoder";

const oneSecond = encodeWavClip([new Float32Array(24_000).fill(0.1)], 24_000).base64;
const request = { requestId: "one", audioBase64: oneSecond, durationMs: 1_000 } as never;

function appleSpeech(prepared: unknown, result: unknown = { ok: true, value: "said aloud" }) {
  const bridge = {
    prepare: vi.fn(async () => prepared),
    transcribe: vi.fn(async (_: { locale: string; pcm: Uint8Array }) => result),
  };
  const stub = stubGlobal("desktopBridge", { ...window.desktopBridge, appleSpeech: bridge });
  return { bridge, [Symbol.dispose]: () => stub[Symbol.dispose]() };
}

it("transcribes on this Mac in the language macOS prepared", async () => {
  using apple = appleSpeech({ ok: true, value: "en-US" });
  await expect(appleTranscriber.transcribe(request)).resolves.toEqual({ text: "said aloud" });
  const [sent] = apple.bridge.transcribe.mock.calls[0]!;
  expect(sent.locale).toBe("en-US");
  // A second of 16 kHz Float32, whatever rate it was recorded at.
  expect(sent.pcm.byteLength / 4 / 16_000).toBeCloseTo(1, 1);
});

it("offers Settings when macOS rejects the requested language without substituting another", async () => {
  using apple = appleSpeech({ ok: false, code: "unsupported-locale" });
  const failure = await appleTranscriber
    .transcribe({ audioBase64: oneSecond, language: "he" } as never)
    .then(
      () => null,
      (error: unknown) => error,
    );
  expect(apple.bridge.prepare).toHaveBeenCalledWith("he");
  expect(apple.bridge.transcribe).not.toHaveBeenCalled();
  expect(voiceErrorKind(failure)).toBe("settings");
});

it("saves Apple Speech beside the local engine, and any other choice leaves it", () => {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS });
  chooseDictationEngine("apple");
  expect(getClientSettings()).toMatchObject({
    voiceDictationEngine: "local",
    voiceAppleSpeech: true,
  });
  expect(chosenDictationEngine(getClientSettings())).toBe("apple");
  chooseDictationEngine("local", { voiceCatalogModelId: "catalog/one" as never });
  expect(chosenDictationEngine(getClientSettings())).toBe("local");
  chooseDictationEngine("apple");
  chooseDictationEngine("chatgpt");
  expect(chosenDictationEngine(getClientSettings())).toBe("chatgpt");
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS });
});
