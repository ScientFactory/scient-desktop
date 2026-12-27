import { expect, it, vi } from "vite-plus/test";
import type { Editor } from "@pierre/diffs/edit";
import { revealFileEditorSelection } from "./fileEditorSourceReveal";

it("refuses stale source or an unattached editor", () => {
  const editor = { getFile: () => undefined, getText: () => "changed", setViewState: vi.fn() };
  expect(
    revealFileEditorSelection(editor as unknown as Editor<"file", unknown, undefined>, {
      source: "old",
      from: 0,
      to: 3,
      requestId: 1,
    }),
  ).toBe(false);
  expect(editor.setViewState).not.toHaveBeenCalled();
});
