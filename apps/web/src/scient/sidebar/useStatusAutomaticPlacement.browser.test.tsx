import "../../index.css";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { useUiStateStore } from "../../uiStateStore";
import { AutomaticThreadPlacementSettings } from "../sections/AutomaticThreadPlacementSettings";
import { useAutomaticPlacementPreference } from "../sections/automaticPlacementPreference";
import { useStatusAutomaticPlacement } from "./useStatusAutomaticPlacement";

const mocks = vi.hoisted(() => ({ frozenKey: "" as string | null, atom: {} }));
vi.mock("../sections/loadedEnvironments", () => ({
  frozenPlacementEnvironmentsKeyAtom: mocks.atom,
}));
vi.mock("@effect/atom-react", async (original) => {
  const actual = await original<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: Parameters<typeof actual.useAtomValue>[0]) =>
      atom === mocks.atom ? mocks.frozenKey : actual.useAtomValue(atom),
  };
});

type Input = Parameters<typeof useStatusAutomaticPlacement>[0];
const now = "2026-10-25T12:00:00.000Z";
const local = EnvironmentId.make("local");
const thread = (id: string, attention = false) =>
  makeThreadFixture({
    id: ThreadId.make(id),
    environmentId: local,
    title: id,
    activeOrderKey: id === "x" ? "d" : id === "a" ? "m" : "t",
    hasPendingApprovals: attention,
  });
function Probe({ input }: { input: Input }) {
  const placement = useStatusAutomaticPlacement(input);
  return (
    <>
      <ol>
        {placement.activeThreads.map((thread) => (
          <li key={thread.id}>{thread.title}</li>
        ))}
      </ol>
      <AutomaticThreadPlacementSettings />
    </>
  );
}

function setup() {
  const stack = new DisposableStack();
  const storage = new Map<string, string>();
  stack.use(
    stubGlobal("localStorage", {
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    }),
  );
  const preference = useAutomaticPlacementPreference.getState().enabled;
  const visits = useUiStateStore.getState().threadLastVisitedAtById;
  stack.defer(() => {
    useAutomaticPlacementPreference.setState({ enabled: preference });
    useUiStateStore.setState({ threadLastVisitedAtById: visits });
  });
  useAutomaticPlacementPreference.setState({ enabled: true });
  useUiStateStore.setState({ threadLastVisitedAtById: {} });
  mocks.frozenKey = "";
  const threads = [thread("x"), thread("a", true), thread("b", true)];
  const input: Input = {
    threads,
    activeThreads: threads,
    serverConfigs: new Map<EnvironmentId, EnvironmentServerConfig>(),
    openKey: null,
    now,
    visible: true,
    workingShelfEnabled: false,
    interacting: false,
    optimisticOrder: null,
  };
  return {
    input,
    ui: (input: Input) => <Probe input={input} />,
    [Symbol.dispose]: () => stack.dispose(),
  };
}

const order = (container: HTMLElement) =>
  [...container.querySelectorAll("li")].map((row) => row.textContent);

it("uses the real settings switch to reveal manual order and preserves off across a remount", async () => {
  using fixture = setup();
  await using screen = await render(fixture.ui(fixture.input));
  expect(order(screen.container)).toEqual(["a", "b", "x"]);
  const toggle = screen.getByRole("switch", { name: "Keep active threads near the top" });
  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  expect(order(screen.container)).toEqual(["x", "a", "b"]);
  await screen.unmount();
  await using remount = await render(fixture.ui(fixture.input));
  expect(order(remount.container)).toEqual(["x", "a", "b"]);
  await remount
    .getByRole("button", { name: "Reset automatic thread placement to default" })
    .click();
  expect(order(remount.container)).toEqual(["a", "b", "x"]);
});

const at = (hour: number) => `2026-10-25T${String(hour).padStart(2, "0")}:00:00.000Z`;
/** Created in list order, newest first, and last active at `active`. */
const idle = (id: string, created: number, active: number) =>
  makeThreadFixture({
    id: ThreadId.make(id),
    environmentId: local,
    title: id,
    createdAt: at(created),
    latestUserMessageAt: at(active),
  });

it("starts from last activity when no position is remembered", async () => {
  using fixture = setup();
  const threads = [idle("new", 5, 5), idle("mid", 4, 4), idle("old", 1, 9)];
  await using screen = await render(
    fixture.ui({ ...fixture.input, threads, activeThreads: threads }),
  );
  expect(order(screen.container)).toEqual(["old", "new", "mid"]);
});

it("lifts a thread that ran and was read while the other view was showing", async () => {
  using fixture = setup();
  const before = [idle("new", 5, 5), idle("mid", 4, 4), idle("old", 1, 1)];
  const input = { ...fixture.input, threads: before, activeThreads: before };
  await using screen = await render(fixture.ui(input));
  expect(order(screen.container)).toEqual(["new", "mid", "old"]);
  const after = [before[0]!, before[1]!, idle("old", 1, 9)];
  const hidden = { ...input, threads: after, activeThreads: after, visible: false };
  await screen.rerender(fixture.ui(hidden));
  await screen.rerender(fixture.ui({ ...hidden, visible: true }));
  expect(order(screen.container)).toEqual(["old", "new", "mid"]);
});
