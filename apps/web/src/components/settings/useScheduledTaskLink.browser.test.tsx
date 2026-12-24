import { render } from "../../../test/render";

import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { useScheduledTaskLink } from "./useScheduledTaskLink";

// regression: a382619321 fix(settings): follow deep links without resetting page state
it("waits for tasks, opens changed or re-entered links, and ignores refreshed data", async () => {
  const opened = vi.fn();
  const a = ScheduledTaskId.make("task-a");
  const b = ScheduledTaskId.make("task-b");
  function Probe({
    target,
    available,
    environmentId,
  }: {
    target?: ScheduledTaskId;
    available?: ScheduledTaskId;
    environmentId?: EnvironmentId;
  }) {
    useScheduledTaskLink(target, available, () => opened(target), environmentId);
    return null;
  }
  // Route changes arrive through the probe's props.
  await using screen = await render(<Probe target={a} />, { router: false });
  expect(opened).not.toHaveBeenCalled();
  await screen.rerender(<Probe target={a} available={a} />);
  expect(opened).toHaveBeenCalledExactlyOnceWith(a);
  await screen.rerender(<Probe target={a} available={a} />);
  expect(opened).toHaveBeenCalledTimes(1);
  await screen.rerender(<Probe target={b} available={a} />);
  expect(opened).toHaveBeenCalledTimes(1);
  await screen.rerender(<Probe target={a} available={a} />);
  expect(opened).toHaveBeenCalledTimes(2);
  await screen.rerender(<Probe target={b} available={b} />);
  expect(opened).toHaveBeenLastCalledWith(b);
  await screen.rerender(<Probe />);
  await screen.rerender(<Probe target={b} available={b} />);
  expect(opened).toHaveBeenCalledTimes(4);
  await screen.rerender(
    <Probe target={b} available={b} environmentId={EnvironmentId.make("remote")} />,
  );
  expect(opened).toHaveBeenCalledTimes(5);
});
