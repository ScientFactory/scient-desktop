import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

vi.mock(import("../ChatMarkdown"), () => ({
  default: (({ text }: { text: string }) => <p>{text}</p>) as never,
}));

import { render } from "../../../test/render";
import "../../index.css";
import { ComposerPendingUserInputPanel } from "./ComposerPendingUserInputPanel";

// A Hebrew question set lines its text up on the right, whatever each line's own direction.
it("keeps a collapsed Hebrew question on the right in an English interface", async () => {
  await using screen = await render(
    <div style={{ width: 600 }}>
      <ComposerPendingUserInputPanel
        pendingUserInputs={[
          {
            requestId: RuntimeRequestId.make("question-alignment"),
            createdAt: "2026-10-23T00:00:00.000Z",
            dismissible: false,
            responseCapability: "live",
            questions: [
              {
                id: "question-0",
                header: "גישה",
                question: "איך לבצע את המיגרציה?",
                multiSelect: false,
                options: [{ label: "מסך אחד בכל פעם", description: "בדיקה לכל שלב" }],
              },
            ],
          },
        ]}
        cwd={undefined}
        threadRef={{ environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") }}
        respondingRequestIds={[]}
        answers={{}}
        questionIndex={0}
        onToggleOption={() => false}
        onAdvance={() => {}}
        onDismiss={() => {}}
      />
    </div>,
  );
  await screen.getByTitle("Hide the question and its options").click();

  // The collapsed header repeats the question on one truncated line.
  const line = [...screen.container.querySelectorAll("span.truncate")].find(
    (span) => span.textContent === "איך לבצע את המיגרציה?",
  )!;
  const box = line.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(line);
  expect(Math.abs(box.right - range.getBoundingClientRect().right)).toBeLessThan(1);
});
