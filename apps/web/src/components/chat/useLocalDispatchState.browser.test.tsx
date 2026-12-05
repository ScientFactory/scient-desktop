import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useLocalDispatchState } from "./useLocalDispatchState";

it("keeps dispatch state and late callbacks scoped to their environment and thread", async () => {
  let latest: ReturnType<typeof useLocalDispatchState> | undefined;
  function Owner({ threadKey }: { threadKey: string }) {
    const state = useLocalDispatchState({
      routeThreadKey: threadKey,
      environmentId: EnvironmentId.make(threadKey.split(":")[0] ?? "environment"),
      activeThread: undefined,
      activeLatestRun: null,
      latestUserMessageId: null,
      phase: "ready",
      activePendingApproval: null,
      activePendingUserInput: null,
      threadError: null,
    });
    useLayoutEffect(() => {
      latest = state;
    }, [state]);
    return null;
  }
  const read = () => {
    if (!latest) throw new Error("The local dispatch owner did not mount");
    return latest;
  };
  // Route identity is an explicit input; this owner does not consume router context.
  await using screen = await render(<Owner threadKey="environment-a:same-thread" />, {
    router: false,
  });
  const oldBegin = read().beginLocalDispatch;
  const oldReset = read().resetLocalDispatch;
  oldBegin();
  await vi.waitFor(() => expect(read().isSendBusy).toBe(true));

  await screen.rerender(<Owner threadKey="environment-b:same-thread" />);
  expect(read().isSendBusy).toBe(false);
  read().beginLocalDispatch({ preparingWorktree: true });
  await vi.waitFor(() => expect(read().isPreparingWorktree).toBe(true));

  oldReset();
  await screen.rerender(<Owner threadKey="environment-b:same-thread" />);
  expect(read().isSendBusy).toBe(true);
  expect(read().isPreparingWorktree).toBe(true);
  oldBegin();
  await screen.rerender(<Owner threadKey="environment-b:same-thread" />);
  expect(read().isSendBusy).toBe(true);
  expect(read().isPreparingWorktree).toBe(true);
});

const threadId = ThreadId.make("thread:shared");
const local = EnvironmentId.make("environment:local");
const remote = EnvironmentId.make("environment:remote");

function Harness(props: { readonly environmentId: EnvironmentId }) {
  const dispatch = useLocalDispatchState({
    environmentId: props.environmentId,
    routeThreadKey: scopedThreadKey(scopeThreadRef(props.environmentId, threadId)),
    activeThread: undefined,
    activeLatestRun: null,
    latestUserMessageId: null,
    phase: "ready",
    activePendingApproval: null,
    activePendingUserInput: null,
    threadError: null,
  });
  return (
    <button type="button" onClick={() => dispatch.beginLocalDispatch()}>
      {dispatch.isSendBusy ? "Sending" : "Idle"}
    </button>
  );
}

it.each([
  { to: local, busy: "Sending" },
  { to: remote, busy: "Idle" },
])("keeps a send only on its own environment's thread ($to)", async ({ to, busy }) => {
  await using screen = await render(<Harness environmentId={local} />);
  await page.getByRole("button", { name: "Idle" }).click();
  await expect.element(page.getByRole("button", { name: "Sending" })).toBeVisible();
  await screen.rerender(<Harness environmentId={to} />);
  await expect.element(page.getByRole("button", { name: busy })).toBeVisible();
});
