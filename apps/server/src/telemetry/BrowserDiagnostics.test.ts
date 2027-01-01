import { describe, expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import * as McpSchema from "effect/ai/McpSchema";
import * as Effect from "effect/Effect";
import {
  BrowserToolCallLedger,
  browserTurnSummary,
  noteToolFailure,
  recordBrowserCall,
  scientToolOutcome,
  ToolFailureNote,
  type ToolFailureFacts,
  withRemoteFailureClass,
} from "./ScientMcpAnalytics.ts";

const context = { appVersion: "1.0.0", buildChannel: "stable" } as const;
const failed = new McpSchema.CallToolResult({ isError: true, content: [] });
const normalized = (properties: object) =>
  normalizeInheritedEvent("mcp.tool.invoked", { tool: "preview_snapshot", ...properties }, context)
    ?.properties;

describe("browser evidence", () => {
  it.effect("retains only known action failure classes without reading page messages", () =>
    Effect.gen(function* () {
      for (const code of [
        "target_ambiguous",
        "target_hidden",
        "target_missing",
        "target_covered",
        "target_changed",
        "focus_lost",
        "private_label",
      ]) {
        const failure: ToolFailureFacts = {};
        const error = {
          _tag: "PreviewAutomationExecutionError",
          operation: "click",
          reason: "private",
        };
        yield* noteToolFailure(
          withRemoteFailureClass(error, {
            _tag: error._tag,
            detail: { failureClass: code, selector: "#private" },
          }),
        ).pipe(Effect.provideService(ToolFailureNote, failure));
        const row = normalized({ ...scientToolOutcome(failed, failure), tool: "preview_act" });
        expect(row?.failureClass).toBe(code === "private_label" ? undefined : code);
        expect(JSON.stringify(row)).not.toContain("private");
      }
    }),
  );

  it.effect(
    "distinguishes an unanswered request from an answered timeout without guessing a cause",
    () =>
      Effect.gen(function* () {
        for (const answered of [false, true]) {
          const failure: ToolFailureFacts = {};
          yield* noteToolFailure({
            _tag: "PreviewAutomationTimeoutError",
            operation: "snapshot",
            clientId: "server-browser",
            timeoutMs: 15000,
            reason: "private",
            steps: ["private"],
            ...(answered
              ? { remoteTag: "PreviewAutomationTimeoutError", pendingStages: ["page state"] }
              : {}),
          }).pipe(Effect.provideService(ToolFailureNote, failure));
          const row = normalized(scientToolOutcome(failed, failure));
          expect(row).toMatchObject({
            browserOperation: "snapshot",
            browserRoute: "server",
            browserTimeoutMs: 15000,
            browserStage: answered ? "host_response" : "host_wait",
            failureOwner: "unknown",
            ...(answered ? { pendingStage: "page_state" } : {}),
          });
          expect(JSON.stringify(row)).not.toContain("private");
        }
      }),
  );

  it.effect("reports the server recovery and profile check budgets without guessing a route", () =>
    Effect.gen(function* () {
      for (const [tag, timeoutMs, browserStage] of [
        ["PreviewAutomationTimeoutError", 660_000, "host_wait"],
        ["PreviewAccountCheckTimeoutError", 15_000, "access"],
      ] as const) {
        const failure: ToolFailureFacts = {};
        yield* noteToolFailure({ _tag: tag, operation: "open", timeoutMs }).pipe(
          Effect.provideService(ToolFailureNote, failure),
        );
        const row = normalized({ tool: "preview_open", ...scientToolOutcome(failed, failure) });
        expect(row).toMatchObject({
          browserOperation: "open",
          browserTimeoutMs: timeoutMs,
          browserStage,
        });
        expect(row).not.toHaveProperty("browserRoute");
      }
    }),
  );

  it.effect("keeps only confirmed queue and control waits on server timeouts", () =>
    Effect.gen(function* () {
      for (const [reported, expected] of [
        ["queue", "queue"],
        ["handback", "handback"],
        ["private text", "host_response"],
      ] as const) {
        const failure: ToolFailureFacts = {};
        yield* noteToolFailure({
          _tag: "PreviewAutomationTimeoutError",
          remoteTag: "PreviewAutomationTimeoutError",
          operation: "evaluate",
          clientId: "server-browser",
          timeoutMs: 15000,
          cause: { detail: { waitStage: reported, reason: "private reason" } },
        }).pipe(Effect.provideService(ToolFailureNote, failure));
        const row = normalized(scientToolOutcome(failed, failure));
        expect(row).toMatchObject({ browserStage: expected, failureOwner: "unknown" });
        expect(JSON.stringify(row)).not.toContain("private");
      }
    }),
  );

  it.effect("keeps a human takeover distinct from a cancelled request", () =>
    Effect.gen(function* () {
      const failure: ToolFailureFacts = {};
      yield* noteToolFailure({
        _tag: "PreviewAutomationControlInterruptedError",
        operation: "click",
        clientId: "private",
        remoteTag: "PreviewAutomationControlInterruptedError",
        reason: "humanControl",
      }).pipe(Effect.provideService(ToolFailureNote, failure));
      expect(normalized(scientToolOutcome(failed, failure))).toMatchObject({
        browserRoute: "client",
        browserOperation: "click",
        failureClass: "control_human_control",
      });
      const cancelled: ToolFailureFacts = { unresulted: "cancelled" };
      recordBrowserCall(new BrowserToolCallLedger(), "t", {
        tool: "preview_snapshot",
        args: {},
        result: undefined,
        failure: cancelled,
        startedAt: 1,
        endedAt: 3,
      });
      expect(normalized(scientToolOutcome(undefined, cancelled))).toMatchObject({
        browserStage: "cancelled",
        failureOwner: "cancelled",
      });
    }),
  );

  it("does not blame the agent when a requested network record is no longer available", () => {
    const failure: ToolFailureFacts = { tag: "not-found" };
    recordBrowserCall(new BrowserToolCallLedger(), "t", {
      tool: "preview_network",
      args: { requestId: "private" },
      result: failed,
      failure,
      startedAt: 2,
      endedAt: 4,
    });
    const row = normalized({ tool: "preview_network", ...scientToolOutcome(failed, failure) });
    expect(row).toMatchObject({
      browserOperation: "networkRequest",
      failureOwner: "unknown",
      errorCode: "not_found",
    });
    expect(JSON.stringify(row)).not.toContain("private");
  });

  it("rejects unexpected diagnostic values in the open event format", () => {
    const row = normalized({
      outcome: "error",
      action: "private",
      browserStage: "private",
      pendingStage: "private",
      browserOperation: "private",
      browserRoute: "private",
      browserTimeoutMs: 1e14,
    });
    expect(JSON.stringify(row)).not.toContain("private");
    expect(row).not.toHaveProperty("browserTimeoutMs");
  });

  it("counts only consecutive, non-overlapping repeats of the same plain snapshot in one turn", () => {
    const ledger = new BrowserToolCallLedger();
    const call = (startedAt: number, args: object, ok: boolean, extra = {}) =>
      recordBrowserCall(ledger, "t", {
        tool: "preview_snapshot",
        args,
        failure: {},
        startedAt,
        endedAt: startedAt + 5,
        result: ok
          ? new McpSchema.CallToolResult({
              content: [],
              structuredContent: {
                url: "https://example.com/private",
                accessibilityTree: [],
                ...extra,
              },
            })
          : failed,
      });
    const a = { tabId: "private-tab" };
    call(0, a, false);
    call(1, a, true);
    call(10, a, false);
    call(20, { tabId: "other" }, true);
    call(30, a, false);
    call(40, { ...a, query: "private" }, true);
    call(50, a, false);
    call(60, a, false);
    call(70, a, true, { loadError: { code: -102 } });
    call(80, a, false);
    call(90, a, true);
    call(100, a, false);
    call(110, a, true);
    const summary = (until: number) =>
      normalizeInheritedEvent(
        "browser.turn.summary",
        browserTurnSummary(ledger.take("t", until).entries),
        context,
      )?.properties;
    const first = summary(105);
    expect(first?.snapshotRetries).toEqual([3, 1]);
    expect(JSON.stringify(first)).not.toContain("private");
    expect(summary(120)?.snapshotRetries).toEqual([0, 0]);
  });
});
