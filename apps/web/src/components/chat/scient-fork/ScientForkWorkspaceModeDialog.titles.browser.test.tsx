import "../../../index.css";
import { act, render } from "../../../../test/render";
import { type ComponentProps } from "react";

import { expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  type OrchestrationV2ArchivedShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import { makeThreadFixture } from "../../../test-fixtures";

const discovery = vi.hoisted(() => ({
  active: [] as readonly OrchestrationV2ThreadShell[],
  archived: [] as readonly {
    environmentId: EnvironmentId;
    snapshot: OrchestrationV2ArchivedShellSnapshot;
  }[],
  archiveReads: vi.fn(),
}));
vi.mock("../../../state/entities", () => ({
  useEnvironmentThreadShells: (environmentId: EnvironmentId | null) => {
    return environmentId === null ? [] : discovery.active;
  },
}));
vi.mock("../../../lib/archivedThreadsState", () => ({
  useArchivedThreadSnapshots: (environmentIds: readonly EnvironmentId[]) => {
    discovery.archiveReads(environmentIds);
    return { snapshots: discovery.archived, error: null, isLoading: false, refresh: vi.fn() };
  },
}));
vi.mock("../../ui/toast", () => ({ toastManager: { add: vi.fn() } }));

import { ScientForkDialog } from "./ScientForkWorkspaceModeDialog";

const environmentId = EnvironmentId.make("fork-title-environment");
const otherEnvironment = EnvironmentId.make("other-fork-title-environment");
const originId = ThreadId.make("fork-title-origin");
const projectId = ProjectId.make("fork-title-project");

const confirm = vi.fn();
const baseShell = makeThreadFixture().source;

function shell(id: string, title: string, overrides: Partial<OrchestrationV2ThreadShell> = {}) {
  return {
    ...baseShell,
    id: ThreadId.make(id),
    projectId,
    title,
    ...overrides,
  } satisfies OrchestrationV2ThreadShell;
}
const original = shell(originId, "Study");
function child(title = "Study (2)") {
  return shell("fork-title-child", title, {
    lineage: { rootThreadId: originId, parentThreadId: originId, relationshipToParent: "fork" },
    forkLineage: { originThreadId: originId, baselineAssistantMessageId: null },
  });
}
function archive(threads: readonly OrchestrationV2ThreadShell[], env = environmentId) {
  return {
    environmentId: env,
    snapshot: { schemaVersion: 2, snapshotSequence: 1, projects: [], threads },
  };
}
function titleInput() {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Thread title"]');
  if (input === null) throw new Error("Mounted title input is missing");
  return input;
}
function dialog(origin = original, props: Partial<ComponentProps<typeof ScientForkDialog>> = {}) {
  return (
    <ScientForkDialog
      origin={presentThreadShell(environmentId, origin)}
      open
      disabled={false}
      source="this-response"
      titleOverrideSupported
      worktreeAvailability={{ available: true }}
      onOpenChange={vi.fn()}
      onConfirm={confirm}
      {...props}
    />
  );
}

function renderDialog(...args: Parameters<typeof dialog>) {
  // Title discovery uses the supplied shell and archive, independent of routing.
  return render(dialog(...args), { router: false });
}

async function editTitle(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  if (setter === undefined) throw new Error("Native input value setter is missing");
  await act(() => {
    setter.call(titleInput(), value);
    titleInput().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit() {
  const form = document.querySelector("form");
  if (form === null) throw new Error("Mounted fork form is missing");
  await act(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

function setup() {
  discovery.active = [original];
  discovery.archived = [];
  discovery.archiveReads.mockClear();
  confirm.mockReset();
}

it("uses the real presented caller's source lineage to number a fork of a fork", async () => {
  setup();

  const fork = child();
  discovery.active = [original, fork];
  const presented = presentThreadShell(environmentId, fork);
  expect("forkLineage" in presented).toBe(false);
  expect(presented.source.forkLineage?.originThreadId).toBe(originId);
  await using _screen = await renderDialog(fork);
  expect(titleInput().value).toBe("Study (3)");
  await submit();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    { workspaceMode: "local", displayTitle: "Study (3)" },
    expect.any(Function),
    expect.any(Function),
  );
});

it("reserves archived sibling titles from the same origin project and environment", async () => {
  setup();

  discovery.active = [original, child()];
  discovery.archived = [
    archive([shell("archived-grandchild", "Study (3)", { archivedAt: baseShell.createdAt })]),
  ];
  await using _screen = await renderDialog();
  expect(titleInput().value).toBe("Study (4)");
  expect(discovery.archiveReads).toHaveBeenLastCalledWith([environmentId]);
});

it("does not revive stale wrapper lineage when source lineage is null", async () => {
  setup();
  const fork = child();
  discovery.active = [original, fork];
  const presented = presentThreadShell(environmentId, { ...fork, forkLineage: null });
  await using _screen = await renderDialog(fork, {
    origin: { ...presented, forkLineage: fork.forkLineage },
  });
  expect(titleInput().value).toBe("Study (2) (2)");
});

it("uses an archived unsuffixed witness but excludes other projects and environments", async () => {
  setup();

  const fork = child();
  discovery.active = [fork];
  discovery.archived = [
    archive([
      original,
      shell("foreign-project", "Study (3)", { projectId: ProjectId.make("foreign-project") }),
    ]),
    archive([shell("foreign-environment", "Study (3)")], otherEnvironment),
  ];
  await using _screen = await renderDialog(fork);
  expect(titleInput().value).toBe("Study (3)");
});

// Numbering rules per title shape are covered in packages/shared/src/scientForkTitle.test.ts.
it("preserves authored numeric titles without a matching base witness", async () => {
  setup();
  const title = "Renamed research (2)";
  const fork = child(title);
  discovery.active = [original, fork];
  await using _screen = await renderDialog(fork);
  expect(titleInput().value).toBe(`${title} (2)`);
});

it("updates an untouched proposal after archived data arrives without submitting an override", async () => {
  setup();

  discovery.active = [original, child()];
  await using screen = await renderDialog();
  expect(titleInput().value).toBe("Study (3)");
  discovery.archived = [archive([shell("archived-grandchild", "Study (3)")])];
  await screen.rerender(dialog());
  expect(titleInput().value).toBe("Study (4)");
  await submit();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    { workspaceMode: "local", displayTitle: "Study (4)" },
    expect.any(Function),
    expect.any(Function),
  );
});

it("retains an authored title when archived siblings arrive and submits the explicit override", async () => {
  setup();

  await using screen = await renderDialog();
  await editTitle("My chosen research (2024)");
  expect(titleInput().value).toBe("My chosen research (2024)");
  discovery.archived = [archive([shell("new-sibling", "Study (2)")])];
  await screen.rerender(dialog());
  expect(titleInput().value).toBe("My chosen research (2024)");
  await submit();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    {
      workspaceMode: "local",
      titleOverride: "My chosen research (2024)",
      displayTitle: "My chosen research (2024)",
    },
    expect.any(Function),
    expect.any(Function),
  );
});

it("keeps the accepted retry title locked through late sibling updates", async () => {
  setup();

  const props = {
    locked: true,
    retryTitle: "Accepted custom fork",
    retryWorkspaceMode: "local" as const,
  };
  await using screen = await renderDialog(original, props);
  discovery.archived = [archive([shell("new-sibling", "Study (2)")])];
  await screen.rerender(dialog(original, props));
  expect(titleInput().value).toBe("Accepted custom fork");
  expect(titleInput().disabled).toBe(true);
});
