import { describe, expect, it } from "vite-plus/test";

import { createBrowserVisibleTime } from "./browserVisibleTime";

describe("createBrowserVisibleTime", () => {
  it("sums each site's on-screen time, host only, and starts again after reporting", () => {
    const tracker = createBrowserVisibleTime();
    tracker.update(false, "https://scholar.example.org/search?q=private", 0);
    // Shown at 1 s, hidden at 4 s: three seconds on the first site.
    tracker.update(true, "https://scholar.example.org/search?q=private", 1_000);
    tracker.update(false, "https://scholar.example.org/search?q=private", 4_000);
    // Shown again, then the tab moves to another site while on screen.
    tracker.update(true, "https://scholar.example.org/next", 10_000);
    tracker.update(true, "https://journals.example.org/article/private", 12_000);
    tracker.update(true, "http://localhost:5173/", 72_000);
    expect(tracker.end(73_000)).toEqual([
      { site: "journals.example.org", visibleMs: 60_000 },
      { site: "scholar.example.org", visibleMs: 5_000 },
      { site: "local", visibleMs: 1_000 },
    ]);
    expect(tracker.end(80_000)).toEqual([]);
  });

  it("reports at most the 16 sites shown longest", () => {
    const tracker = createBrowserVisibleTime();
    let now = 0;
    for (let index = 1; index <= 20; index += 1) {
      tracker.update(true, `https://site${index}.example.org/`, now);
      now += index * 1_000;
    }
    const views = tracker.end(now);
    expect(views).toHaveLength(16);
    expect(views[0]).toEqual({ site: "site20.example.org", visibleMs: 20_000 });
    expect(views.at(-1)).toEqual({ site: "site5.example.org", visibleMs: 5_000 });
  });
});
