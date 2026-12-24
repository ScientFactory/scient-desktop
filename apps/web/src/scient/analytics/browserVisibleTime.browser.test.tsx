import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useBrowserVisibleTime } from "./browserVisibleTime";
import { scientAnalyticsProductContext } from "./client";

const transport = vi.hoisted(() => ({
  connection: {},
  status: vi.fn(async () => ({
    available: true,
    consent: "product",
    collectionContext: "context",
  })),
  record: vi.fn(async (_input: unknown) => undefined),
  snapshot: {
    tabId: "tab",
    navStatus: { _tag: "Success", url: "https://scholar.example.org/search?q=private" },
  } as unknown as PreviewSessionSnapshot,
}));
vi.mock("~/previewStateStore", () => ({
  useThreadPreviewState: () => ({ sessions: { tab: transport.snapshot } }),
}));
vi.mock("../../lib/runtime", () => ({
  runtime: { runPromise: (operation: Promise<unknown>) => operation },
}));
vi.mock("../../state/environments", () => ({ usePrimaryEnvironmentId: () => "env" }));
vi.mock("../../state/session", () => ({
  usePreparedConnection: () => {
    throw new Error("not used");
  },
  readPreparedConnection: () => transport.connection,
}));
vi.mock("@t3tools/client-runtime/state/scient-analytics", () => ({
  getEnvironmentScientAnalyticsStatus: () => transport.status(),
  recordEnvironmentScientAnalyticsEvent: (input: unknown) => transport.record(input),
}));

const threadRef = {
  environmentId: "env" as EnvironmentId,
  threadId: "thread",
} as unknown as ScopedThreadRef;

function Probe({ shown }: { shown: boolean }) {
  useBrowserVisibleTime(threadRef, "tab", shown);
  return null;
}

const viewed = (visibleMs: number) => ({
  prepared: transport.connection,
  event: {
    name: "browser.site.viewed",
    properties: {
      owner: "user",
      runtime: "desktop",
      profile: "main",
      site: "scholar.example.org",
      visibleMs,
    },
    collectionContext: "context",
  },
});

/** A fresh connection whose consent status the gate has already read, as the app root does. */
async function connect() {
  transport.connection = {};
  transport.status.mockClear();
  transport.record.mockClear();
  await act(async () => {
    scientAnalyticsProductContext(threadRef.environmentId);
  });
}

it("reports a stretch when the tab leaves the screen and again when its view goes away", async () => {
  using _timers = fakeTimers({ now: 1_000 });
  await connect();
  await using screen = await render(<Probe shown />, { router: false });
  vi.setSystemTime(6_000);
  await screen.rerender(<Probe shown={false} />);
  expect(transport.record.mock.calls).toEqual([[viewed(5_000)]]);
  await screen.rerender(<Probe shown />);
  vi.setSystemTime(9_000);
  await act(() => screen.unmount());
  expect(transport.record.mock.calls).toEqual([[viewed(5_000)], [viewed(3_000)]]);
});

it("keeps a stretch longer than the consent status cache across the status refresh it triggers", async () => {
  using _timers = fakeTimers({ now: 1_000 });
  await connect();
  await using screen = await render(<Probe shown />, { router: false });
  vi.setSystemTime(96_000);
  await screen.rerender(<Probe shown={false} />);
  expect(transport.status).toHaveBeenCalledTimes(2);
  expect(transport.record.mock.calls).toEqual([[viewed(95_000)]]);
});
