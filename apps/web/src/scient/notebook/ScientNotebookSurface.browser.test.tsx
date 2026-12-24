import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import {
  ComputeLanguageId,
  ComputeSessionId,
  type ComputeLanguageRuntimeInspection,
} from "@t3tools/contracts/scient-compute";
import { ComputeResultRevisionId } from "@t3tools/contracts/scientComputeResults";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  NotebookAlternatives,
  NotebookCellView,
  NotebookFreshRun,
  NotebookFreshRunUpdate,
  NotebookView,
} from "@t3tools/contracts/scientNotebook";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { computeEnvironment } from "~/state/compute";
import { computeFileContextId, useComputeContextStore } from "../compute/computeContextStore";
import ScientNotebookSurface from "./ScientNotebookSurface";
import { useNotebookRunDrafts } from "./notebookRunDrafts";

const {
  freshStart,
  freshStop,
  startSession,
  submitCells,
  runtimeQuery,
  sessionQuery,
  executionsQuery,
} = vi.hoisted(() => ({
  freshStart: vi.fn(),
  freshStop: vi.fn(),
  startSession: vi.fn(),
  submitCells: vi.fn(),
  runtimeQuery: "test-notebook-runtime",
  sessionQuery: "test-notebook-sessions",
  executionsQuery: "test-notebook-executions",
}));

const freshRunAtom = Atom.make(
  AsyncResult.success<NotebookFreshRunUpdate>({
    job: null,
    settledRunId: null,
  }),
);

vi.mock("~/state/compute", async (original) => {
  const actual = await original<typeof import("~/state/compute")>();
  return {
    computeEnvironment: {
      ...actual.computeEnvironment,
      runtimes: () => runtimeQuery,
      sessions: () => sessionQuery,
      executions: () => executionsQuery,
      notebookFreshRun: () => freshRunAtom,
    },
  };
});

vi.mock("~/state/query", async (original) => ({
  ...(await original<typeof import("~/state/query")>()),
  useEnvironmentQuery: (query: unknown) => ({
    data:
      query === runtimeQuery
        ? { languages: [python] }
        : query === sessionQuery || query === executionsQuery
          ? []
          : null,
    isPending: false,
    isSuccess: true,
    error: null,
    refresh: () => undefined,
  }),
}));

vi.mock("~/state/use-atom-command", async (original) => ({
  ...(await original<typeof import("~/state/use-atom-command")>()),
  useAtomCommand: (command: unknown) => {
    if (command === computeEnvironment.notebookFreshStart) return freshStart;
    if (command === computeEnvironment.notebookFreshStop) return freshStop;
    if (command === computeEnvironment.startSession) return startSession;
    if (command === computeEnvironment.submitCells) return submitCells;
    if (command === computeEnvironment.notebookRead)
      return async ({ input }: { input: { path: string } }) =>
        AsyncResult.success(
          input.path === "missing-setup.ipynb"
            ? recoveryNotebook
            : input.path === "reading.ipynb"
              ? readingNotebook
              : notebook,
        );
    if (command === computeEnvironment.notebookEdit)
      return async () => AsyncResult.success({ revision: "1.1", refused: [] });
    if (command === computeEnvironment.resultsSetup) return async () => AsyncResult.success(setup);
    return async () => AsyncResult.success(null);
  },
}));

const environmentId = EnvironmentId.make("notebook-test");
const threadRef = { environmentId, threadId: ThreadId.make("notebook-thread") };
const home = "# Threshold analysis\nTen synthetic predictions.";
const heading = "Compute and save results for each threshold in this analysis";
const profile = {
  languageId: ComputeLanguageId.make("python"),
  executable: "/managed/python",
  languageVersion: "3.12.13",
  architecture: null,
  displayName: "Python",
  source: "managed",
} as const;
const python: ComputeLanguageRuntimeInspection = {
  descriptor: {
    languageId: profile.languageId,
    displayName: profile.displayName,
    sourceExtensions: [],
    capabilities: [],
  },
  configuredExecutable: null,
  managedRuntime: null,
  toolkits: [],
  runtimes: [
    {
      profile,
      verification: {
        profile,
        readiness: "ready",
        missingRequirements: [],
        message: null,
        packages: [],
      },
      toolkits: [],
    },
  ],
};

const cell = (
  id: string,
  cellType: NotebookCellView["cellType"],
  source: string,
): NotebookCellView => ({
  id,
  cellType,
  source,
  executionCount: null,
  run: null,
  pendingExecution: null,
  outputs: [],
});
const setup = {
  inputs: ["data/predictions.csv"],
  parameters: [{ name: "threshold", value: "0.5", source: "default" }],
  suggestedInputs: [],
} as const;
const sourceSha256 = "f".repeat(64);

function savedRun(
  id: string,
  threshold: string,
  count: string,
): NotebookAlternatives["runs"][number] {
  return {
    revision: ComputeResultRevisionId.make(id),
    notebookDigestVersion: 1,
    codeSha256: sourceSha256,
    finishedAt: "2026-11-23T14:10:00.000Z",
    parameters: [{ name: "threshold", value: threshold, source: "override" }],
    values: [],
    outputs: [
      {
        name: "confusion.csv",
        preview: {
          _tag: "table",
          rows: [
            ["predicted_positive", "predicted_negative"],
            [count, "2"],
          ],
          partial: false,
        },
      },
      {
        name: `roc-${threshold}.svg`,
        preview: {
          _tag: "figure",
          mediaType: "image/svg+xml",
          data: btoa(
            `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="150"><rect width="300" height="150" fill="white"/><path d="M30 120L90 45L270 25" fill="none" stroke="#2b6cb0"/><text x="30" y="20" fill="black">ROC at threshold ${threshold}</text></svg>`,
          ),
        },
      },
    ],
  };
}
const published = savedRun("r000000000001", "0.5", "4");
const alternate = {
  ...savedRun("r000000000002", "0.7", "3"),
  finishedAt: "2026-11-23T14:12:00.000Z",
};
const notebook: NotebookView = {
  revision: "1.0",
  language: "python",
  cells: [
    cell("intro", "markdown", home),
    {
      ...cell("parameter", "code", "threshold = 0.5"),
      run: { execution: "setup-run", code: "old-code", at: "2026-11-23T14:10:00.000Z", ms: 1 },
      parameterCell: true,
      parameterHints: { threshold: { min: 0.3, max: 0.7, step: 0.1 } },
      savedParameters: { threshold: "0.5" },
    },
    { ...cell("results", "markdown", `## ${heading}`), folded: ["source"] },
    {
      ...cell(
        "compute",
        "code",
        "# A long source line holds the formulation and parameters together for someone reading the notebook.\nprint(threshold)",
      ),
      executionCount: 1,
      outputs: [
        {
          outputType: "stream",
          mediaTypes: [],
          bytes: 4,
          json: JSON.stringify({ output_type: "stream", name: "stdout", text: "0.5\n" }),
        },
      ],
    },
    cell("after", "code", "print('later')"),
  ],
  alternatives: {
    currentSourceSha256: sourceSha256,
    publishedRevision: published.revision,
    runs: [alternate, published],
    prunedRuns: 0,
  },
};

/**
 * Text cell constructs that read and edit with the same layout, each between two paragraphs.
 * Images, raw HTML and footnotes show different content while reading and editing.
 */
const readingConstructs = {
  heading: "## A section heading",
  table: "| Name | Value |\n| --- | --- |\n| alpha | 1 |",
  code: "```javascript\nconst total = 1;\nconst mean = total / 2;\nconsole.log(mean);\n```",
  "nested list": "- First\n  - Nested one\n  - Nested two\n- Second",
  "ordered list": "1. First\n   1. Inner\n2. Second",
  "task list": "- [ ] Open\n- [x] Done",
  "observation table":
    "| Group | Observation |\n| --- | --- |\n| A | Clear improvement after the first week of training |",
  "loose list": "- First\n\n  - Nested\n\n- Second",
  // Each block after a heading as well as after a paragraph, whose margins meet differently.
  "table after heading": "### Results\n\n| Name | Value |\n| --- | --- |\n| alpha | 1 |",
  "code after heading": "### Code\n\n```javascript\nconst total = 1;\n```",
  "list after heading": "### Steps\n\n- First\n- Second",
  "quote after heading": "### Quote\n\n> A quoted line.",
  // A block right under a list item's text, which the display leaves bare and the editor wraps.
  "table under list text":
    "- Item\n  | Name | Value |\n  | --- | --- |\n  | alpha | 1 |\n\nFollowing.",
  "code under list text": "- Item\n  ```javascript\n  const total = 1;\n  ```\n\nFollowing.",
  "quote under list text": "- Item\n  > A quoted line.\n\nFollowing.",
  "table first in list item": "- | Name | Value |\n  | --- | --- |\n  | alpha | 1 |\n\nFollowing.",
} as const;
const readingNotebook: NotebookView = {
  revision: "1.0",
  language: "python",
  cells: Object.entries(readingConstructs).map(([name, markdown]) =>
    cell(name, "markdown", `Before ${name}.\n\n${markdown}\n\nAfter ${name}.`),
  ),
};

const screenshots = import.meta.env.VITE_NOTEBOOK_DESIGN_SCREENSHOTS as string | undefined;

const recoveryNotebook: NotebookView = {
  revision: "1.0",
  language: "python",
  cells: [
    cell("setup", "code", "run_date = '20260716'"),
    cell("heading", "markdown", "## Weather archive"),
    {
      ...cell("target", "code", "# Select the archive\n\nprint(run_date)"),
      executionCount: 1,
      outputs: [
        {
          outputType: "error",
          mediaTypes: [],
          bytes: 100,
          json: JSON.stringify({
            output_type: "error",
            ename: "NameError",
            evalue: "name 'run_date' is not defined",
            traceback: [
              "Traceback (most recent call last):",
              '  File "cell", line 3',
              "NameError: name 'run_date' is not defined",
            ],
          }),
        },
      ],
    },
    {
      ...cell("later", "code", "print('later')"),
      run: {
        execution: "write-run",
        code: "hash",
        at: "2026-11-23T14:15:00.000Z",
        ms: 12,
        writtenFiles: ["from-notebook-metadata.gif"],
      } as NonNullable<NotebookView["cells"][number]["run"]>,
    },
    {
      ...cell("receipt", "code", "write_animation()"),
      run: {
        execution: "live-write",
        code: "hash",
        at: "2026-11-23T20:00:00.000Z",
        ms: 12,
      },
    },
  ],
};

it.each(screenshots ? (["light", "dark"] as const) : (["light"] as const))(
  "replays through a saved missing-name error without running later cells in %s",
  async (theme) => {
    startSession
      .mockReset()
      .mockImplementation(async ({ input }) =>
        AsyncResult.success({ sessionId: input.sessionId, generation: 1 }),
      );
    submitCells.mockReset().mockResolvedValue(AsyncResult.success(null));
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    const viewportSize = { width: innerWidth, height: innerHeight };
    await using restoration = new AsyncDisposableStack();
    restoration.defer(async () => {
      root.classList.toggle("dark", wasDark);
      await page.viewport(viewportSize.width, viewportSize.height);
      useComputeContextStore.getState().removeContext(
        computeFileContextId({
          environmentId,
          threadId: threadRef.threadId,
          cwd: "/project",
          relativePath: "missing-setup.ipynb",
        }),
      );
    });
    root.classList.toggle("dark", theme === "dark");
    await page.viewport(900, 660);
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <div className="flex h-dvh w-full bg-background text-foreground">
          <ScientNotebookSurface
            environmentId={environmentId}
            cwd="/project"
            relativePath="missing-setup.ipynb"
            threadRef={threadRef}
            fileRevision="1.0"
          />
        </div>
      </RegistryContext.Provider>,
    );
    const error = screen.getByText("NameError: name 'run_date' is not defined");
    await expect.element(error).toBeVisible();
    await expect
      .element(screen.getByText("Cell 1 defines run_date and has not run in this session."))
      .toBeVisible();
    await expect.element(screen.getByText("Details", { exact: true })).toBeVisible();
    if (screenshots) await page.screenshot({ path: `${screenshots}/notebook-error-${theme}.png` });
    expect(submitCells).not.toHaveBeenCalled();
    const replay = screen.getByRole("button", { name: "Run from top through this cell" });
    await expect.element(replay).toBeVisible();
    if (screenshots) {
      await page.viewport(360, 660);
      (replay.query() as HTMLButtonElement | null)?.focus();
      await page.screenshot({ path: `${screenshots}/notebook-error-narrow-${theme}.png` });
    }
    await replay.click();
    await vi.waitFor(() => expect(submitCells).toHaveBeenCalledOnce());
    expect(
      submitCells.mock.calls[0]?.[0].input.cells.map((item: { cellId: string }) => item.cellId),
    ).toEqual(["setup", "target"]);
  },
);

it("receives a server-started job while idle and stops that job", async () => {
  const job: NotebookFreshRun = {
    runId: ComputeSessionId.make("reopened-job"),
    parameters: { threshold: "0.7" },
    progress: { phase: "running", cell: 2, total: 4 },
  };
  useNotebookRunDrafts.setState({ drafts: {} });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  freshStop.mockReset().mockImplementation(async () => {
    const stopped: NotebookFreshRun = {
      ...job,
      outcome: { _tag: "failed", message: "The notebook run was stopped." },
    };
    registry.set(freshRunAtom, AsyncResult.success({ job: stopped, settledRunId: job.runId }));
    return AsyncResult.success(stopped);
  });
  using _permission = vi
    .spyOn(computeEnvironment.notebookFreshStop, "permissionAtom")
    .mockReturnValue(Atom.make(true));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ScientNotebookSurface
        environmentId={environmentId}
        cwd="/project"
        relativePath="threshold.ipynb"
        threadRef={threadRef}
        fileRevision="1.0"
      />
    </RegistryContext.Provider>,
  );
  const slider = screen.getByRole("slider", { name: "threshold" });
  await expect.element(slider).toBeEnabled();
  await act(() => registry.set(freshRunAtom, AsyncResult.success({ job, settledRunId: null })));
  await expect.element(slider).toHaveValue("0.7");
  await expect.element(slider).toBeDisabled();
  await expect.element(screen.getByText("Cell 2 of 4", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Stop" }).click();
  await expect.element(page.getByText("The notebook run was stopped.")).toBeVisible();
  expect(freshStop).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: { cwd: "/project", scriptPath: "threshold.ipynb", runId: job.runId },
  });
});

it("lets the author choose sweep values and shows the failed settings", async () => {
  const job: NotebookFreshRun = {
    runId: ComputeSessionId.make("sweep-job"),
    outcome: { _tag: "failed", message: "A cell failed." },
    sweepSummary: {
      total: 2,
      saved: 1,
      failures: [{ index: 0, parameters: { threshold: "0.3" }, message: "A cell failed." }],
    },
  };
  useNotebookRunDrafts.setState({ drafts: {} });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  freshStart.mockReset().mockResolvedValue(
    AsyncResult.success({
      runId: job.runId,
      progress: { phase: "running", cell: 1, total: 2 },
    } satisfies NotebookFreshRun),
  );
  using _permission = vi
    .spyOn(computeEnvironment.notebookFreshStart, "permissionAtom")
    .mockReturnValue(Atom.make(true));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ScientNotebookSurface
        environmentId={environmentId}
        cwd="/project"
        relativePath="threshold.ipynb"
        threadRef={threadRef}
        fileRevision="1.0"
      />
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "Choose Python code to run" }).click();
  await page.getByRole("menuitem", { name: "Run for each threshold value" }).click();
  const dialog = page.getByRole("dialog", { name: "Run for each threshold value" });
  await expect.element(dialog.getByRole("button", { name: "Start 5 runs" })).toBeEnabled();
  await dialog.getByRole("textbox", { name: "Values" }).fill("0.3\n0.7");
  expect(freshStart).not.toHaveBeenCalled();
  await dialog.getByRole("button", { name: "Start 2 runs" }).click();
  // Admission resolves before the subscription delivers this job.
  await expect.element(screen.getByText("Cell 1 of 2", { exact: true })).toBeVisible();
  const slider = screen.getByRole("slider", { name: "threshold" });
  await expect.element(slider).toBeDisabled();
  await act(() =>
    registry.set(freshRunAtom, AsyncResult.success({ job, settledRunId: job.runId })),
  );
  await expect.element(slider).toBeEnabled();
  await expect.element(page.getByText("1 of 2 runs saved", { exact: true })).toBeVisible();
  await expect.element(page.getByText("threshold = 0.3 · A cell failed.")).toBeVisible();
  expect(freshStart).toHaveBeenCalledExactlyOnceWith({
    environmentId,
    input: {
      cwd: "/project",
      scriptPath: "threshold.ipynb",
      inputs: ["data/predictions.csv"],
      sweep: [{ threshold: "0.3" }, { threshold: "0.7" }],
    },
  });
});

it("shows a text cell in the document's reading styles, so clicking into it moves nothing", async () => {
  useNotebookRunDrafts.setState({ drafts: {} });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ScientNotebookSurface
        environmentId={environmentId}
        cwd="/project"
        relativePath="threshold.ipynb"
        threadRef={threadRef}
        fileRevision="1.0"
      />
    </RegistryContext.Provider>,
  );
  const measure = (title: HTMLElement) => {
    const cell = title.closest("section")!;
    const body = Array.from(cell.querySelectorAll("p")).find((paragraph) =>
      paragraph.textContent?.includes("Ten synthetic predictions."),
    )!;
    const heading = getComputedStyle(title);
    return {
      heading: [heading.fontSize, heading.fontWeight, heading.lineHeight, heading.marginBottom],
      body: [getComputedStyle(body).fontSize, getComputedStyle(body).lineHeight],
      gap: Math.round(body.getBoundingClientRect().top - title.getBoundingClientRect().bottom),
    };
  };
  const shown = await vi.waitFor(() => {
    const title = screen.container.querySelector<HTMLElement>(".chat-markdown h1");
    expect(title?.textContent).toBe("Threshold analysis");
    return title!;
  });
  const before = measure(shown);
  // The document editor's sizes: 1.6rem headings at 650 over a 1.55 body line.
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  expect(before.heading.slice(0, 2)).toEqual([`${1.6 * rem}px`, "650"]);
  expect(Number.parseFloat(before.body[1]!) / Number.parseFloat(before.body[0]!)).toBeCloseTo(
    1.55,
    2,
  );

  await screen.getByText("Threshold analysis").click();
  const edited = await vi.waitFor(() => {
    const title = screen.container.querySelector<HTMLElement>(".ProseMirror h1");
    expect(title?.textContent).toBe("Threshold analysis");
    return title!;
  });
  expect(measure(edited)).toEqual(before);
});

// The chat renderer drew tables with a Copy table row, code at chat's size and padding, and
// nested lists with chat's spacing, so a cell holding one changed height by up to 13 px when
// clicked into. Notebook styles now give each the editor's layout; Copy table floats.
it("keeps each text cell's height when it is clicked into", async () => {
  // A cell 270px wide: where the editor's 5rem column minimum rewrapped a two-column table.
  await page.viewport(330, 896);
  await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(414, 896) };
  useNotebookRunDrafts.setState({ drafts: {} });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ScientNotebookSurface
        environmentId={environmentId}
        cwd="/project"
        relativePath="reading.ipynb"
        threadRef={threadRef}
        fileRevision="1.0"
      />
    </RegistryContext.Provider>,
  );
  const boxOf = (name: string) =>
    screen.container
      .querySelector(`[data-notebook-cell="${CSS.escape(name)}"]`)
      ?.querySelector<HTMLElement>("[data-notebook-cell-box]");
  /** The cell's height once two checks in a row agree (highlighting and fonts arrive late). */
  const settledHeight = async (name: string, editing: boolean) => {
    let last = -1;
    return vi.waitFor(() => {
      const box = boxOf(name)!;
      expect(box.textContent).toContain(`After ${name}.`);
      expect(box.querySelector(".ProseMirror") !== null).toBe(editing);
      const height = box.getBoundingClientRect().height;
      const previous = last;
      last = height;
      expect(height).toBe(previous);
      return height;
    });
  };

  for (const name of Object.keys(readingConstructs)) {
    const before = await settledHeight(name, false);
    await screen.getByText(`Before ${name}.`, { exact: true }).click();
    const editing = await settledHeight(name, true);
    expect(editing, name).toBeCloseTo(before, 0);
  }
});

// Clicking Copy table, or pressing Enter or Space on it, or a touch, started editing its cell,
// which removed the menu before a format could be chosen. Over the table's end corner, it also
// covered the end of a wide table's scrollbar, and it showed only on hover.
it("opens Copy table's menu in a text cell, clear of the scrollbar and shown on touch", async () => {
  useNotebookRunDrafts.setState({ drafts: {} });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <ScientNotebookSurface
        environmentId={environmentId}
        cwd="/project"
        relativePath="reading.ipynb"
        threadRef={threadRef}
        fileRevision="1.0"
      />
    </RegistryContext.Provider>,
  );
  const cell = () =>
    screen.container
      .querySelector(`[data-notebook-cell="table"]`)!
      .querySelector<HTMLElement>("[data-notebook-cell-box]")!;
  const copyButton = () =>
    vi.waitFor(() => {
      const button = cell().querySelector<HTMLButtonElement>("button[aria-label='Copy table']");
      expect(button).toBeTruthy();
      return button!;
    });
  /** A tap: touch pointer events, then the mouse events a browser sends after them. */
  const touch = (button: HTMLElement) => {
    const init = { bubbles: true, pointerType: "touch", isPrimary: true, pointerId: 2 };
    button.dispatchEvent(new PointerEvent("pointerdown", init));
    button.dispatchEvent(new PointerEvent("pointerup", init));
    button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    button.click();
  };
  const activations: Record<string, (button: HTMLButtonElement) => Promise<void>> = {
    click: (button) => userEvent.click(button),
    Enter: async (button) => {
      button.focus();
      await userEvent.keyboard("{Enter}");
    },
    Space: async (button) => {
      button.focus();
      await userEvent.keyboard(" ");
    },
    touch: async (button) => act(() => touch(button)),
  };
  for (const [name, activate] of Object.entries(activations)) {
    const button = await copyButton();
    await activate(button);
    const format = await vi.waitFor(() => {
      const item = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
        (candidate) => candidate.textContent === "Copy as Markdown",
      );
      expect(item, name).toBeTruthy();
      return item!;
    });
    expect(cell().querySelector(".ProseMirror"), name).toBeNull();
    await userEvent.click(format);
    await vi.waitFor(() => expect(document.querySelector("[role='menuitem']"), name).toBeNull());
    expect(cell().querySelector(".ProseMirror"), name).toBeNull();
    expect(button.isConnected, name).toBe(true);
  }

  const table = cell().querySelector<HTMLElement>(".chat-markdown-table-container")!;
  const copy = table.lastElementChild!;
  const viewport = table.querySelector("[data-slot='scroll-area-viewport']")!;
  // The scrollbar's 6px track along the viewport's bottom stays clear.
  expect(copy.getBoundingClientRect().bottom).toBeLessThanOrEqual(
    viewport.getBoundingClientRect().bottom - 6 + 0.5,
  );
  // Away from the table, it is hidden until touch.
  (document.activeElement as HTMLElement | null)?.blur();
  await userEvent.hover(screen.getByText("Before heading.", { exact: true }));
  await vi.waitFor(() => expect(getComputedStyle(copy).opacity).toBe("0"));
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await using _touch = {
    [Symbol.asyncDispose]: async () => {
      await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false, maxTouchPoints: 1 });
    },
  };
  await vi.waitFor(() => expect(getComputedStyle(copy).opacity).toBe("1"));
});
