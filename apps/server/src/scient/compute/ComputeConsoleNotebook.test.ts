import { describe, expect, it } from "@effect/vitest";
import type {
  ComputeExecutionRecord,
  ComputeSessionId,
  ComputeSessionRecord,
} from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";

import {
  consoleNotebookDocument,
  consoleRunsWorthKeeping,
  consoleScriptDocument,
  makeComputeConsoleNotebook,
  makeComputeSessionSave,
} from "./ComputeConsoleNotebook.ts";

const run = (
  id: string,
  source: "console" | "document",
  status: string,
  submittedAt: string,
): ComputeExecutionRecord =>
  ({
    request: {
      executionId: id,
      code: id,
      submittedAt,
      source: source === "console" ? { _tag: "console" } : { _tag: "document" },
    },
    result: { status },
  }) as unknown as ComputeExecutionRecord;

describe("console notebook", () => {
  it("keeps what worked at the Console, in the order it ran", () => {
    const kept = consoleRunsWorthKeeping([
      run("second", "console", "succeeded", "2026-10-30T10:02:00Z"),
      run("failed", "console", "failed", "2026-10-30T10:01:30Z"),
      run("file", "document", "succeeded", "2026-10-30T10:01:40Z"),
      run("first", "console", "succeeded", "2026-10-30T10:01:00Z"),
    ]);
    expect(kept.map((execution) => execution.request.code)).toEqual(["first", "second"]);
  });

  it.effect("saves every run, not only the newest the feed shows", () =>
    Effect.gen(function* () {
      const history = Array.from({ length: 450 }, (_, index) =>
        run(`run-${index}`, "console", "succeeded", String(index).padStart(4, "0")),
      );
      let written = "";
      const save = makeComputeConsoleNotebook({
        gateway: {
          getSession: () => Effect.succeed({ languageId: "python", label: "Python" }),
          listAllExecutions: () => Effect.succeed(history),
        },
        notebookOutputs: () =>
          Effect.succeed({ outputs: [], executionCount: null, truncated: false }),
        workspaceFileSystem: {
          createBinaryFile: ({
            bytes,
            relativePath,
          }: {
            bytes: Uint8Array;
            relativePath: string;
          }) =>
            Effect.sync(() => {
              written = new TextDecoder().decode(bytes);
              return { relativePath };
            }),
        },
      } as unknown as Parameters<typeof makeComputeConsoleNotebook>[0]);
      yield* save({ cwd: "/project", sessionId: "session" as ComputeSessionId });
      const cells: ReadonlyArray<{ source: string }> = JSON.parse(written).cells;
      expect(cells).toHaveLength(450);
      expect(cells[0]?.source).toBe("run-0");
    }),
  );

  it("writes a notebook Scient reopens in the same language", () => {
    const document = JSON.parse(
      consoleNotebookDocument({
        languageId: "python",
        displayName: "Python",
        cells: [
          { code: "x = 1", outputs: { outputs: [], executionCount: null, truncated: false } },
          {
            code: "x",
            outputs: {
              outputs: [{ output_type: "execute_result", execution_count: 2 }],
              executionCount: 2,
              truncated: false,
            },
          },
        ],
      }),
    );
    expect(document.nbformat).toBe(4);
    expect(document.metadata.language_info.name).toBe("python");
    expect(document.cells.map((cell: { source: string }) => cell.source)).toEqual(["x = 1", "x"]);
    expect(document.cells.map((cell: { id: string }) => cell.id)).toEqual([
      "console-1",
      "console-2",
    ]);
    expect(document.cells[0].execution_count).toBe(1);
    expect(document.cells[1].execution_count).toBe(2);
  });

  it("marks a restart and output that was not kept", () => {
    const document = JSON.parse(
      consoleNotebookDocument({
        languageId: "python",
        displayName: "Python",
        cells: [
          { code: "x = 1", outputs: { outputs: [], executionCount: 1, truncated: false } },
          {
            code: "plot()",
            outputs: { outputs: [], executionCount: 1, truncated: true },
            afterRestart: true,
          },
        ],
      }),
    );
    expect(document.cells.map((cell: { cell_type: string }) => cell.cell_type)).toEqual([
      "code",
      "markdown",
      "code",
    ]);
    expect(document.cells[2].outputs[0].text).toContain("not kept");
  });

  it("writes a script with one runnable cell per run, in the editor's cell format", () => {
    const python = consoleScriptDocument({
      languageId: "python",
      header: ["Saved from Scient Compute."],
      cells: [{ code: "x = 1\n\n" }, { code: "print(x)", afterRestart: true }],
    });
    expect(python).toBe(
      "# Saved from Scient Compute.\n\n# %%\nx = 1\n\n# %% The session restarted here.\nprint(x)\n",
    );
    const sql = consoleScriptDocument({
      languageId: "sql",
      header: [],
      cells: [{ code: "select 1" }],
    });
    expect(sql).toBe("\n-- %%\nselect 1\n");
    const matlab = consoleScriptDocument({
      languageId: "matlab",
      header: ["Saved."],
      cells: [{ code: "x = 1;" }],
    });
    expect(matlab).toBe("% Saved.\n\n%%\nx = 1;\n");
  });

  it("notes in a notebook what was left out and where", () => {
    const outputs = { outputs: [], executionCount: null, truncated: false };
    const document = JSON.parse(
      consoleNotebookDocument({
        languageId: "python",
        displayName: "Python",
        header: ["Saved."],
        footer: ["Left out here: a run that did not succeed."],
        cells: [
          { code: "x = 1", outputs },
          { code: "x", outputs, notes: ["Left out here."] },
        ],
      }),
    );
    expect(document.cells.map((cell: { source: string }) => cell.source)).toEqual([
      "Saved.",
      "x = 1",
      "Left out here.",
      "x",
      "Left out here: a run that did not succeed.",
    ]);
  });

  it.effect("saves several sessions as one script, never replacing a file", () =>
    Effect.gen(function* () {
      const histories: Record<string, ReadonlyArray<ComputeExecutionRecord>> = {
        first: [
          run("a = 1", "console", "succeeded", "1"),
          run("oops", "console", "failed", "2"),
          // A whole file run in the session defines what later code uses.
          run("def load(): ...", "document", "succeeded", "3"),
        ],
        second: [run("b = a", "console", "succeeded", "4"), run("late", "console", "lost", "5")],
      };
      const files = new Map<string, string>();
      const save = makeComputeSessionSave({
        gateway: {
          getSession: () => Effect.die("not needed"),
          listAllExecutions: ({ sessionId }: { sessionId: string }) =>
            Effect.succeed(histories[sessionId] ?? []),
        },
        notebookOutputs: () => Effect.die("a script keeps no outputs"),
        workspaceFileSystem: {
          createBinaryFile: ({
            bytes,
            relativePath,
          }: {
            bytes: Uint8Array;
            relativePath: string;
          }) =>
            files.has(relativePath)
              ? Effect.fail({ _tag: "WorkspaceFileExistsError" })
              : Effect.sync(() => {
                  files.set(relativePath, new TextDecoder().decode(bytes));
                  return { relativePath };
                }),
        },
      } as unknown as Parameters<typeof makeComputeSessionSave>[0]);
      const sessions = ["first", "second"].map((sessionId) => ({
        sessionId: sessionId as ComputeSessionId,
        languageId: "python" as ComputeSessionRecord["languageId"],
        label: "Python",
      }));
      const saved = yield* save({ cwd: "/project", sessions, relativePath: "explore.py" });
      expect(saved).toEqual({
        relativePath: "explore.py",
        cells: 3,
        omitted: [
          { executionId: "oops", status: "failed" },
          { executionId: "late", status: "lost" },
        ],
      });
      const script = files.get("explore.py") ?? "";
      expect(script).toContain("# %%\na = 1\n");
      // The second session started empty, so the script says where its state was lost.
      expect(script).toContain("# %% The session restarted here.\nb = a\n");
      expect(script).not.toContain("oops");
      expect(script).toContain("Not saved: 2 runs that did not succeed");
      expect(script).toContain(
        "# Left out here: a run that did not succeed.\n# %%\ndef load(): ...\n",
      );
      expect(script).toMatch(/b = a\n# Left out here: a run that did not succeed\.\n$/u);
      expect(script).toContain("writes to files, databases and online services");
      const again = yield* save({ cwd: "/project", sessions, relativePath: "explore.py" }).pipe(
        Effect.flip,
      );
      expect(again.message).toContain("already exists");
    }),
  );
});
