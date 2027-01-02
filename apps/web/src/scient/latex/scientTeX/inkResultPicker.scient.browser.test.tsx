import "../../../index.css";
import "../scient-latex.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ComputeResultsListResult,
  type ComputeResultsPlaceLatexInput,
  type ComputeResultsPlaceLatexResult,
} from "@t3tools/contracts/scientComputeResults";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../../test/render";
import { getClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { computeEnvironment } from "~/state/compute";
import { RESULTS_PLACED_EVENT } from "../../results/LatexResultsStatus";
import { LatexVisualEditor } from "./LatexVisualEditor";
import { article, resultProject, values } from "./inkResultFixture";

const input = "\\input{results/fit/values.tex}";
const placedValue = {
  insert: { kind: "inline", source: "{\\resultFitHr}" },
  macro: {
    name: "resultFitHr",
    definition: "0.72",
    includedMarker: "% Made by Scient from fit.py, run",
  },
  preambleInput: input,
  packages: [],
  files: ["results/fit/values.tex"],
} satisfies ComputeResultsPlaceLatexResult;
const placedTable = {
  insert: {
    kind: "block",
    source: "\\begin{table}[htbp]\n\\input{results/fit/table1.tex}\n\\end{table}",
  },
  macro: null,
  preambleInput: null,
  packages: ["booktabs"],
  files: ["results/fit/table1.tex"],
} satisfies ComputeResultsPlaceLatexResult;
const moved = "The document changed while the picker was open. Place the cursor and try again.";
const allowed = Atom.make(true);
const results = Schema.decodeSync(ComputeResultsListResult)({
  scripts: [
    {
      latest: {
        revision: "r000000000001",
        scriptPath: "fit.py",
        language: "Python",
        finishedAt: "2027-01-01T00:00:00Z",
        inputTracking: "observed",
        inputs: [],
        inputsTruncated: false,
        runtime: { executable: null, version: null },
        causes: [],
      },
      values: [{ output: "values.json", pointer: "/hr", value: "0.72" }],
      figures: [],
      tables: ["table1.csv"],
      revisions: 1,
      lastAttempt: null,
    },
  ],
});

async function open(
  sources: Record<string, string>,
  options: { canEditRoot?: boolean; project?: boolean } = {},
) {
  const f = resultProject(sources);
  await using resources = new AsyncDisposableStack();
  const row = getClientSettings().formattingRowVisible;
  resources.defer(() => updateClientSettings({ formattingRowVisible: row }));
  await updateClientSettings({ formattingRowVisible: true });
  const place = vi.fn<
    (input: ComputeResultsPlaceLatexInput) => Promise<ComputeResultsPlaceLatexResult>
  >(async () => placedValue);
  const { resultsList, resultsPlaceLatex } = computeEnvironment;
  resources.use(vi.spyOn(resultsList, "run").mockReturnValue(Effect.succeed(results)));
  resources.use(
    vi
      .spyOn(resultsPlaceLatex, "run")
      .mockImplementation((_registry, { input }) => Effect.promise(() => place(input))),
  );
  resources.use(vi.spyOn(resultsPlaceLatex, "permissionAtom").mockReturnValue(allowed));
  const container = document.createElement("div");
  container.style.cssText = "width:960px;height:640px";
  document.body.append(container);
  let show = () => {};
  const prepare = vi.fn(async (_paths: ReadonlyArray<string>) => true);
  const where =
    options.project === false
      ? {}
      : { environmentId: EnvironmentId.make("fixture"), cwd: "/project" };
  const key = randomUUID();
  function Harness() {
    const [current, setCurrent] = useState(f.read());
    show = () => setCurrent(f.read());
    return (
      <div style={{ height: 600 }}>
        <LatexVisualEditor
          {...where}
          draftKey={key}
          fileRevision="r"
          disabled={false}
          relativePath="main.tex"
          rootRelativePath="main.tex"
          canEditRoot={options.canEditRoot ?? true}
          source={current.document.source}
          sourceSnapshot={current.editorSnapshot}
          readLiveProject={f.read}
          prepareIncludedFiles={prepare}
          onEditingChange={() => {}}
          onOpenSource={() => {}}
          onEdit={(request) => {
            const outcome = f.write(request);
            show();
            return outcome;
          }}
        />
      </div>
    );
  }
  resources.defer(() => container.remove());
  resources.use(await render(<Harness />, { container, router: false }));
  await expect
    .poll(() => container.querySelector("[data-block]"), { timeout: 10_000 })
    .toBeTruthy();
  /** A click after the text of one paragraph, as a reader places the caret. */
  const caretAfter = async (text: string) => {
    const field = [...container.querySelectorAll<HTMLElement>("[data-ink-field]")].find(
      (element) => element.textContent === text,
    )!;
    const box = field.getBoundingClientRect();
    await act(async () => {
      field.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          clientX: box.right - 1,
          clientY: box.top + box.height / 2,
        }),
      );
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    await userEvent.keyboard("{End}");
  };
  const openPicker = async () => {
    await page.getByRole("button", { name: "Insert", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Result/u }).click();
    await expect.element(page.getByRole("dialog", { name: "Insert a result" })).toBeVisible();
  };
  const pickValue = () => page.getByRole("listitem").filter({ hasText: "0.72" }).click();
  const outside = async (path: string, text: string) => {
    f.outside(path, text);
    await act(async () => show());
  };
  /** Settled either way, so a write to the wrong place is what fails. */
  const refused = async () => {
    const notice = page.getByText(moved);
    await expect.poll(() => notice.elements().length + f.writes.length).toBeGreaterThan(0);
    expect(f.writes).toEqual([]);
    await expect.element(notice).toBeVisible();
  };
  return {
    ...f,
    refused,
    /** A change the page has not shown yet. */
    behind: f.outside,
    container,
    place,
    prepare,
    caretAfter,
    openPicker,
    pickValue,
    outside,
    resources: resources.move(),
  };
}

it("links a result from the Insert menu, and one Undo takes it and its preamble line away", async () => {
  const before = article("The ratio was\n\nEnd.");
  const f = await open({ "main.tex": before });
  await using _screen = f.resources;
  const announced = vi.fn();
  window.addEventListener(RESULTS_PLACED_EVENT, announced);
  f.resources.defer(() => window.removeEventListener(RESULTS_PLACED_EVENT, announced));
  await f.caretAfter("The ratio was");
  await userEvent.keyboard(" ");
  await f.openPicker();
  await f.pickValue();
  const after = article("The ratio was \\resultFitHr{}\n\nEnd.", input + "\n");
  await expect.poll(() => f.texts.get("main.tex")).toBe(after);
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(f.place.mock.calls[0]![0]).toMatchObject({
    cwd: "/project",
    documentPath: "main.tex",
    revision: "r000000000001",
    output: "values.json",
    pointer: "/hr",
  });
  expect(f.prepare).toHaveBeenCalledWith(placedValue.files);
  expect(announced).toHaveBeenCalledTimes(1);
  await expect.poll(() => f.container.textContent).toContain("0.72");
  await expect
    .poll(() => f.container.querySelector("[data-scient-ink]")!.contains(document.activeElement))
    .toBe(true);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect(f.texts.get("main.tex")).toBe(article("The ratio was \n\nEnd."));
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  expect(f.texts.get("main.tex")).toBe(after);
  await userEvent.keyboard(" overall.");
  expect(f.texts.get("main.tex")).toBe(after.replace("Hr{}", "Hr{} overall."));
});

it("includes the values file even if a table from the same script is already in the paper", async () => {
  const body = "First.\n\n\\input{results/fit/table1.tex}\n\nSecond";
  const f = await open({ "main.tex": article(body) });
  await using _screen = f.resources;
  await f.caretAfter("Second");
  await f.openPicker();
  await f.pickValue();
  await expect
    .poll(() => f.texts.get("main.tex"))
    .toBe(article(body + " \\resultFitHr{}", input + "\n"));
});

it("refuses a value if the paper acquired a conflicting definition during placement", async () => {
  const f = await open({ "main.tex": article("First.\n\nSecond") });
  await using _screen = f.resources;
  const changed = article("First.\n\nSecond", "\\newcommand{\\resultFitHr}{Other}\n");
  f.prepare.mockImplementation(async () => {
    await f.outside("main.tex", changed);
    return true;
  });
  await f.caretAfter("Second");
  await f.openPicker();
  await f.pickValue();
  await expect.element(page.getByText(/already defines/u)).toBeVisible();
  expect(f.texts.get("main.tex")).toBe(changed);
  expect(f.writes).toEqual([]);
});

it("takes a newer run of values the paper already includes", async () => {
  const main = article("First {\\resultFitHr}.\n\nSecond", input + "\n");
  const f = await open({ "main.tex": main });
  await using _screen = f.resources;
  const newer = values.replace("run r1", "run r2").replace("0.72", "0.85");
  f.prepare.mockImplementation(async () => {
    await f.outside("results/fit/values.tex", newer);
    await expect.poll(() => f.container.textContent).toContain("0.85");
    return true;
  });
  await f.caretAfter("Second");
  await f.openPicker();
  await f.pickValue();
  await expect
    .poll(() => f.texts.get("main.tex"))
    .toBe(article("First {\\resultFitHr}.\n\nSecond \\resultFitHr{}", input + "\n"));
});

it("leaves the paper alone when its paragraph changed while the result was placed", async () => {
  const f = await open({ "main.tex": article("First.\n\nSecond") });
  await using _screen = f.resources;
  const changed = article("First.\n\nSomeone rewrote this");
  f.prepare.mockImplementation(async () => {
    await f.outside("main.tex", changed);
    await expect.poll(() => f.container.textContent).toContain("Someone rewrote this");
    return true;
  });
  await f.caretAfter("Second");
  await f.openPicker();
  await f.pickValue();
  await expect.element(page.getByText(moved)).toBeVisible();
  expect(f.texts.get("main.tex")).toBe(changed);
  expect(f.writes).toEqual([]);
});

/** Two chapters share their first paragraph. The second tells which one the paper shows. */
const chapters = {
  "main.tex": article("\\input{a}"),
  "a.tex": "The ratio was\n\nFrom A.\n",
  "b.tex": "The ratio was\n\nFrom B.\n",
};

it("does not leave a typing caret in another file with identical contents", async () => {
  const f = await open({ ...chapters, "b.tex": chapters["a.tex"] });
  await using _screen = f.resources;
  await f.caretAfter("The ratio was");
  const input = document.activeElement;
  expect(f.container.contains(input)).toBe(true);
  await f.outside("main.tex", article("\\input{b}"));
  await expect.poll(() => document.activeElement === input).toBe(false);
  await userEvent.keyboard("X");
  expect(f.writes).toEqual([]);
});

it.each([
  ["before the choice", "value"],
  ["during placement", "value"],
  ["while reading files", "value"],
  ["while reading files", "table"],
  ["while reading files", "table from title"],
  ["before the view refreshes", "value"],
] as const)("refuses the same paragraph in another file %s (%s)", async (when, choice) => {
  const title = choice === "table from title";
  const root = (chapter: string) =>
    article(
      (title ? "\\maketitle\n" : "") + `\\input{${chapter}}`,
      title ? "\\title{Study}\n" : "",
    );
  const f = await open({ ...chapters, "main.tex": root("a") });
  await using _screen = f.resources;
  const swap = async () => {
    await f.outside("main.tex", root("b"));
    await expect.poll(() => f.container.textContent).toContain("From B.");
  };
  f.place.mockImplementation(async () => {
    if (when === "during placement") await swap();
    return choice === "value" ? placedValue : placedTable;
  });
  f.prepare.mockImplementation(async () => {
    if (when === "while reading files") await swap();
    if (when === "before the view refreshes") f.behind("main.tex", root("b"));
    return true;
  });
  await f.caretAfter(title ? "Study" : "The ratio was");
  if (when === "during placement") await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
  await f.openPicker();
  if (when === "before the choice") await swap();
  if (choice === "value") await f.pickValue();
  else await page.getByRole("listitem").filter({ hasText: "table1.csv" }).click();
  await f.refused();
  if (when === "before the choice") expect(f.place).not.toHaveBeenCalled();
  expect(f.texts.get("a.tex")).toBe(chapters["a.tex"]);
  expect(f.texts.get("b.tex")).toBe(chapters["b.tex"]);
  expect(f.texts.get("main.tex")).toBe(root("b"));
});

it("keeps a backward selection through an unrelated change in the same chapter", async () => {
  const f = await open(chapters);
  await using _screen = f.resources;
  const updated = "The ratio was\n\nFrom A, revised.\n";
  f.prepare.mockImplementation(async () => {
    await f.outside("a.tex", updated);
    await expect.poll(() => f.container.textContent).toContain("revised");
    return true;
  });
  await f.caretAfter("The ratio was");
  await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}");
  await f.openPicker();
  await f.pickValue();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(f.writes).toEqual([["a.tex", "main.tex"]]);
  expect(f.texts.get("a.tex")).toBe(updated.replace("was", "\\resultFitHr{}"));
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  expect(f.texts.get("a.tex")).toBe(updated);
  expect(f.texts.get("main.tex")).toBe(chapters["main.tex"]);
});

it.each([false, true])(
  "retains the link destination while its chapter is current (swapped %s)",
  async (swap) => {
    const f = await open(chapters);
    await using _screen = f.resources;
    await f.caretAfter("The ratio was");
    await page.getByRole("button", { name: "Insert", exact: true }).click();
    await page.getByRole("menuitem", { name: /^References/u }).click();
    await page.getByRole("menuitem", { name: /^Link/u }).click();
    await page.getByLabelText("Link destination").fill("https://example.org");
    if (swap) {
      await f.outside("main.tex", article("\\input{b}"));
      await expect.poll(() => f.container.textContent).toContain("From B.");
    }
    await page.getByRole("button", { name: "Insert link", exact: true }).click();
    expect(f.writes).toEqual(swap ? [] : [["a.tex"]]);
    if (!swap) expect(f.texts.get("a.tex")).toContain("was\\url{https://example.org}");
  },
);

it.each(["", input + "\n"])(
  "keeps the next keystroke in the result cell with preamble %j",
  async (preamble) => {
    const table = String.raw`\begin{table}\caption{Patients}\begin{tabular}{lr}Drug & 41 \\ Arm & 12 \\\end{tabular}\end{table}`;
    const f = await open({ "main.tex": article(table, preamble) });
    await using _screen = f.resources;
    await f.caretAfter("Drug");
    await f.openPicker();
    await f.pickValue();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect.poll(() => f.container.textContent).toContain("0.72");
    await userEvent.keyboard("7");
    expect(f.texts.get("main.tex")).toBe(
      article(table.replace("Drug", "Drug \\resultFitHr{}7"), input + "\n"),
    );
  },
);

it.each([
  ["\\input{\\texdir/macros}\n" + input, values],
  ["\\input {./results/fit/values}", values.replace("resultFitHr", "resultOld")],
])("does not add a second input if %j has not provided the value yet", async (preamble, file) => {
  const main = article("First.\n\nSecond", preamble + "\n");
  const f = await open({ "main.tex": main, "results/fit/values.tex": file });
  await using _screen = f.resources;
  await f.caretAfter("Second");
  await f.openPicker();
  await f.pickValue();
  await expect.element(page.getByText(/could not be read yet/u)).toBeVisible();
  expect(f.texts.get("main.tex")).toBe(main);
  expect(f.writes).toEqual([]);
});

it("adds an active input when the old one is only a comment", async () => {
  const commented = "% " + input + "\n";
  const f = await open({ "main.tex": article("Ratio", commented) });
  await using _screen = f.resources;
  await f.caretAfter("Ratio");
  await f.openPicker();
  await f.pickValue();
  await expect
    .poll(() => f.texts.get("main.tex"))
    .toBe(article("Ratio \\resultFitHr{}", commented + input + "\n"));
});

it.each([false, true])(
  "a late placement leaves focus and the document alone after closing (reopened %s)",
  async (reopen) => {
    const before = article("First.");
    const f = await open({ "main.tex": before });
    await using _screen = f.resources;
    const other = document.createElement("textarea");
    other.setAttribute("aria-label", "Separate note");
    other.style.cssText = "position:fixed;right:0;bottom:0;z-index:9999";
    document.body.append(other);
    f.resources.defer(() => other.remove());
    const placing = Promise.withResolvers<ComputeResultsPlaceLatexResult>();
    f.place.mockReturnValue(placing.promise);
    await f.caretAfter("First.");
    await f.openPicker();
    await f.pickValue();
    if (reopen) await userEvent.keyboard("{Escape}");
    else await userEvent.click(other);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    if (reopen) await f.openPicker();
    else await userEvent.keyboard("hello ");
    await act(async () => placing.resolve(placedValue));
    await expect.poll(() => f.prepare.mock.calls.length).toBe(1);
    await act(async () => {});
    if (reopen) await expect.element(page.getByRole("dialog")).toBeVisible();
    else {
      await userEvent.keyboard("world");
      expect(other.value).toBe("hello world");
    }
    expect(f.texts.get("main.tex")).toBe(before);
  },
);

it("names the preamble line when the root cannot be edited", async () => {
  const before = article("First.");
  const f = await open({ "main.tex": before }, { canEditRoot: false });
  await using _screen = f.resources;
  f.place.mockResolvedValue(placedTable);
  await f.caretAfter("First.");
  await f.openPicker();
  await page.getByRole("listitem").filter({ hasText: "table1.csv" }).click();
  await expect.element(page.getByText(/\\usepackage\{booktabs\}/u)).toBeVisible();
  expect(f.texts.get("main.tex")).toBe(before);
});

it("offers no results outside a project", async () => {
  const f = await open({ "main.tex": article("First.") }, { project: false });
  await using _screen = f.resources;
  await page.getByRole("button", { name: "Insert", exact: true }).click();
  await expect.element(page.getByRole("menuitem", { name: /^Table/u }).first()).toBeVisible();
  expect(page.getByRole("menuitem", { name: /^Result/u }).elements()).toEqual([]);
});
