import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { RecordingView } from "./RecordingView";

it("steps transcript matches in the Find bar without moving focus", async () => {
  const original = window.fetch;
  using _requests = vi.spyOn(window, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input), location.href).pathname;
    if (path === "/api/transcription/notes") return Response.json([]);
    if (path === "/api/transcription/jobs") {
      return Response.json({
        segments: [{ id: "cue", start: 0, end: 3, text: "One one one.", language: "en" }],
      });
    }
    return original(input, init);
  });
  const environmentId = EnvironmentId.make("local");
  const now = "2026-12-30T00:00:00Z";
  const project = {
    id: ProjectId.make("class"),
    environmentId,
    title: "Class",
    workspaceRoot: "/class",
    defaultModelSelection: null,
    scripts: [],
    createdAt: now,
    updatedAt: now,
  };
  const job = {
    id: "lecture",
    source: "Lecture.txt",
    transcriptOnly: true as const,
    input: { size: 12 },
    settings: { engine: "local", model: "local", language: "en" },
  };
  await using screen = await render(
    <RecordingView
      recording={{ project, revisions: [{ job, state: { stage: "completed", completed: 1 } }] }}
      threadRef={{ environmentId, threadId: ThreadId.make("thread") }}
      onRevealComposer={vi.fn()}
      onBack={vi.fn()}
      onChange={vi.fn()}
    />,
  );
  await screen.getByRole("button", { name: "Find in transcript" }).click();
  const input = screen.getByRole("textbox", { name: "Find text" });
  await input.fill("one");
  const count = screen.getByRole("status");
  await expect.element(count).toHaveTextContent("1/3");
  await userEvent.keyboard("{ControlOrMeta>}g{/ControlOrMeta}");
  await expect.element(count).toHaveTextContent("2/3");
  await expect.element(input).toHaveFocus();
  expect(input.element().closest('[role="search"]')).not.toBeNull();
  input
    .element()
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }),
    );
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  await expect.element(count).toHaveTextContent("1/3");
  await userEvent.keyboard("{Enter}{Enter}");
  await expect.element(count).toHaveTextContent("3/3");
  await userEvent.keyboard("{Tab}");
  const previous = screen.getByRole("button", { name: "Previous match" });
  await expect.element(previous).toHaveFocus();
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}G{/Shift}{/ControlOrMeta}");
  await expect.element(count).toHaveTextContent("2/3");
  await expect.element(previous).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(count).toHaveTextContent("1/3");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Escape}");
  await expect.element(input).not.toBeInTheDocument();
});
