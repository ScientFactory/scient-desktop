import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { createStore, useStore } from "zustand";

type Render = {
  key: string;
  stem: string;
  number: number;
  status: "rendering" | "ready" | "failed";
};
type Activity = {
  renders: readonly Render[];
  target?: Render;
};
const empty: Activity = { renders: [] };
const activity = createStore<Record<string, Activity>>(() => ({}));
export function usePodcastActivity(ref: ScopedThreadRef | null) {
  const key = ref ? scopedThreadKey(ref) : "";
  return useStore(activity, (rows) => rows[key] ?? empty);
}
function update(ref: ScopedThreadRef, change: (row: Activity) => Activity) {
  const key = scopedThreadKey(ref);
  activity.setState((rows) => {
    const next = change(rows[key] ?? empty);
    if (!next.renders.length && !next.target) {
      const remaining = { ...rows };
      delete remaining[key];
      return remaining;
    }
    return { ...rows, [key]: next };
  }, true);
}
export function hasPendingPodcastResult(ref: ScopedThreadRef, key: string) {
  return (
    activity.getState()[scopedThreadKey(ref)]?.renders.some((item) => item.key === key) ?? false
  );
}
export function reportPodcastRender(ref: ScopedThreadRef, render: Render) {
  update(ref, (row) => ({
    ...row,
    renders: [...row.renders.filter((item) => item.key !== render.key), render],
  }));
}
export function openPodcastRender(ref: ScopedThreadRef, render: Render) {
  update(ref, (row) => ({ ...row, target: render }));
}
export function clearPodcastRenderTarget(ref: ScopedThreadRef) {
  if (activity.getState()[scopedThreadKey(ref)]?.target) {
    update(ref, ({ renders }) => ({ renders }));
  }
}
export function viewedPodcastRender(ref: ScopedThreadRef, stem: string) {
  update(ref, (row) => ({
    ...row,
    renders: row.renders.filter((item) => item.stem !== stem || item.status === "rendering"),
  }));
}
export function forgetPodcastRender(ref: ScopedThreadRef, stem: string) {
  update(ref, (row) => ({
    renders: row.renders.filter((item) => item.stem !== stem),
    ...(row.target && row.target.stem !== stem ? { target: row.target } : {}),
  }));
}
