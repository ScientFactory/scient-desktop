import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WordsCommand } from "@t3tools/contracts/transcriptionWords";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { WordsSettingsSection } from "./WordsPanel";
import "../../index.css";

const remote = EnvironmentId.make("remote");
const projectId = ProjectId.make("project");
const revisionId = "2026-11-22-lecture-abcdef01";
const suggestion = { term: "שלום", language: "he", source: "user" } as const;
const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => run }));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useProjects: () => [{ environmentId: remote, id: projectId, title: "Remote Project" }],
}));
vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));

it("opens Words for the selected environment and accepts a recording suggestion into each scope", async () => {
  run.mockImplementation(async ({ input }: { input: WordsCommand }) => ({
    _tag: "Success",
    value:
      input.action === "recordings-list"
        ? { recordings: [{ id: revisionId, title: "Lecture" }] }
        : {
            words:
              input.action === "suggestions-list" || input.action === "words-accept"
                ? [suggestion]
                : [],
          },
  }));
  await using screen = await render(<WordsSettingsSection />);
  const project = screen.getByRole("combobox", { name: "Project for Words" });
  await expect.element(project).toHaveTextContent("Personal");
  await project.click();
  await page.getByRole("option", { name: "Remote Project" }).click();
  await expect
    .poll(() =>
      run.mock.calls.some(
        ([call]) =>
          call.environmentId === remote &&
          call.input.action === "words-list" &&
          call.input.level === "project",
      ),
    )
    .toBe(true);
  const recording = screen.getByRole("combobox", { name: "Recording" });
  await expect.element(recording).toHaveTextContent("Whole project");
  await recording.click();
  await page.getByRole("option", { name: "Lecture" }).click();
  for (const [button, level] of [
    ["Recording", "recording"],
    ["Project", "project"],
    ["Yours", "global"],
  ] as const) {
    if (level !== "recording") await userEvent.click(screen.getByRole("button", { name: button }));
    await userEvent.click(screen.getByRole("button", { name: "Accept שלום" }));
    expect(run).toHaveBeenCalledWith(
      {
        environmentId: remote,
        input: {
          action: "words-accept",
          level,
          projectId,
          id: revisionId,
          suggestionRevision: revisionId,
          word: suggestion,
        },
      },
      { signal: undefined },
    );
  }

  await project.click();
  await page.getByRole("option", { name: "Personal" }).click();
  await expect.element(project).toHaveTextContent("Personal");
  await expect.element(recording).not.toBeInTheDocument();
});

it("keeps typing in the word field after adding with Add or Enter", async () => {
  const saved: Array<{ term: string; language: string; source: "user" }> = [];
  // Each save waits for the test, as a server round trip would.
  let finishSave = () => {};
  run.mockImplementation(async ({ input }: { input: WordsCommand }) => {
    if (input.action === "words-add") {
      await new Promise<void>((resolve) => (finishSave = resolve));
      saved.push({ ...input.word, source: "user" });
    }
    return {
      _tag: "Success",
      value: input.action === "recordings-list" ? { recordings: [] } : { words: [...saved] },
    };
  });
  await using screen = await render(
    <>
      <WordsSettingsSection />
      <input aria-label="Another setting" />
    </>,
  );
  await screen.getByRole("combobox", { name: "Project for Words" }).click();
  await page.getByRole("option", { name: "Remote Project" }).click();
  const field = screen.getByRole("textbox", { name: "Add a word or phrase to the word list" });
  const add = screen.getByRole("button", { name: "Add", exact: true });
  // Settings hands lost focus to its Close button, so the field must never lose it.
  const lostFocus = vi.fn();

  await userEvent.click(field);
  await userEvent.keyboard("Scient{Enter}");
  field.element().addEventListener("blur", lostFocus);
  await userEvent.keyboard("Pyodide");
  // The first save still runs: the next word is typed, and adding it waits.
  await expect.element(field).toHaveValue("Pyodide");
  await expect.element(add).toBeDisabled();
  finishSave();
  await expect.element(screen.getByRole("button", { name: "Remove Scient" })).toBeVisible();
  await expect.element(add).toBeEnabled();
  expect(lostFocus).not.toHaveBeenCalled();

  await userEvent.click(add);
  await expect.element(field).toHaveFocus();
  await userEvent.keyboard("Marimo");
  await expect.element(field).toHaveValue("Marimo");

  // Someone who moves on while a save is slow keeps their place.
  const other = screen.getByRole("textbox", { name: "Another setting" });
  await userEvent.click(other);
  await userEvent.keyboard("still typing");
  finishSave();
  await expect.element(screen.getByRole("button", { name: "Remove Pyodide" })).toBeVisible();
  await expect.element(add).toBeEnabled();
  await userEvent.keyboard(" here");
  await expect.element(other).toHaveValue("still typing here");
  await expect.element(field).toHaveValue("Marimo");
});
