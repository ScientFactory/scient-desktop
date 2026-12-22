import type { NodeViewRendererProps } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";
import { expect, it, vi } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { createLayoutMarkers } from "./latexLayoutMarkers";
import { naturalTextLines } from "./latexNaturalMeasurement";
import { beginOpeningLines, decodeOpeningLines } from "./latexOpeningLines";
import { readVisualCache, saveVisualCache } from "./visualCacheStorage";
import paper from "./scient-latex.css?inline";
import panel from "./latexLocalSource.css?inline";

it("uses the same literal block height in both stylesheet arrival orders", () => {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  const raw = document.createElement("div");
  raw.className = "scient-latex-visual-raw";
  raw.dataset.readingLayout = "literal";
  const pre = document.createElement("pre");
  pre.textContent = "one line\n".repeat(50);
  raw.append(pre);
  root.append(style, raw);
  document.body.append(host);
  try {
    for (const css of [paper + panel, panel + paper]) {
      style.textContent = css;
      expect(getComputedStyle(pre).whiteSpace).toBe("pre-wrap");
      expect(getComputedStyle(pre).fontSize).toBe("12px");
      expect(pre.getBoundingClientRect().height).toBeCloseTo(115.2, 1);
    }
    raw.dataset.readingLayout = "abstract";
    expect(getComputedStyle(pre).whiteSpace).toBe("normal");
  } finally {
    host.remove();
  }
});

it("keeps inert markers selectable and releases their label readers on replacement", () => {
  // These inert nodes only use the tagged template overload of GT.
  const translate = (text: string) =>
    (() => text) as unknown as Parameters<typeof createLayoutMarkers>[0];
  const markers = createLayoutMarkers(translate("Printed rule"));
  const node = {
    type: { name: "latexRichPreview" },
    attrs: { kind: "rule" },
    eq: (other: unknown) => other === node,
  };
  const props = {
    node,
    view: { dom: document.createElement("div") },
  } as unknown as NodeViewRendererProps;
  const view = markers.view(props)!;
  const marker = (view.dom as HTMLElement).firstElementChild as HTMLElement;
  expect(marker.className).toBe("scient-latex-content-rule");
  expect(marker.contentEditable).toBe("false");
  expect(view.update!(props.node, [], props.innerDecorations)).toBe(true);
  expect(
    view.update!({ ...node } as unknown as typeof props.node, [], props.innerDecorations),
  ).toBe(false);
  markers.translate(translate("localized"));
  expect(marker.ariaLabel).toBe("localized");
  view.destroy!();
  markers.translate(translate("changed after removal"));
  expect(marker.ariaLabel).toBe("localized");
  node.attrs.kind = "table";
  expect(markers.view(props)).toBeNull();
});

it("rejects malformed, unordered and oversized persisted line lists", () => {
  const decode = (row: unknown) =>
    decodeOpeningLines(new TextEncoder().encode(JSON.stringify([row])));
  expect(decode([-1, [0, 4, 12]]).get(-1)).toEqual([0, 4, 12]);
  for (const row of [
    [1, [0, 0]],
    [1, [0, 2, 1]],
    [1, [1, 2]],
    ["key", [0, 3]],
    [2, [0, 2.5]],
    [3, Array.from({ length: 129 }, (_, i) => i)],
  ])
    expect(decode(row).size).toBe(0);
  expect(decodeOpeningLines(new Uint8Array(300000)).size).toBe(0);
});

it("reopens a bounded hint record and isolates it from document snapshots", async () => {
  const database = "lines-test-" + randomUUID();
  const open = indexedDB.open.bind(indexedDB);
  const spy = vi
    .spyOn(indexedDB, "open")
    .mockImplementation((_name, version) => open(database, version));
  const host = document.createElement("div");
  host.style.cssText =
    "position:absolute;top:0;width:20ch;font:16px/20px monospace;word-break:break-all";
  document.body.append(host);
  const source = "g".repeat(200);
  const text = document.createTextNode(source);
  host.append(text);
  try {
    const view = {} as EditorView;
    const session = beginOpeningLines(view, "scope", source);
    const first = naturalTextLines(text, document.createRange(), view);
    session.stop();
    await session.save();
    const loaded = performance.getEntriesByName("scienttex:lines-loaded").length;
    const next = beginOpeningLines(view, "scope", source);
    await vi.waitFor(() =>
      expect(performance.getEntriesByName("scienttex:lines-loaded").length).toBeGreaterThan(loaded),
    );
    host.style.width = "16ch";
    expect(naturalTextLines(text, document.createRange(), view).length).toBeGreaterThan(
      first.length,
    );
    next.stop();
    const bytes = new Uint8Array([1, 2]);
    await saveVisualCache(database, "exact", bytes);
    expect(await readVisualCache(database, "different", 2, Infinity)).toBeNull();
    expect(await readVisualCache(database, "exact", 1, Infinity)).toBeNull();
    expect(await readVisualCache(database, "exact", 2, Infinity)).toEqual(bytes);
  } finally {
    host.remove();
    spy.mockRestore();
    indexedDB.deleteDatabase(database);
  }
});
