import "../../index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { PaperQueueBand } from "./PaperRequests";

const { list, queue } = vi.hoisted(() => ({
  list: vi.fn(),
  queue: {
    root: "synthetic",
    waiting: 0,
    saved: 0,
    failed: 2,
    paused: [],
    requests: [{ kind: "check", site: "example.org", profileId: "main", tabId: "live", count: 2 }],
  },
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => "synthetic",
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
}));
vi.mock("./useSignIn", () => ({ useSignIn: () => vi.fn() }));
vi.mock("./useAccounts", () => ({
  useAccounts: () => ({
    data: { accounts: [], paperQueues: [queue], accountsProtocol: 2 },
    canWrite: true,
  }),
  useAccountCommand: () => list,
}));

it("can recover the paper names when the first Activity read fails", async () => {
  list.mockResolvedValueOnce({ ok: false }).mockResolvedValue({
    ok: true,
    value: [
      ...["First article", "Second article"].map((title) => ({
        itemId: title,
        title,
        state: "needs-you",
        needed: queue.requests[0],
      })),
      ...["First failure", "Second failure", "Old failure"].map((title) => ({
        itemId: title,
        title,
        state: "no-access",
        dismissed: title === "Old failure",
      })),
    ],
  });
  await using _screen = await render(
    <PaperQueueBand
      environmentId={EnvironmentId.make("synthetic")}
      threadId={ThreadId.make("synthetic-thread")}
      root={queue.root}
    />,
  );
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect.element(page.getByText("First failure")).toBeVisible();
  await expect.element(page.getByText("Second failure")).toBeVisible();
  await expect.element(page.getByText("Old failure")).not.toBeInTheDocument();
  await page.getByText("2 papers waiting").click();
  await expect.element(page.getByText("First article")).toBeVisible();
  await expect.element(page.getByText("Second article")).toBeVisible();
  expect(page.getByRole("button", { name: "Verify" }).elements()).toHaveLength(1);
});
