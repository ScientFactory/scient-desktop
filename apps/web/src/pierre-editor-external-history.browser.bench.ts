import { expect, it } from "vite-plus/test";
import { attach, insert } from "./pierreEditorTestkit";

it("applies overlapping outside edits to paired Source at 512 KiB", async ({ bench }) => {
  using cleanup = new DisposableStack();
  const line = "a".repeat(79) + "\n";
  const contents = line.repeat(Math.ceil((512 * 1024) / line.length));
  const view = await attach(contents, { externalHistory: true });
  cleanup.defer(() => view.detach());
  const { editor } = view;
  insert(editor, 0, 0, "L");
  const local = "L" + contents;
  const outside = "Z" + contents.slice(1, line.length) + "new\n" + contents.slice(line.length);
  const forward = [
    { start: 0, end: 2, text: "Z" },
    { start: line.length + 1, end: line.length + 1, text: "new\n" },
  ];
  const reverse = [
    { start: 0, end: 1, text: "La" },
    { start: line.length, end: line.length + 4, text: "" },
  ];
  let atLocal = true;
  const result = await bench("prepare and apply 512 KiB", { async: false }, () => {
    const commit = atLocal
      ? editor.prepareExternalEdits(local, forward)
      : editor.prepareExternalEdits(outside, reverse);
    if (!commit) throw new Error("Paired Source declined an exact update.");
    commit();
    atLocal = !atLocal;
  }).run({ iterations: 12, warmup: false, time: 0 });
  expect(editor.getText()).toBe(local);
  expect(result.latency.max).toBeLessThan(500);
});
