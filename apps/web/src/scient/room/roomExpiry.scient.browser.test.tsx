import "~/index.css";

import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { RoomParticipantId, ThreadRoomId, type ThreadRoom } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// Load the chat route before the test's clock starts.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { readThreadProjection } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../../test/render";
import { advanceTestClock } from "../../../test/testClock";
import { useRoomDirectStore } from "./roomDirectStore";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const startsAt = "2099-06-15T10:00:15.000Z";
const expiresAt = "2099-06-15T10:00:20.000Z";
const room: ThreadRoom = {
  id: ThreadRoomId.make("expiry-room"),
  host: "env.scient.test",
  createdAt: startsAt,
  participants: [
    {
      id: RoomParticipantId.make("ann"),
      name: "Ann",
      role: "discuss",
      invitedAt: startsAt,
      joinedAt: startsAt,
      expiresAt,
    },
  ],
};
const editor = page.getByTestId("composer-editor");
const roomSend = page.getByRole("button", { name: "Send to room" });
const agentSend = page.getByRole("button", { name: "Submit message" });

async function openThread(name: string) {
  await page.viewport(1280, 800);
  const history = threadWithHistory(name, 1);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, history.id);
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([history], { acceptCommands: true }));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${history.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(`Answer 0 for ${name}.`)).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("Review the assay");
  await expect.element(agentSend).toBeEnabled();
  const resources = stack.move();
  return { threadRef, [Symbol.asyncDispose]: () => resources.disposeAsync() };
}

async function joinRoom(app: Awaited<ReturnType<typeof openThread>>) {
  const thread = readThreadProjection(app.threadRef)!.projection.thread;
  await act(() =>
    emitThreadEvent(thread.id, {
      type: "thread.metadata-updated",
      payload: { ...thread, room },
    }),
  );
  await expect.element(roomSend).toBeEnabled();
}

it("switches the send button at the last participant's expiry within the minute", async ({
  signal,
}) => {
  using clock = new DisposableStack();
  await using app = await openThread("exact-expiry");
  clock.use(fakeTimers({ now: Date.parse(startsAt) }));
  await joinRoom(app);
  await advanceTestClock(signal, 4_999);
  expect(roomSend.all()).toHaveLength(1);
  await advanceTestClock(signal, 1);
  expect(agentSend.all()).toHaveLength(1);
  expect(editor.element()).toHaveTextContent("Review the assay");
});

it.each(["room", "agent"] as const)(
  "keeps a draft when the displayed %s recipient changes before the click",
  async (recipient) => {
    await using app = await openThread(`stale-${recipient}`);
    using now = vi.spyOn(Date, "now");
    await joinRoom(app);
    const key = scopedThreadKey(app.threadRef);
    const direct = useRoomDirectStore.getState().setDirect;
    if (recipient === "agent") await act(() => direct(key, true));
    const button = (recipient === "room" ? roomSend : agentSend).element() as HTMLButtonElement;
    await act(() => {
      // The label is still on screen when the clock jumps or the direct setting changes.
      if (recipient === "room") now.mockReturnValue(Date.parse(expiresAt));
      else direct(key, false);
      button.click();
    });
    const sends = () =>
      dispatchedCommands().filter(
        (command) =>
          command.type === "message.dispatch" ||
          (command.type === "thread.room" && command.action.type === "post"),
      );
    const nextButton = recipient === "room" ? agentSend : roomSend;
    await vi.waitFor(() => expect(nextButton.all().length + sends().length).toBeGreaterThan(0));
    expect(sends().map((command) => command.type)).toEqual([]);
    expect(editor.element()).toHaveTextContent("Review the assay");
    await nextButton.click();
    await vi.waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]?.type).toBe(recipient === "room" ? "message.dispatch" : "thread.room");
  },
);
