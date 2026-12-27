import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { LatexReferenceDialog, LatexReferenceDialogView } from "./LatexReferenceDialog";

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
  for (const repeated of ["lost", "twice"]) {
    await userEvent.fill(field, repeated);
    await expect.element(manual).toBeDisabled();
    await expect.element(page.getByText("Check for missing or duplicate keys.")).toBeVisible();
    await userEvent.keyboard("{Enter}");
  }
  expect(onVisit).not.toHaveBeenCalled();
  expect(onInsert).not.toHaveBeenCalled();
  // Keys LaTeX accepts are taken as typed.
  await userEvent.fill(field, "sec:later&more");
  await userEvent.keyboard("{Enter}");
  expect(onInsert).toHaveBeenCalledWith("ref", "sec:later&more");
});
