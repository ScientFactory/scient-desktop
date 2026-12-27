import { mSource } from "gt-react";
import "../../index.css";

import {
  ComputeResultRevisionId,
  type ComputeResultSummary,
} from "@t3tools/contracts/scientComputeResults";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { computeEnvironment } from "~/state/compute";
import { ScientMarkdownEditorView } from "../markdownEditor/prosemirror/view";
import { MarkdownResults } from "./MarkdownResults";
import { ResultPicker } from "./ResultPicker";

vi.mock("~/hooks/useActiveProjectTarget", () => ({ useActiveProjectTarget: () => null }));
vi.mock("~/assets/assetUrls", async (original) => ({
  ...(await original<typeof import("~/assets/assetUrls")>()),
  useAssetUrlState: () => ({
    _tag: "Success",
    url:
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><path d="M0 200L320 0" stroke="blue"/></svg>',
      ),
  }),
}));

const commands = vi.hoisted(() => ({
  resolve: vi.fn(),
  list: vi.fn(),
  unused: vi.fn(),
}));

vi.mock("~/state/compute", async (original) => {
  const actual = await original<typeof import("~/state/compute")>();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const history = Atom.make(
    AsyncResult.success({
      revisions: [
        {
          revision: "r000000000002",
          finishedAt: "2026-11-23T09:00:00Z",
          parameters: [{ name: "threshold", value: "0.7", source: "override" }],
        },
        {
          revision: "r000000000001",
          finishedAt: "2026-11-23T08:00:00Z",
          parameters: [{ name: "threshold", value: "0.5", source: "override" }],
        },
      ],
    }),
  );
  const snapshot = (revision: string) => ({
    revision,
    scriptPath: "threshold.py",
    language: "Python",
    finishedAt: "2026-11-23T08:00:00Z",
    inputTracking: "observed",
    inputs: [],
    inputsTruncated: false,
    runtime: { executable: null, version: null },
    causes: [],
  });
  const compare = (from: string, to: string, swapped: boolean) =>
    Atom.make(
      AsyncResult.success({
        from: snapshot(from),
        to: snapshot(to),
        codeChanged: false,
        parameters: [],
        inputs: [
          {
            path: "data/predictions.csv",
            change: "same",
            evidence: {
              from: { origin: "observed", changedDuringRun: false },
              to: { origin: "both", changedDuringRun: false },
            },
          },
        ],
        runtime: { changed: false, from: snapshot(from).runtime, to: snapshot(to).runtime },
        environment: [],
        outputs: [
          { name: "confusion.csv", kind: "table", change: "changed" },
          { name: "roc.svg", kind: "figure", change: "changed" },
        ],
        values: [
          {
            output: "metrics.json",
            pointer: "/recall",
            from: swapped ? "0.6" : "0.8",
            to: swapped ? "0.8" : "0.6",
            delta: swapped ? 0.2 : -0.2,
          },
          { output: "metrics.json", pointer: "/n", from: "10", to: "10", delta: 0 },
        ],
        valuesTruncated: false,
      }),
    );
  const comparison = compare("r000000000001", "r000000000002", false);
  const reversed = compare("r000000000002", "r000000000001", true);
  const preview = Atom.make(
    AsyncResult.success({
      _tag: "table",
      rows: [
        ["actual", "predicted_positive", "predicted_negative", "prediction_coverage", "annotation"],
        ["positive", "3", "2", "0.75", "one"],
        ["negative", "1", "4", "0.80", "two"],
      ],
      columns: [
        { name: "actual", type: "text", label: "text" },
        { name: "predicted_positive", type: "integer", label: "int" },
        { name: "predicted_negative", type: "integer", label: "int" },
        { name: "prediction_coverage", type: "number", label: "float" },
        { name: "annotation", type: "text", label: "text" },
      ],
    }),
  );
  const figure = Atom.make(
    AsyncResult.success({
      _tag: "figure",
      path: "/project/roc.svg",
      mediaType: "image/svg+xml",
    }),
  );
  return {
    ...actual,
    computeEnvironment: {
      ...actual.computeEnvironment,
      resultsHistory: () => history,
      resultsCompare: ({ input }: { input: { from: string } }) =>
        input.from === "r000000000001" ? comparison : reversed,
      resultsPreview: ({ input }: { input: { output: string } }) =>
        input.output === "roc.svg" ? figure : preview,
      resultsRerun: { ...actual.computeEnvironment.resultsRerun, permissionAtom: () => allowed },
      resultsExport: { ...actual.computeEnvironment.resultsExport, permissionAtom: () => allowed },
      resultsVerify: { ...actual.computeEnvironment.resultsVerify, permissionAtom: () => allowed },
    },
  };
});

vi.mock("~/state/use-atom-command", async (original) => ({
  ...(await original<typeof import("~/state/use-atom-command")>()),
  useAtomCommand: (command: unknown) =>
    command === computeEnvironment.resultsResolve
      ? commands.resolve
      : command === computeEnvironment.resultsList
        ? commands.list
        : commands.unused,
}));

describe("mixed runs in a Markdown paper", () => {
  it("previews and updates one run while preserving the other sensitivity variants", async () => {
    const old = ComputeResultRevisionId.make("r000000000001");
    const middle = ComputeResultRevisionId.make("r000000000002");
    const latest = ComputeResultRevisionId.make("r000000000003");
    const summary = (revision: ComputeResultRevisionId): ComputeResultSummary => ({
      revision,
      scriptPath: "threshold.py",
      language: "Python",
      finishedAt: "2026-11-23T00:00:00Z",
      inputTracking: "observed",
      inputs: [],
      inputsTruncated: false,
      runtime: { executable: null, version: null },
      parameters: [
        {
          name: "threshold",
          value: revision === old ? "0.3" : revision === middle ? "0.5" : "0.7",
          source: "override",
        },
      ],
      causes: [],
    });
    commands.resolve.mockImplementation(
      async ({ input }: { input: { references: { revision: ComputeResultRevisionId }[] } }) => ({
        _tag: "Success",
        value: {
          resolutions: input.references.map(({ revision }) => ({
            _tag: "resolved",
            summary: summary(revision),
            value: revision === latest ? "0.800" : "0.600",
            figure: false,
            newer:
              revision === latest
                ? null
                : { summary: summary(latest), value: "0.800", figure: false },
          })),
        },
      }),
    );
    const source =
      [
        `Recall [0.600](scient-result:${old}/values.json#/recall).`,
        `Precision [0.600](scient-result:${middle}/values.json#/precision).`,
        `Specificity [0.800](scient-result:${latest}/values.json#/specificity).`,
      ].join("\n\n") + "\n";
    const onUserSourceChange = vi.fn();
    const controller = new ScientMarkdownEditorView({
      messages: () => mSource,
      source,
      revision: "before",
      mode: "write",
      ariaLabel: "Markdown paper",
      onUserSourceChange,
    });
    await using screen = await render(
      <MarkdownResults
        controller={controller}
        environmentId={EnvironmentId.make("fixture")}
        cwd="/project"
        documentPath="paper.md"
        register={() => () => {}}
      />,
      { router: false },
    );
    const host = document.createElement("div");
    screen.container.append(host);
    await act(() => {
      controller.mount(host);
    });
    try {
      const notice = page.getByText("This paper uses results from 3 runs of threshold.py", {
        exact: true,
      });
      await expect.element(notice).toBeVisible();
      expect(notice.elements()).toHaveLength(1);
      await expect.element(page.getByText(/threshold = 0.3/)).toBeVisible();
      await expect.element(page.getByText(/threshold = 0.5/)).toBeVisible();
      await expect.element(page.getByText(/threshold = 0.7/).last()).toBeVisible();
      expect(
        page.getByRole("button", { name: "Update links from this run" }).elements(),
      ).toHaveLength(0);
      await page.getByText("Review changes for this run", { exact: true }).first().click();
      await expect
        .element(page.getByText("/recall · 0.600 → 0.800", { exact: true }))
        .toBeVisible();
      await page.getByRole("button", { name: "Update links from this run" }).click();
      await expect
        .element(page.getByText("This paper uses results from 2 runs of threshold.py"))
        .toBeVisible();
      expect(onUserSourceChange).toHaveBeenCalledOnce();
      expect(onUserSourceChange.mock.calls[0]?.[0]).toBe(
        source.replace(old, latest).replace("Recall [0.600]", "Recall [0.800]"),
      );
      expect(controller.resultReferences().map(({ revision }) => revision)).toEqual([
        latest,
        middle,
        latest,
      ]);
      await page.getByRole("button", { name: "These differ on purpose" }).click();
      await expect
        .element(page.getByText("This paper uses results from 2 runs of threshold.py"))
        .not.toBeInTheDocument();
      expect(
        localStorage.getItem(
          "scient-markdown-intentional-results:" +
            JSON.stringify(["fixture", "/project", "paper.md", "threshold.py", [middle, latest]]),
        ),
      ).toBe("intentional");
      expect(onUserSourceChange).toHaveBeenCalledOnce();
    } finally {
      controller.destroy();
    }
  });

  it.each([false, true])(
    "offers intentional dismissal only for different input bytes (%s)",
    async (differentInputs) => {
      const old = ComputeResultRevisionId.make("r000000000001");
      const latest = ComputeResultRevisionId.make("r000000000002");
      const documentPath = differentInputs ? "changed-inputs.md" : "same-setup.md";
      const storageKey =
        "scient-markdown-intentional-results:" +
        JSON.stringify(["fixture", "/project", documentPath, "threshold.py", [old, latest]]);
      // An older UI could have stored this for two runs with the same setup.
      if (!differentInputs) localStorage.setItem(storageKey, "intentional");
      const summary = (revision: ComputeResultRevisionId): ComputeResultSummary => ({
        revision,
        scriptPath: "threshold.py",
        language: "Python",
        finishedAt: revision === old ? "2026-11-23T08:00:00Z" : "2026-11-23T09:00:00Z",
        inputTracking: "observed",
        inputs: ["data/predictions.csv"],
        inputsTruncated: false,
        inputFingerprint: (differentInputs && revision === latest ? "b" : "a").repeat(64),
        runtime: { executable: null, version: null },
        parameters: [{ name: "threshold", value: "0.5", source: "override" }],
        causes: [],
      });
      commands.resolve.mockImplementation(
        async ({ input }: { input: { references: { revision: ComputeResultRevisionId }[] } }) => ({
          _tag: "Success",
          value: {
            resolutions: input.references.map(({ revision }) => ({
              _tag: "resolved",
              summary: summary(revision),
              value: revision === latest ? "0.800" : "0.600",
              figure: false,
              newer:
                revision === latest
                  ? null
                  : { summary: summary(latest), value: "0.800", figure: false },
            })),
          },
        }),
      );
      const controller = new ScientMarkdownEditorView({
        messages: () => mSource,
        source: `Recall [0.600](scient-result:${old}/values.json#/recall).\n\nPrecision [0.800](scient-result:${latest}/values.json#/precision).\n`,
        revision: "before",
        mode: "write",
        ariaLabel: "Markdown paper",
        onUserSourceChange: vi.fn(),
      });
      await using screen = await render(
        <MarkdownResults
          controller={controller}
          environmentId={EnvironmentId.make("fixture")}
          cwd="/project"
          documentPath={documentPath}
          register={() => () => {}}
        />,
        { router: false },
      );
      const host = document.createElement("div");
      screen.container.append(host);
      await act(() => controller.mount(host));
      try {
        await expect
          .element(page.getByText("This paper uses results from 2 runs of threshold.py"))
          .toBeVisible();
        const dismiss = page.getByRole("button", { name: "These differ on purpose" });
        if (differentInputs) {
          await expect.element(dismiss).toBeVisible();
        } else {
          await expect.element(dismiss).not.toBeInTheDocument();
          await page.getByText("Review changes for this run").click();
          await expect
            .element(page.getByText("/recall · 0.600 → 0.800", { exact: true }))
            .toBeVisible();
          await page.getByRole("button", { name: "Update links from this run" }).click();
          expect(controller.resultReferences().map(({ revision }) => revision)).toEqual([
            latest,
            latest,
          ]);
        }
      } finally {
        controller.destroy();
        localStorage.removeItem(storageKey);
      }
    },
  );
});

it("inserts the chosen older revision with its own recorded value", async () => {
  const old = ComputeResultRevisionId.make("r000000000001");
  const newest = ComputeResultRevisionId.make("r000000000002");
  commands.list.mockImplementation(async ({ input }: { input: { revision?: string } }) => {
    const revision = input.revision === old ? old : newest;
    return {
      _tag: "Success",
      value: {
        scripts: [
          {
            latest: {
              revision,
              scriptPath: "threshold.py",
              language: "Python",
              finishedAt: "2026-11-23T08:00:00Z",
              inputTracking: "observed",
              inputs: [],
              inputsTruncated: false,
              runtime: { executable: null, version: null },
              causes: [],
            },
            values: [
              {
                output: "metrics.json",
                pointer: "/recall",
                value: revision === old ? "0.8" : "0.6",
              },
            ],
            revisions: 2,
            figures: [],
          },
        ],
      },
    };
  });
  const onPick = vi.fn(async () => null);
  await using _screen = await render(
    <ResultPicker
      cwd="/project"
      environmentId={EnvironmentId.make("fixture")}
      figures={() => true}
      tables={() => true}
      onPick={onPick}
      onClose={() => {}}
    />,
    { router: false },
  );
  await expect.element(page.getByText("0.6", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Choose revision…" }).click();
  await page.getByRole("combobox", { name: "Saved revision" }).click();
  await page.getByRole("option", { name: /threshold = 0.5/ }).click();
  await page.getByText("0.8", { exact: true }).click();
  expect(onPick).toHaveBeenCalledWith(
    expect.objectContaining({
      script: expect.objectContaining({ latest: expect.objectContaining({ revision: old }) }),
      value: expect.objectContaining({ value: "0.8" }),
    }),
  );
});
