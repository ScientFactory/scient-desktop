import { afterEach, expect, it, vi } from "vite-plus/test";
import { observeSidebarRow } from "./sidebarRowVisibility";

afterEach(() => vi.unstubAllGlobals());

it("renders the full row when intersection observation is unavailable", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const notify = vi.fn();
  observeSidebarRow({} as Element, notify)();
  expect(notify).toHaveBeenCalledExactlyOnceWith(true);
});
