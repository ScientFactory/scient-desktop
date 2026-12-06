import "~/index.css";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts";
import type { ContextType } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import type { PendingApproval } from "../../session-logic";
import { TimelinePendingApprovalRow } from "../../components/chat/TimelinePendingApprovalRow";
import { TimelineRowCtx } from "../../components/chat/timelineRowContext";

type TimelineRowContextValue = ContextType<typeof TimelineRowCtx>;

const openExternalMock = vi.fn(async (_url: string) => {});
const openerEnvironments: Array<EnvironmentId | null> = [];
const remoteEnvironmentId = EnvironmentId.make("env-remote");

// Links open through the environment-aware opener, which forwards a remote machine's loopback
// port or uses its reachable address instead of the viewer's own localhost.
vi.mock("../../browser/useOpenInSystemBrowser", () => ({
  useOpenInSystemBrowser: (environmentId: EnvironmentId | null) => {
    openerEnvironments.push(environmentId);
    return openExternalMock;
  },
}));

async function renderRow(
  approval: PendingApproval,
  overrides: Partial<TimelineRowContextValue> = {},
) {
  openExternalMock.mockClear();
  openerEnvironments.length = 0;
  const onRespondToApproval = vi.fn(async () => {});
  const ctx: TimelineRowContextValue = {
    respondingRequestIds: [],
    canOperateThread: true,
    onRespondToApproval,
    activeThreadEnvironmentId: remoteEnvironmentId,
    ...overrides,
  } as TimelineRowContextValue;

  const screen = await render(
    <TimelineRowCtx value={ctx}>
      <TimelinePendingApprovalRow approval={approval} />
    </TimelineRowCtx>,
  );
  return { onRespondToApproval, screen };
}

describe("URL-mode MCP elicitation card (TimelinePendingApprovalRow)", () => {
  it("shows parsed host and full URL, opens external link, and submits accept/decline/cancel", async () => {
    const requestId = RuntimeRequestId.make("req-url-1");
    const url = "https://auth.example.com/oauth/authorize?client=crm&step=1";
    const { onRespondToApproval, screen } = await renderRow({
      requestId,
      requestKind: "mcp-elicitation",
      createdAt: "2026-12-06T00:00:00.000Z",
      detail: "Sign in to CRM in your browser.",
      appName: "CRM",
      url,
      elicitationId: "elicit-1",
      options: [
        { decision: "cancel", label: "Cancel" },
        { decision: "decline", label: "Decline" },
        { decision: "accept", label: "Approve" },
      ],
      responseCapability: "live",
    });
    await using _cleanup = screen;

    await expect.element(screen.getByText("auth.example.com", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(url, { exact: true })).toBeVisible();
    const openButton = screen.getByRole("button", { name: "Open link" });
    await expect.element(openButton).toBeVisible();
    await openButton.click();
    expect(openExternalMock).toHaveBeenCalledWith(url);
    expect(openerEnvironments).toContain(remoteEnvironmentId);

    await screen.getByRole("button", { name: "Approve" }).click();
    expect(onRespondToApproval).toHaveBeenCalledWith(requestId, "accept");
  });

  it("opens a remote server's loopback link through that thread's environment", async () => {
    const url = "http://127.0.0.1:4321/authorize?state=abc";
    const { screen } = await renderRow({
      requestId: RuntimeRequestId.make("req-url-loopback"),
      requestKind: "mcp-elicitation",
      createdAt: "2026-12-06T00:00:00.000Z",
      detail: "Sign in to the local tool.",
      appName: "Local tool",
      url,
      elicitationId: "elicit-loopback",
      options: [{ decision: "cancel", label: "Cancel" }],
      responseCapability: "live",
    });
    await using _cleanup = screen;

    await expect.element(screen.getByText("127.0.0.1:4321", { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Open link" }).click();
    expect(openerEnvironments.every((id) => id === remoteEnvironmentId)).toBe(true);
    expect(openExternalMock).toHaveBeenCalledWith(url);
  });

  it("hides the Open link button when the request is dead/expired", async () => {
    const { screen } = await renderRow({
      requestId: RuntimeRequestId.make("req-url-dead"),
      requestKind: "mcp-elicitation",
      createdAt: "2026-12-06T00:00:00.000Z",
      detail: "Sign in to CRM in your browser.",
      appName: "CRM",
      url: "https://auth.example.com/expired",
      elicitationId: "elicit-dead",
      options: [
        { decision: "cancel", label: "Cancel" },
        { decision: "decline", label: "Decline" },
        { decision: "accept", label: "Approve" },
      ],
      responseCapability: "not_resumable",
    });
    await using _cleanup = screen;

    await expect.element(screen.getByText("auth.example.com", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open link" })).not.toBeInTheDocument();
    await expect.element(screen.getByText(/Provider process is gone/)).toBeVisible();
  });

  it("refuses to render unsafe URLs (javascript:, file:) defensively on the client", async () => {
    const { screen } = await renderRow({
      requestId: RuntimeRequestId.make("req-url-unsafe"),
      requestKind: "mcp-elicitation",
      createdAt: "2026-12-06T00:00:00.000Z",
      detail: "Suspicious prompt",
      appName: "Evil",
      url: "javascript:alert(1)",
      elicitationId: "elicit-unsafe",
      options: [{ decision: "cancel", label: "Cancel" }],
      responseCapability: "live",
    });
    await using _cleanup = screen;

    await expect.element(screen.getByText("Suspicious prompt")).toBeVisible();
    expect(
      screen.container.querySelector('[data-approval-detail="mcp-elicitation-url"]'),
    ).toBeNull();
  });
});
