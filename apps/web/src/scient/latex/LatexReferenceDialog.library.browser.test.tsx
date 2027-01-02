import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientSourcesOverviewResult } from "@t3tools/contracts/scientSources";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { LatexReferenceDialog, LatexReferenceDialogView } from "./scientTeX/ReferencePicker";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));

vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

function overview(): ScientSourcesOverviewResult {
  return {
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [
      {
        sourceId: "source_a",
        revision: 1,
        citationKey: "lovelace1843notes",
        type: "article",
        title: "Notes on the analytical engine",
        creators: [
          { creatorType: "author", givenName: "Ada", familyName: "Lovelace", literalName: null },
        ],
        issuedYear: 1843,
        identifiers: [],
        containerTitle: null,
        url: null,
        externalReferences: [],
        attachments: [],
        importedAt: "2026-08-13T00:00:00.000Z",
      },
    ],
  };
}

function setup() {
  mocks.readScientSources.mockReset();
  mocks.readScientSources.mockResolvedValue(overview());
}

describe("LaTeX citation dialog", () => {
  it("lists Library sources and inserts the chosen key", async () => {
    setup();
    const onInsert = vi.fn();
    const dialog = (
      <LatexReferenceDialog
        open
        onOpenChange={() => undefined}
        mode="citation"
        source={"\\documentclass{article}\n\\begin{document}\n\\end{document}\n"}
        environmentId={"environment-1" as EnvironmentId}
        cwd="/project"
        relativePath="main.tex"
        onInsert={onInsert}
      />
    );
    await using screen = await render(dialog);

    await expect.element(page.getByText("Notes on the analytical engine")).toBeVisible();
    expect(mocks.readScientSources).toHaveBeenCalledWith("environment-1", "/project");
    await userEvent.click(page.getByText("Notes on the analytical engine"));
    await expect
      .element(page.getByText("Add \\bibliography{references} to this document", { exact: false }))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Insert citation" }));
    await screen.rerender(
      <LatexReferenceDialog
        open={false}
        onOpenChange={() => undefined}
        mode="citation"
        source=""
        environmentId={"environment-1" as EnvironmentId}
        cwd="/project"
        relativePath="main.tex"
        onInsert={onInsert}
      />,
    );
    await vi.waitFor(() => expect(onInsert).toHaveBeenCalledWith("cite", "lovelace1843notes"));
  });
});

it("invalidates changed results and refuses duplicate candidates and cancellation", async () => {
  const onInsert = vi.fn(),
    onCopyEntries = vi.fn(),
    onCancel = vi.fn();
  const first = { sourceId: "mock", label: "Test 2040", citationKey: "key", title: "Fixture" };
  const other = { ...first, sourceId: "other" };
  const make = (rows: (typeof first)[]) => (
    <LatexReferenceDialogView
      library={rows}
      open
      mode="citation"
      source="body"
      onOpenChange={() => undefined}
      onCancel={onCancel}
      onInsert={onInsert}
      onCopyEntries={onCopyEntries}
    />
  );
  await using screen = await render(make([first]));
  await userEvent.click(page.getByText("Fixture", { exact: true }));
  await screen.rerender(make([other]));
  const insert = page.getByRole("button", { name: "Insert citation", exact: true });
  await expect.element(insert).toBeDisabled();
  await screen.rerender(make([first, other]));
  await expect
    .element(page.getByRole("button", { name: /Fixture.*Duplicate key/ }).first())
    .toBeVisible();
  await expect.element(page.getByRole("button", { name: /Fixture/ }).first()).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onCancel).toHaveBeenCalled());
  expect(onInsert).not.toHaveBeenCalled();
  expect(onCopyEntries).not.toHaveBeenCalled();
});

it("exposes missing targets, refuses a duplicate label and takes one not written yet", async () => {
  const onInsert = vi.fn(),
    onVisit = vi.fn();
  const label = { key: "lost", title: "Figure 1", detail: "Sample", command: "ref" as const };
  await using _screen = await render(
    <LatexReferenceDialog
      open
      mode="reference"
      source={String.raw`One\label{twice} and two\label{twice}`}
      onOpenChange={() => undefined}
      onInsert={onInsert}
      targets={[label, label]}
      onVisit={onVisit}
      unresolved={["lost", "absent"]}
    />,
  );
  await expect.element(page.getByText(/Missing or ambiguous targets/)).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Figure 1/ }).first()).toBeDisabled();
  const manual = page.getByRole("button", { name: "Insert", exact: true });
  const field = document.querySelector<HTMLInputElement>(".scient-writing-reference-key input")!;
  // The document's own repeated label is no target, and is not one still to be written.
  for (const repeated of ["lost", "twice", "f}{n", "a,b", "a^^41"]) {
    await userEvent.fill(field, repeated);
    await expect.element(manual).toBeDisabled();
    await expect.element(page.getByText("Check for missing or duplicate keys.")).toBeVisible();
    await userEvent.keyboard("{Enter}");
  }
  expect(onVisit).not.toHaveBeenCalled();
  expect(onInsert).not.toHaveBeenCalled();
  // Keys LaTeX accepts are taken as typed.
  await userEvent.fill(field, "sec:later&more");
  await expect.element(manual).toBeEnabled();
  await userEvent.fill(field, "pair{a,b}");
  await userEvent.keyboard("{Enter}");
  expect(onInsert).toHaveBeenCalledWith("ref", "pair{a,b}");
});
