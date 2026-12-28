import "~/index.css";
import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ContextType } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { TimelinePendingApprovalRow } from "../../components/chat/TimelinePendingApprovalRow";
import { TimelineRowCtx } from "../../components/chat/timelineRowContext";

const opener = vi.hoisted(() => ({
  open: vi.fn(async (_url: string) => {}),
  environments: [] as Array<unknown>,
}));
vi.mock("../../browser/useOpenInSystemBrowser", () => ({
  useOpenInSystemBrowser: (environmentId: unknown) => {
    opener.environments.push(environmentId);
    return opener.open;
  },
}));

const environmentId = EnvironmentId.make("remote-env");

const renderCard = (url: string) =>
  render(
    <TimelineRowCtx
      value={
        {
          respondingRequestIds: [],
          canOperateThread: true,
          onRespondToApproval: vi.fn(),
          activeThreadEnvironmentId: environmentId,
        } as unknown as ContextType<typeof TimelineRowCtx>
      }
    >
      <TimelinePendingApprovalRow
        approval={{
          requestId: RuntimeRequestId.make("sign-in"),
          requestKind: "mcp-elicitation",
          createdAt: "2026-12-07T00:00:00.000Z",
          detail: "Sign in to CRM.",
          url,
          responseCapability: "live",
        }}
      />
    </TimelineRowCtx>,
  );

describe("URL-mode MCP elicitation card", () => {
  it("shows the link's host and opens it through the thread's environment", async () => {
    const url = "http://localhost:4321/authorize?state=1";
    await using screen = await renderCard(url);
    await expect.element(screen.getByText("localhost:4321", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(url, { exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Open link" }).click();
    expect(opener.open).toHaveBeenCalledWith(url);
    expect(new Set(opener.environments)).toEqual(new Set([environmentId]));
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd", "http://example.com/authorize"])(
    "shows no link and no way to open %s",
    async (url) => {
      await using screen = await renderCard(url);
      await expect.element(screen.getByText("Sign in to CRM.")).toBeVisible();
      await expect.element(screen.getByText(url)).not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Open link" }))
        .not.toBeInTheDocument();
    },
  );
});
