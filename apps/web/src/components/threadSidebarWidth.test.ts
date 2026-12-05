import { describe, expect, it } from "vite-plus/test";

import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
} from "./threadSidebarWidth";

function renderedWidth(sidebarWidth: number, viewportWidth: number): number {
  const minimumWidth = resolveThreadSidebarMinimumWidth(0, 16);
  return clampThreadSidebarWidth(
    sidebarWidth,
    minimumWidth,
    resolveThreadSidebarMaximumWidth(viewportWidth, minimumWidth),
  );
}

describe("thread sidebar width", () => {
  it("restores the stored width when the viewport widens after a narrow startup", () => {
    const sidebarWidth = resolveInitialThreadSidebarWidth(350);
    expect(renderedWidth(sidebarWidth, 840)).toBe(resolveThreadSidebarMinimumWidth(0, 16));
    expect(renderedWidth(sidebarWidth, 1638)).toBe(350);
  });

  it("restores the default width when the viewport widens after a narrow startup", () => {
    const sidebarWidth = resolveInitialThreadSidebarWidth(null);
    expect(renderedWidth(sidebarWidth, 840)).toBe(resolveThreadSidebarMinimumWidth(0, 16));
    expect(renderedWidth(sidebarWidth, 1638)).toBe(256);
  });

  it("keeps room for rem-sized content at a larger interface font", () => {
    // SCIENT-FORK: Scient's minimum is 13.5rem (titlebar inset plus wordmark).
    expect(resolveThreadSidebarMinimumWidth(222, 20)).toBe(270);
    expect(resolveThreadSidebarMinimumWidth(222, 12)).toBe(222);
  });
});
