import { render as renderUi } from "../../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import type { PreviewableServer } from "./useDiscoveredLocalServers";

const mocks = vi.hoisted(() => ({ servers: [] as PreviewableServer[] }));

vi.mock(import("./useDiscoveredLocalServers"), async (original) => ({
  ...(await original()),
  useDiscoveredLocalServers: () => mocks.servers,
}));
vi.mock(import("./PreviewFaviconIcon"), () => ({
  PreviewFaviconIcon: () => <span data-favicon-icon />,
}));

import { PreviewEmptyState } from "./PreviewEmptyState";

const environmentId = EnvironmentId.make("env-1");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };

function server(port: number, threadId?: ThreadId): PreviewableServer {
  return {
    host: "localhost",
    port,
    url: `http://localhost:${port}`,
    requestedUrl: `http://localhost:${port}`,
    processName: "node",
    pid: 1,
    terminal: threadId ? { threadId, terminalId: "terminal-1" } : null,
    source: "scanner",
  } as PreviewableServer;
}

describe("PreviewEmptyState", () => {
  // SCIENT-FORK:START — a server owned by the current thread is a project preview.
  it("shows a server owned by the current thread as a project preview", async () => {
    mocks.servers = [server(5173, ThreadId.make("thread-current"))];
    await using screen = await renderUi(
      <PreviewEmptyState
        openDisabled={false}
        threadRef={threadRef}
        environmentId={environmentId}
        threadId="thread-current"
        environmentHttpBaseUrl="http://localhost:3773"
        recentEntries={[]}
        onRemoveRecent={() => undefined}
        onOpenUrl={() => undefined}
      />,
    );
    const html = screen.container.innerHTML;
    expect(html).toContain("Local previews");
    expect(html).toContain("node");
    expect(html).toContain("data-favicon-icon");
    expect(html).not.toContain("Find another local server");
  });
  // SCIENT-FORK:END
});
