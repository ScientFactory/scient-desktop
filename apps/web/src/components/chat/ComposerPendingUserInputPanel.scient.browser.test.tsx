import { render } from "../../../test/render";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";

import { describe, expect, it } from "vite-plus/test";

import {
  ComposerPendingUserInputPanel,
  type ComposerPendingUserInput,
} from "./ComposerPendingUserInputPanel";

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };

const prompt: ComposerPendingUserInput = {
  requestId: RuntimeRequestId.make("request-1"),
  responseCapability: "live" as const,
  createdAt: "2026-08-15T00:00:00.000Z",
  questions: [
    {
      id: "question-1",
      header: "Approach",
      question: "Which approach should the migration take?",
      options: [
        { label: "Incremental", description: "Move one module at a time" },
        { label: "Big bang", description: "Move everything in one release" },
      ],
      multiSelect: false,
    },
  ],
  dismissible: true,
};

async function renderPanel(pendingUserInput: ComposerPendingUserInput = prompt) {
  await using screen = await render(
    <ComposerPendingUserInputPanel
      pendingUserInputs={[pendingUserInput]}
      cwd="/repo"
      threadRef={threadRef}
      respondingRequestIds={[]}
      answers={{}}
      questionIndex={0}
      onToggleOption={() => false}
      onAdvance={() => {}}
      onDismiss={() => {}}
    />,
    // The question carries its own thread reference.
    { router: false },
  );
  return screen.container.innerHTML;
}

describe("ComposerPendingUserInputPanel", () => {
  it("offers dismiss only for async questions", async () => {
    expect(await renderPanel()).toContain("data-pending-user-input-dismiss");
    expect(await renderPanel({ ...prompt, dismissible: false })).not.toContain(
      "data-pending-user-input-dismiss",
    );
  });

  it("links URLs in the question text", async () => {
    const url = "https://accounts.t3.codes/device?user_code=RTJS-TQGS";
    const question = prompt.questions[0]!;
    const markup = await renderPanel({
      ...prompt,
      questions: [{ ...question, question: `Authorize BeeBox at ${url} and confirm.` }],
    });

    expect(markup).toMatch(new RegExp(`<a[^>]*href="${url.replace(/[?.]/g, "\\$&")}"`));
  });
});
