import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ComputeSessionRecord, EMPTY_COMPUTE_SESSION_STORAGE } from "./record.ts";

const decodeSession = Schema.decodeUnknownSync(ComputeSessionRecord);
const encodeSession = Schema.encodeUnknownSync(ComputeSessionRecord);

const OBSERVED_AT = "2026-08-20T09:00:00.000Z";

const session = {
  sessionId: "session-1",
  projectId: "project-1",
  label: "Analysis",
  languageId: "python",
  transportKind: "jupyter-bridge",
  workingDirectory: "/projects/one",
  runtime: null,
  identity: null,
  environmentFingerprint: null,
  generation: 1,
  status: "starting",
  activity: "idle",
  activeExecutionId: null,
  pendingCount: 0,
  storage: EMPTY_COMPUTE_SESSION_STORAGE,
  createdAt: OBSERVED_AT,
  lastActivityAt: OBSERVED_AT,
  closedAt: null,
  lostReason: null,
};

describe("compute session record", () => {
  it("preserves the existing workspace receipt without migrating legacy records", () => {
    const bound = {
      ...session,
      workspace: {
        bindingId: "workspace-1",
        authorityGeneration: 1,
        workspaceRoot: "/projects/one",
        scopeRevision: 2,
      },
    };
    expect(encodeSession(decodeSession(bound))).toEqual(bound);
    expect(decodeSession(session).workspace).toBeUndefined();
    expect(() =>
      decodeSession({ ...bound, workspace: { ...bound.workspace, authorityGeneration: 0 } }),
    ).toThrow();
    expect(() =>
      decodeSession({ ...bound, workspace: { ...bound.workspace, scopeRevision: 0 } }),
    ).toThrow();
  });
  it("survives a round trip through the form it is stored in", () => {
    const decoded = decodeSession(session);
    // The stored form is what a later version has to read back, so equality
    // with the input is the property under test, not merely that it decodes.
    expect(encodeSession(decoded)).toEqual(session);
  });
});
