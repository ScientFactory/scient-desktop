import type { EnvironmentId, PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render } from "../../../test/render";
import { useBrowserVisibleTime } from "./browserVisibleTime";

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  snapshot: {
    tabId: "tab",
    navStatus: { _tag: "Success", url: "https://scholar.example.org/search?q=private" },
  } as unknown as PreviewSessionSnapshot,
}));
vi.mock("~/previewStateStore", () => ({
  useThreadPreviewState: () => ({ sessions: { tab: mocks.snapshot } }),
}));
vi.mock("~/state/session", () => ({ readPreparedConnection: () => null }));
vi.mock("./client", () => ({ recordScientAnalytics: mocks.record }));

const threadRef = {
  environmentId: "env" as EnvironmentId,
  threadId: "thread",
} as unknown as ScopedThreadRef;

function Probe({ shown }: { shown: boolean }) {
  useBrowserVisibleTime(threadRef, "tab", shown);
  return null;
}

it("reports a stretch when the tab leaves the screen and again when its view goes away", async () => {
  mocks.record.mockClear();
  using _timers = fakeTimers({ now: 1_000 });
  await using screen = await render(<Probe shown />, { router: false });
  vi.setSystemTime(6_000);
  await screen.rerender(<Probe shown={false} />);
  expect(mocks.record.mock.calls).toEqual([
    [
      null,
      {
        name: "browser.site.viewed",
        properties: {
          owner: "user",
          runtime: "desktop",
          profile: "main",
          site: "scholar.example.org",
          visibleMs: 5_000,
        },
      },
    ],
  ]);
  await screen.rerender(<Probe shown />);
  vi.setSystemTime(9_000);
  await screen.unmount();
  expect(mocks.record).toHaveBeenCalledTimes(2);
  expect(mocks.record.mock.calls[1]?.[1]).toMatchObject({
    properties: { site: "scholar.example.org", visibleMs: 3_000 },
  });
});
