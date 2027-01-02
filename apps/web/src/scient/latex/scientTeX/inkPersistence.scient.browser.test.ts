import { expect, it } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { rangeFixture } from "../scientTeXRangeFixture";
import { createInkSession } from "./inkDocument";
import { createInkDrawerDraft } from "./inkDrawerDraft";
import { readInkPosition, rememberInkPosition } from "./inkReadingPosition";
import { readStoredRecovery, removeRecovery } from "./visualRecovery";

it("retains only the latest drawer proposal on exit, independent of another open editor", () => {
  const key = randomUUID();
  const changes: boolean[] = [];
  const first = createInkDrawerDraft((pending) => changes.push(pending));
  const other = createInkDrawerDraft(() => {});
  try {
    other.update(key, "before", "different proposal");
    first.update(key, "before", "first");
    expect(readStoredRecovery(key)?.text).toBe("first");
    first.update(key, "before", "second\r\n$y$");
    expect(first.leave()).toBe(true);
    expect(changes).toEqual([true, false]);
    other.clear();
    const saved = readStoredRecovery(key);
    expect(saved?.text).toBe("second\r\n$y$");
    expect(saved?.source).toBeNull();
    expect(removeRecovery(key, saved!)).toBe(true);
    expect(readStoredRecovery(key)).toBeNull();
  } finally {
    first.clear();
    other.clear();
    const saved = readStoredRecovery(key);
    if (saved) removeRecovery(key, saved);
  }
});

it("renames a pending draft, recreates a dismissed checkpoint, and clears it on reversion", () => {
  const key = randomUUID();
  const moved = randomUUID();
  const drawer = createInkDrawerDraft(() => {});
  try {
    drawer.update(key, "old", "new");
    drawer.update(key, "old", "last");
    drawer.rename(moved);
    expect(readStoredRecovery(key)).toBeNull();
    const shown = readStoredRecovery(moved);
    expect(shown?.text).toBe("last");
    expect(removeRecovery(moved, shown!)).toBe(true);
    expect(drawer.flush()).toBe(true);
    expect(readStoredRecovery(moved)?.text).toBe("last");
    drawer.update(moved, "old", "old");
    expect(drawer.pending()).toBe(false);
    expect(readStoredRecovery(moved)).toBeNull();
  } finally {
    drawer.clear();
  }
});

it("keeps reading coordinates per paper in unscaled units and ignores hidden surfaces", () => {
  const key = randomUUID();
  const scroll = document.createElement("div");
  const paper = document.createElement("div");
  scroll.style.cssText = "width:320px;height:240px;overflow:auto;direction:ltr";
  paper.style.cssText = "width:1800px;height:3500px";
  scroll.append(paper);
  document.body.append(scroll);
  try {
    scroll.scrollTop = 600;
    scroll.scrollLeft = 60;
    rememberInkPosition(key, scroll, 1.5, 1.5);
    expect(readInkPosition(randomUUID())).toBeNull();
    scroll.style.display = "none";
    rememberInkPosition(key, scroll, 1, "fit");
    expect(readInkPosition(key)).toEqual({ top: 400, left: 40, mode: 1.5 });
    scroll.style.display = "block";
    scroll.scrollTop = scroll.scrollLeft = 0;
    rememberInkPosition(key, scroll, 1, "fit");
    expect(readInkPosition(key)).toBeNull();
  } finally {
    scroll.remove();
    sessionStorage.removeItem("scient:ink:position:v1:" + key);
  }
});

it("undoes and redoes one drawer edit exactly and leaves structural changes to the host", () => {
  const f = rangeFixture("First.\r\n\r\nSecond $x$.");
  const before = f.read().editorSnapshot;
  const session = createInkSession(f.doc, before, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const edited = f.initial.replace("$x$", "$y$");
  expect(session.editBlockSource(1, "Second $y$.", before)).toBe(true);
  expect(f.read().document.source).toBe(edited);
  expect(session.editBlockSource(1, "Stale.", before)).toBe(false);
  expect(session.paper.history(false)).toBe(true);
  expect(f.read().document.source).toBe(f.initial);
  expect(session.paper.history(true)).toBe(true);
  expect(f.read().document.source).toBe(edited);
  expect(session.editBlockSource(1, "One.\r\n\r\nTwo.", session.current())).toBeUndefined();
  expect(f.writes).toHaveLength(3);
});
