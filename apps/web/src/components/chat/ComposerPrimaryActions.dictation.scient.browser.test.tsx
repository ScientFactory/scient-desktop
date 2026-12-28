import "~/index.css";

import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { useState, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { ComposerSpeechControls } from "./ComposerSpeechButton";

const IDLE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

/** The composer's mic, as ChatComposer passes it to the primary actions. */
function Mic(props: { readonly onStart: () => void }) {
  const [state, setState] = useState(IDLE);
  return (
    <ComposerSpeechControls
      floatingStatus
      state={state}
      onStart={() => {
        props.onStart();
        setState({ ...IDLE, phase: "recording" });
      }}
      onStop={() => setState(IDLE)}
      onCancel={() => setState(IDLE)}
      onSkipPostProcessing={() => {}}
    />
  );
}

const running = {
  compact: false,
  canOperateThread: true,
  pendingAction: null,
  isRunning: true,
  canInterrupt: true,
  isSendBusy: false,
  sendDisabledReason: null,
  isEnvironmentUnavailable: false,
  isPreparingWorktree: false,
  hasSendableContent: false,
  showSendWhileRunning: true,
  followUpBehavior: "queue",
  onPreviousPendingQuestion: () => {},
  onInterrupt: () => {},
} satisfies Omit<ComponentProps<typeof ComposerPrimaryActions>, "children">;

it.each([
  ["the composer is empty", {}],
  ["a follow-up is typed", { hasSendableContent: true }],
  [
    "a question waits for its answer",
    {
      pendingAction: {
        questionIndex: 0,
        isLastQuestion: true,
        canAdvance: true,
        isResponding: false,
        isComplete: false,
      },
    },
  ],
] as const)("keeps the mic beside Stop while the agent answers and %s", async (_, overrides) => {
  const start = vi.fn();
  await using _screen = await render(
    <form>
      <ComposerPrimaryActions {...running} {...overrides}>
        <Mic onStart={start} />
      </ComposerPrimaryActions>
    </form>,
  );
  const stop = page.getByRole("button", { name: "Stop generation" });
  await expect.element(stop).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: "Start voice input" }));

  expect(start).toHaveBeenCalledOnce();
  await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeVisible();
  await expect.element(stop).toBeVisible();
});
