import "../../index.css";

import {
  ComputeExecutionId,
  ComputeSessionGeneration,
  ComputeSessionId,
  EnvironmentId,
  ThreadId,
  type ComputeExecutionRecord,
  type ComputeSessionRecord,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";

import { computeEnvironment } from "~/state/compute";
import { ComputeToolActivity } from "./ComputeToolActivity";
import { ComputeProjectHistory } from "./ComputeProjectHistory";
import { cancelComputeQuoteReveal, requestComputeQuoteReveal } from "./computeQuoteReveal";
import { ComputeResultsFeed } from "./ComputeResultsFeed";

const mocks = vi.hoisted(() => ({ cancel: vi.fn(), query: vi.fn() }));
vi.mock("~/state/use-atom-command", () => ({ useAtomCommand: () => mocks.cancel }));
vi.mock(import("~/state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: mocks.query,
}));

const environmentId = EnvironmentId.make("compute-history");
const threadRef = { environmentId, threadId: ThreadId.make("researcher-chat") };
const sessionId = ComputeSessionId.make("agent-session");
const generation = ComputeSessionGeneration.make(1);
const executionId = ComputeExecutionId.make("active-run");
const session = { sessionId, generation, label: "Python" } as ComputeSessionRecord;
const cwd = "/project";

function renderHistory(entries: Parameters<typeof ComputeResultsFeed>[0]["entries"]) {
  return render(
    <ComputeResultsFeed
      environmentId={environmentId}
      cwd={cwd}
      threadRef={threadRef}
      entries={entries}
      events={null}
      rehydrationToken={null}
      includeSourcePath
      projectHistory
      runtimeInspection={null}
      dependencyRecoveryFor={() => undefined}
      followRequest={null}
      empty={null}
    />,
  );
}

const execution: ComputeExecutionRecord = {
  request: {
    executionId,
    sessionId,
    generation,
    code: "while True: pass",
    codeHash: "a".repeat(64),
    source: { _tag: "console" },
    actor: { _tag: "agent", threadId: ThreadId.make("agent-chat") },
    submittedAt: "2026-11-23T01:00:00.000Z",
    environmentFingerprint: null,
  },
  result: {
    executionId,
    status: "running",
    outcome: null,
    startedAt: null,
    finishedAt: null,
    queuePosition: null,
    diagnostics: [],
    outputCount: 0,
    imageCount: 0,
    outputBytes: 0,
    truncated: false,
    failureReason: null,
  },
};

it("stops a collapsed history run and allows an unresolved quote to be collapsed", async () => {
  const stopRequest = Promise.withResolvers<{ _tag: "Success" }>();
  mocks.cancel.mockReset().mockReturnValue(stopRequest.promise);
  mocks.query.mockReset().mockReturnValue({ data: null, error: null, isPending: true });
  await using _screen = await renderHistory([
    { kind: "run", key: executionId, session, execution },
  ]);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(cancelComputeQuoteReveal);
  const row = page.getByRole("button", { name: /while True: pass/ });
  await expect.element(row).toHaveAttribute("aria-expanded", "false");
  const stop = page.getByRole("button", { name: "Stop run" });
  await stop.click();
  await expect.element(stop).toBeDisabled();
  await act(() => stopRequest.resolve({ _tag: "Success" }));
  expect(mocks.cancel).toHaveBeenCalledWith({
    environmentId,
    input: { cwd, sessionId, executionId, expectedGeneration: generation },
  });

  await act(async () =>
    requestComputeQuoteReveal({
      ...threadRef,
      kind: "compute",
      version: 1,
      cwd,
      place: { _tag: "run", sessionId, executionId, path: null },
      text: "while True: pass",
      start: 0,
      end: 16,
      prefix: "",
      suffix: "",
    }),
  );
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
  await row.click();
  await expect.element(row).toHaveAttribute("aria-expanded", "false");
});

it("keeps Run All progress steady between cells and settles before the next history read", async () => {
  const liveCell = (
    index: number,
    status: NonNullable<ComputeExecutionRecord["result"]>["status"],
  ): ComputeExecutionRecord => {
    const id = index === 0 ? executionId : ComputeExecutionId.make(`cell-${index}`);
    return {
      request: {
        ...execution.request,
        executionId: id,
        source: {
          _tag: "document",
          origin: "cell",
          path: "analysis.ipynb",
          bufferState: "saved",
          revision: null,
          range: null,
          cell: `cell-${index}`,
          notebookBatch: { id: executionId, mode: "all", index, count: 200 },
        },
      },
      result: {
        ...execution.result!,
        executionId: id,
        status,
        startedAt: status === "succeeded" ? execution.request.submittedAt : null,
      },
    };
  };
  const historyData = {
    runs: [
      {
        session,
        execution: liveCell(0, "queued"),
        notebookBatch: { id: executionId, mode: "all", count: 200, status: "queued" },
      },
    ],
    fileRuns: [],
    next: null,
  };
  let eventsData = {
    sessions: new Map([[sessionId, session]]),
    executions: new Map<string, Map<string, ComputeExecutionRecord>>(),
  };
  const historyAtom = computeEnvironment.runHistory({
    environmentId,
    input: { cwd, limit: 30, filter: "" },
  });
  const eventsAtom = computeEnvironment.events({ environmentId, input: { cwd } });
  const refresh = vi.fn();
  mocks.query.mockReset().mockImplementation((atom) => ({
    data: atom === historyAtom ? historyData : atom === eventsAtom ? eventsData : null,
    refresh,
    error: null,
    isPending: false,
  }));
  const view = () => <ComputeProjectHistory cwd={cwd} threadRef={threadRef} />;
  await using screen = await render(view());
  const row = screen.getByRole("button", { name: /analysis\.ipynb.*Run all/ });
  const expectSummary = (text: string) =>
    expect.poll(() => row.query()?.textContent).toContain(text);
  await expectSummary("Queued");
  const progress = async (...cells: ComputeExecutionRecord[]) => {
    eventsData = {
      ...eventsData,
      executions: new Map([
        [sessionId, new Map(cells.map((cell) => [cell.request.executionId, cell]))],
      ]),
    };
    await screen.rerender(view());
  };
  await progress(liveCell(0, "submitting"));
  await expectSummary("Running · cell 1 of 200");
  await progress(liveCell(0, "succeeded"), liveCell(1, "queued"));
  await expectSummary("Running · cell 1 of 200");
  await progress(liveCell(0, "succeeded"), liveCell(1, "submitting"));
  await expectSummary("Running · cell 2 of 200");

  eventsData = {
    ...eventsData,
    sessions: new Map([
      [
        sessionId,
        {
          ...session,
          lastNotebookBatch: { id: executionId, mode: "all", count: 200, status: "succeeded" },
        },
      ],
    ]),
  };
  await screen.rerender(view());
  await expectSummary("200 code cells");
  await expectSummary("Succeeded");
  expect(refresh).toHaveBeenCalled();
});

it("opens the exact history receipt from chat even when the run is outside its current page", async () => {
  const targetThread = { ...threadRef, threadId: ThreadId.make("open-run-from-chat") };
  const exact = computeEnvironment.runHistory({
    environmentId,
    input: { cwd, limit: 1, sessionId, executionId },
  });
  mocks.query.mockReset().mockImplementation((atom) => ({
    data: atom === exact ? { runs: [{ session, execution }], fileRuns: [], next: null } : null,
    isPending: false,
    error: null,
    refresh: vi.fn(),
  }));
  await using screen = await render(
    <>
      <ComputeToolActivity
        cwd={cwd}
        threadRef={targetThread}
        input={{ code: execution.request.code }}
        output={{ session: { session: sessionId }, run: { run: executionId } }}
        status="completed"
      />
      <ComputeProjectHistory cwd={cwd} threadRef={targetThread} />
    </>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Code", exact: true }))
    .toHaveAttribute("aria-expanded", "true");
  await screen.getByRole("button", { name: "Open in Compute history" }).click();
  const row = screen
    .getByRole("region", { name: "Compute history" })
    .getByRole("button", { name: /while True: pass/ });
  await expect.element(row).toHaveAttribute("aria-expanded", "true");
});
