import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  TerminalAttachInput,
  TerminalOpenInput,
  TerminalSessionSnapshot,
  TerminalSummary,
} from "./terminal.ts";

const decodeOpen = Schema.decodeSync(TerminalOpenInput);
const decodeUnknownOpen = Schema.decodeUnknownSync(TerminalOpenInput);
const decodeAttach = Schema.decodeSync(TerminalAttachInput);
const decodeSnapshot = Schema.decodeUnknownSync(TerminalSessionSnapshot);
const decodeSummary = Schema.decodeUnknownSync(TerminalSummary);

// A worktree may end in whitespace; trimming it names a sibling checkout the shell would run in.
const literal = "/repo/feature ";
const session = { threadId: "thread-1", terminalId: "term-1" };

describe("terminal contracts keep worktree paths as written", () => {
  it("keeps edge whitespace in launch and attach inputs", () => {
    expect(decodeOpen({ ...session, cwd: literal, worktreePath: literal })).toMatchObject({
      cwd: literal,
      worktreePath: literal,
    });
    expect(decodeAttach({ ...session, cwd: `${literal}sub`, worktreePath: literal })).toMatchObject(
      { cwd: `${literal}sub`, worktreePath: literal },
    );
  });

  it("keeps edge whitespace in session state", () => {
    const state = {
      ...session,
      cwd: literal,
      worktreePath: literal,
      status: "running",
      pid: 1,
      exitCode: null,
      exitSignal: null,
      label: "zsh",
      updatedAt: "2026-12-13T00:00:00.000Z",
    };
    expect(decodeSnapshot({ ...state, history: "" }).worktreePath).toBe(literal);
    expect(decodeSummary({ ...state, hasRunningSubprocess: false }).worktreePath).toBe(literal);
  });

  it("still rejects blank paths and accepts what older clients sent", () => {
    expect(() => decodeUnknownOpen({ ...session, cwd: "  " })).toThrow();
    expect(() => decodeUnknownOpen({ ...session, cwd: "/repo", worktreePath: " " })).toThrow();
    expect(decodeOpen({ ...session, cwd: "/repo", worktreePath: null })).toMatchObject({
      cwd: "/repo",
      worktreePath: null,
    });
    expect(decodeAttach(session)).toMatchObject(session);
  });
});
