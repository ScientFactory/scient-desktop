/* oxlint-disable t3code/no-mock-soup-in-tests -- the socket, the microphone and the engine are the only fakes. */
// Dictation across the whole app: only the socket, the microphone and the engine are fake.
import "~/index.css";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import {
  CODEX_PROVIDER,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { loadAppCode, openApp } from "../../../test/openApp";
import { invalidatePendingSubmit } from "~/components/chat/preparingComposerImages";
import { readVoiceRecording } from "./voiceRecording";
import { passDoubleClick } from "./dictationTestKit";
import type { VoiceJobTranscriber } from "./voiceProcessing";
import type { VoiceRecorderOptions } from "./voiceRecorder";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const engine = vi.hoisted(() => ({
  off: false,
  transcribe: vi.fn(),
  live: undefined as ((text: { committed: string; tentative: string }) => void) | undefined,
}));
const microphone = vi.hoisted(() => ({
  open: 0,
  options: undefined as VoiceRecorderOptions | undefined,
}));
vi.mock("./voiceRecorder.ts", () => ({
  createVoiceRecorder: (options: VoiceRecorderOptions) => {
    microphone.options = options;
    return {
      errorKind: null,
      start: async () => {
        microphone.open += 1;
        return true;
      },
      stop: async () => {
        microphone.open -= 1;
        return { base64: "synthetic", sampleRateHz: 24_000, durationMs: 1_000 };
      },
      cancel: async () => {
        microphone.open -= 1;
      },
    };
  },
}));
vi.mock("./useDictationSetup.ts", () => {
  const transcriber = {
    transcribe: engine.transcribe,
    openLive: async ({ onText }: { onText: typeof engine.live }) => {
      engine.live = onText;
      return { feed: () => {}, finish: async () => "", cancel: () => {} };
    },
  } as unknown as VoiceJobTranscriber;
  return {
    useDictationReady: () => true,
    useDictationSetup: () => ({
      engine: engine.off ? "off" : "chatgpt",
      client: null,
      available: !engine.off,
      disconnected: false,
      controller: {
        client: null,
        engine: "chatgpt",
        chatGpt: transcriber,
        cloud: null,
        apple: null,
        languagePreference: "auto",
      },
    }),
  };
});

const alpha = threadWithHistory("alpha", 2);
const beta = threadWithHistory("beta", 2);
const quiet = threadWithHistory("busy", 2);
const busy = {
  ...quiet,
  runs: quiet.runs.map((run, index) =>
    index === 1 ? { ...run, status: "running" as const, completedAt: null } : run,
  ),
};
await loadAppCode("/environment-render/alpha");

const mic = page.getByRole("button", { name: "Dictate a voice message" });
const insert = page.getByRole("button", { name: "Transcribe and insert (Enter)" });
const send = page.getByRole("button", { name: "Transcribe and send" });
const stopAway = page.getByRole("button", { name: "Stop and insert" });
const editor = page.getByTestId("composer-editor");
const preview = () => document.querySelector("[data-dictation-preview]")?.textContent ?? "";

async function record() {
  await mic.click();
  await expect.element(insert).toBeVisible();
  passDoubleClick();
}

it("dictates into the thread it started in, without ever sending by itself", async () => {
  await page.viewport(1280, 800);
  using _environment = installFakeEnvironment([alpha, beta, busy], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  await using app = await openApp("/environment-render/alpha");
  const show = (threadId: string) =>
    app.router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: "environment-render", threadId } as never,
    });
  const sent = () => dispatchedCommands().filter(({ type }) => type === "message.dispatch");

  // Live text shows after what was typed, is not part of it, and typing goes on.
  engine.transcribe.mockResolvedValue({ text: "dictated once" });
  await editor.click();
  await userEvent.keyboard("Typed ");
  await record();
  engine.live!({ committed: "dictated", tentative: " on" });
  await vi.waitFor(() => expect(preview()).toBe("dictated on"));
  await editor.click();
  await userEvent.keyboard("more ");
  await expect.element(editor).toHaveTextContent("Typed more dictated on");
  // The model and other composer controls stay.
  expect(
    document.querySelector("[data-chat-provider-model-picker-label]")!.getClientRects().length,
  ).toBeGreaterThan(0);
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).toHaveTextContent("Typed more dictated once");
  await vi.waitFor(() => expect(preview()).toBe(""));
  expect(sent()).toEqual([]);

  // A failed recording is retried without recording again, and only inserted.
  engine.transcribe.mockRejectedValueOnce(new Error("The engine stopped."));
  engine.transcribe.mockResolvedValue({ text: "dictated twice" });
  await record();
  await insert.click();
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(editor).toHaveTextContent("Typed more dictated once dictated twice");
  expect(microphone.open).toBe(0);

  // On screen there is no indicator; in another thread it names this one and brings it back.
  engine.transcribe.mockResolvedValue({ text: "dictated away" });
  await record();
  await expect.element(stopAway).not.toBeInTheDocument();
  await show("beta");
  await expect.element(stopAway).toBeVisible();
  await expect.element(mic).toBeDisabled();
  await editor.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(stopAway).toBeVisible();
  engine.off = true;
  await page.getByRole("button", { name: "Return to Thread alpha" }).click();
  await expect.element(insert).toBeVisible();
  await expect.element(stopAway).not.toBeInTheDocument();

  engine.off = false;
  // Stopped from a third thread, it lands in the first and says so.
  await show("beta");
  await stopAway.click();
  await expect.element(page.getByText("Transcript added to “Thread alpha”")).toBeVisible();
  await expect.element(editor).toHaveTextContent("");
  await show("alpha");
  const draft = "Typed more dictated once dictated twice dictated away";
  await expect.element(editor).toHaveTextContent(draft);
  expect(sent()).toEqual([]);

  // Send is the one control that sends, once the words are in; a failure sends nothing.
  engine.transcribe.mockRejectedValueOnce(new Error("The engine stopped."));
  await record();
  await send.click();
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
  engine.transcribe.mockResolvedValue({ text: "dictated last" });
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(editor).toHaveTextContent(`${draft} dictated last`);
  expect(sent()).toEqual([]);
  // A click during transcription queues a send for the final words. Undo reverses it.
  const delayed = Promise.withResolvers<{ text: string }>();
  engine.transcribe.mockReturnValueOnce(delayed.promise);
  await record();
  const target = readVoiceRecording()!.origin!.key;
  await insert.click();
  invalidatePendingSubmit(target);
  await expect.element(send).toHaveAttribute("aria-pressed", "false");
  await send.click();
  await expect.element(send).toHaveAttribute("aria-pressed", "true");
  send.element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  await expect.element(send).toHaveAttribute("aria-pressed", "true");
  await send.click();
  await expect.element(send).toHaveAttribute("aria-pressed", "false");
  await send.click();
  expect(sent()).toEqual([]);
  delayed.resolve({ text: "dictated last" });
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(JSON.stringify(sent())).toContain(`${draft} dictated last dictated last`);

  // Stopping the agent stays one press away while dictating.
  await show("busy");
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await record();
  await expect.element(page.getByRole("button", { name: "Stop generation" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel recording (Esc)" }).click();
  await expect.element(mic).toBeVisible();
  expect(engine.transcribe).toHaveBeenCalledTimes(7);

  // Losing the microphone even during the double-click guard stops capture. Only Retry
  // authorizes transcription of what we kept, and it never sends a message.
  await mic.click();
  await expect.element(insert).toBeVisible();
  engine.off = true;
  microphone.options!.onTrackEnded!();
  await expect.element(page.getByRole("button", { name: "Retry" })).toBeDisabled();
  engine.off = false;
  await show("beta");
  await show("busy");
  expect(microphone.open).toBe(0);
  expect(engine.transcribe).toHaveBeenCalledTimes(7);
  await page.getByRole("button", { name: "Retry" }).click();
  await expect.element(editor).toHaveTextContent("dictated last");
  expect(engine.transcribe).toHaveBeenCalledTimes(8);
  expect(sent()).toHaveLength(1);
});
