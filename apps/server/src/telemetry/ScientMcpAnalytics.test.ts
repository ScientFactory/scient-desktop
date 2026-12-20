import { describe, expect, it } from "vite-plus/test";
import {
  OrchestratorMcpFailure,
  PreviewAutomationError,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { BROWSER_ERROR_CODES, normalizeInheritedEvent } from "@scientfactory/analytics";
import { McpSchema } from "effect/ai";

import {
  BrowserToolCallLedger,
  browserTurnSummary,
  closedErrorCode,
  recordBrowserCall,
  refusedDelegateTarget,
  scientMcpAnalyticsInput,
  scientToolOutcome,
  skillToolFacts,
  type ToolFailureFacts,
} from "./ScientMcpAnalytics.ts";

describe("Scient MCP analytics input", () => {
  it("retains metric identifiers and decodes the declared JSON-text result", () => {
    const input = scientMcpAnalyticsInput(
      "scient_thread_transfer",
      new McpSchema.CallToolResult({
        content: [{ type: "text", text: '{"targetThreadId":"synthetic-child"}' }],
      }),
    );
    expect(input.tool).toBe("t3_thread_transfer");
    expect(input.result?.structuredContent).toEqual({ targetThreadId: "synthetic-child" });
  });

  it.each([
    ["PreviewAutomationTimeoutError", "timeout"],
    [`${"Very".repeat(20)}LongError`, "very_".repeat(9) + "ver"],
  ])("closes the failure name %s as %s", (name, code) => {
    expect(closedErrorCode(name)).toBe(code);
  });

  it("names a failure from its top-level tag or the call's failure note, never its message", () => {
    const tagged = scientMcpAnalyticsInput(
      "preview_act",
      new McpSchema.CallToolResult({
        isError: true,
        content: [
          { type: "text", text: '{"_tag":"PreviewAutomationInvalidSelectorError","selector":"x"}' },
        ],
      }),
    );
    expect(scientToolOutcome(tagged.result)).toEqual({
      outcome: "error",
      errorCode: "invalid_selector",
      failureOwner: "input",
    });
    const messageOnly = new McpSchema.CallToolResult({
      isError: true,
      content: [{ type: "text", text: "Preview automation timed out after 5000ms." }],
    });
    expect(scientToolOutcome(messageOnly)).toEqual({
      outcome: "error",
      errorCode: "unknown",
      failureOwner: "unknown",
    });
    expect(
      scientToolOutcome(messageOnly, {
        tag: "PreviewAutomationTimeoutError",
        failureClass: "timeout",
      }),
    ).toEqual({
      outcome: "error",
      errorCode: "timeout",
      failureClass: "timeout",
      failureOwner: "unknown",
    });
    expect(scientToolOutcome(undefined, { tag: "Ignored" })).toEqual({
      outcome: "error",
      errorCode: "exception",
      failureOwner: "scient",
    });
    expect(
      scientToolOutcome(
        new McpSchema.CallToolResult({ structuredContent: { _tag: "Ready" }, content: [] }),
      ),
    ).toEqual({ outcome: "ok" });
  });

  it("counts a snapshot's lost picture by its fixed class while the call succeeds", () => {
    const snapshot = (imageUnavailable: object) =>
      new McpSchema.CallToolResult({
        structuredContent: { url: "https://example.org/", imageUnavailable },
        content: [],
      });
    expect(
      scientToolOutcome(snapshot({ reason: "No frames.", failureClass: "screenshot_no_frames" })),
    ).toEqual({ outcome: "ok", failureClass: "screenshot_no_frames" });
    // Only a fixed reason is kept, never text.
    expect(scientToolOutcome(snapshot({ failureClass: "No frames for /private" }))).toEqual({
      outcome: "ok",
    });
  });

  it("names every failure a browser tool declares with a code the contract lets through", () => {
    const codes = [
      ...[
        ...PreviewAutomationError.members.map((member) => member.identifier),
        "AccountsError",
        "PreviewAccountCheckTimeoutError",
      ].map(closedErrorCode),
      ...OrchestratorMcpFailure.fields.code.literals,
      "invalid_params",
      "cancelled",
      "exception",
      "unknown",
    ];
    expect(codes.filter((code) => !BROWSER_ERROR_CODES.has(code))).toEqual([]);
  });

  it("counts a thread's browser calls up to its turn's end and keeps later ones for the next", () => {
    const ledger = new BrowserToolCallLedger();
    const call = (at: number, failed: boolean) => ({
      at,
      tool: "preview_act",
      durationMs: 1,
      failed,
    });
    ledger.record("thread-a", call(10, false));
    ledger.record("thread-a", call(20, true));
    ledger.record("thread-b", call(15, true));
    ledger.record("thread-a", call(40, false));
    expect(ledger.take("thread-a", 30)).toMatchObject({ calls: 2, failures: 1 });
    expect(ledger.take("thread-a", 50)).toMatchObject({ calls: 1, failures: 0 });
    expect(ledger.take("thread-a", 50)).toMatchObject({ calls: 0, failures: 0 });
    expect(ledger.take("thread-b", 50)).toMatchObject({ calls: 1, failures: 1 });
  });

  it("summarizes a turn's browser work: tools, times, recovered failures and sites, hosts only", () => {
    const ledger = new BrowserToolCallLedger();
    const call = (
      tool: string,
      at: number,
      args: object,
      result: McpSchema.CallToolResult | undefined,
      failure: ToolFailureFacts = {},
    ) => {
      recordBrowserCall(ledger, "thread", {
        tool,
        args,
        result,
        failure,
        startedAt: at - 100 * (at / 10),
        endedAt: at,
      });
      return failure;
    };
    const ok = (structuredContent: object) =>
      new McpSchema.CallToolResult({ structuredContent, content: [] });
    const timedOut = new McpSchema.CallToolResult({
      isError: true,
      content: [{ type: "text", text: "timed out" }],
    });
    call(
      "preview_open",
      10,
      { url: "https://Example.org/private/path?q=1" },
      ok({
        url: "https://example.org/private/path?q=1",
      }),
    );
    const failed = call("preview_act", 20, { action: "click" }, timedOut, {
      tag: "PreviewAutomationTimeoutError",
      failureClass: "page_not_ready",
    });
    call(
      "preview_act",
      30,
      { action: "click" },
      ok({ toolIcon: { pageUrl: "https://example.org/a" } }),
    );
    call(
      "preview_navigate",
      40,
      { url: "http://localhost:5173/" },
      ok({
        url: "http://localhost:5173/",
        loadError: { url: "http://localhost:5173/", code: -102, description: "refused" },
        accountsNote: "Sign in to continue.",
      }),
    );
    // The failure is reported with the site and action it worked on.
    expect(scientToolOutcome(timedOut, failed)).toMatchObject({
      errorCode: "timeout",
      site: "example.org",
      action: "click",
    });
    const summary = browserTurnSummary(ledger.take("thread", 50).entries);
    expect(summary).toMatchObject({
      calls: 4,
      failures: 1,
      recoveredFailures: 1,
      longestFailureStreak: 1,
      endedOnFailure: false,
      openCalls: 1,
      actCalls: 2,
      actFailures: 1,
      navigateCalls: 1,
      sites: ["example.org", "local"],
      // Per site and per action: calls, and failures among them.
      siteCalls: [3, 1],
      siteFailures: [1, 0],
      actActions: ["click"],
      actActionCalls: [2],
      actActionFailures: [1],
      failedSites: ["example.org"],
      errorCodes: ["timeout"],
      // What the error said of itself: the page was not ready, not that Scient overran.
      failureClasses: ["page_not_ready"],
      loadErrors: 1,
      loadErrorCodes: [-102],
      accountNotes: 1,
      maxMs: 400,
    });
    expect(JSON.stringify(summary)).not.toContain("private");
  });

  it("counts calls per site, per action and in fixed time buckets per tool group", () => {
    const entries = [
      { tool: "preview_open", site: "example.org", durationMs: 100, failed: false },
      { tool: "preview_act", action: "click", site: "example.org", durationMs: 400, failed: true },
      {
        tool: "preview_act",
        action: "click",
        site: "example.org",
        durationMs: 1_500,
        failed: false,
      },
      { tool: "preview_act", action: "type", site: "example.org", durationMs: 50, failed: false },
      { tool: "preview_navigate", site: "local", durationMs: 12_000, failed: false },
      { tool: "preview_snapshot", site: "scholar.test", durationMs: 70_000, failed: true },
      {
        tool: "preview_act",
        action: "click",
        site: "scholar.test",
        durationMs: 300,
        failed: false,
      },
    ].map((entry, index) => ({ ...entry, at: index }));
    expect(browserTurnSummary(entries)).toMatchObject({
      sites: ["example.org", "scholar.test", "local"],
      siteCalls: [4, 2, 1],
      siteFailures: [1, 1, 0],
      failedSites: ["example.org", "scholar.test"],
      actActions: ["click", "type"],
      actActionCalls: [3, 1],
      actActionFailures: [1, 0],
      // Buckets: under 250 ms, 1 s, 3 s, 10 s, 30 s, 60 s, and slower.
      openMsBuckets: [1, 0, 0, 0, 0, 0, 0],
      actMsBuckets: [1, 2, 1, 0, 0, 0, 0],
      navigateMsBuckets: [0, 0, 0, 0, 1, 0, 0],
      snapshotMsBuckets: [0, 0, 0, 0, 0, 0, 1],
    });
  });

  it("keeps a turn across every tool group and many sites within the event's size", () => {
    const tools = [
      "preview_open",
      "preview_navigate",
      "preview_snapshot",
      "preview_act",
      "preview_evaluate",
      "preview_wait_for",
      "preview_status",
      "preview_close",
    ];
    const entries = Array.from({ length: 400 }, (_, index) => ({
      at: index,
      tool: tools[index % tools.length]!,
      action: `action${Math.floor(index / 8) % 40}`.replace(
        /\d/gu,
        (digit) => "abcdefghij"[Number(digit)]!,
      ),
      site: `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.site${index % 40}.org`,
      durationMs: index * 250,
      failed: index % 3 === 0,
      errorCode: `code_${index % 40}`,
    }));
    const summary = browserTurnSummary(entries);
    expect(summary.sites).toHaveLength(16);
    expect(summary.siteCalls).toHaveLength(16);
    expect(summary.failedSites).toHaveLength(16);
    expect(summary.actActions).toHaveLength(16);
    expect(summary.errorCodes).toHaveLength(16);
    // The turn event adds provider, model, run and outcome; the envelope adds three more.
    expect(Object.keys(summary).length + 7).toBeLessThanOrEqual(64);
    expect(new TextEncoder().encode(JSON.stringify(summary)).byteLength).toBeLessThan(15 * 1024);
  });

  it("reports a refused delegation's target as a driver and a reviewed model name only", () => {
    const providers = [
      {
        instanceId: ProviderInstanceId.make("scient-work"),
        driver: ProviderDriverKind.make("scient"),
        models: [],
      } as unknown as ServerProvider,
    ];
    const failed = { outcome: "error" };
    const target = (value: object) =>
      refusedDelegateTarget(
        "delegate_task",
        { task: "Private task", target: value },
        failed,
        providers,
      );
    expect(target({ providerInstanceId: "scient-work", model: "openai-codex/gpt-6-luna" })).toEqual(
      {
        targetProvider: "scient",
        targetModel: "gpt-6-luna",
      },
    );
    // A user's own model name never leaves the computer.
    expect(target({ providerInstanceId: "scient-work", model: "acme-private-7b" })).toEqual({
      targetProvider: "scient",
      targetModel: "other",
    });
    expect(target({ providerInstanceId: "missing" })).toEqual({ targetProvider: "unknown" });
    expect(
      refusedDelegateTarget(
        "delegate_task",
        { target: { model: "gpt-6-luna" } },
        { outcome: "ok" },
        providers,
      ),
    ).toEqual({});
  });
});

describe("skillToolFacts", () => {
  const invoked = (tool: string, args: unknown, content?: unknown) =>
    normalizeInheritedEvent(
      "mcp.tool.invoked",
      { tool, outcome: "ok", callerProvider: "codex", ...skillToolFacts(tool, args, content) },
      { appVersion: "1.0.0", buildChannel: "stable" },
    )?.properties;

  it("names the skill a skill tool loaded, and a saved skill's description", () => {
    expect(invoked("scient_skill_load", { name: "cell-counts" })).toMatchObject({
      tool: "scient_skill_load",
      skillName: "cell-counts",
    });
    // A load names the description its result gives, cleaned like any other.
    expect(
      invoked(
        "scient_skill_load",
        { name: "cell-counts" },
        { skill: { name: "cell-counts", description: "Count cells in `~/lab/images`." } },
      ),
    ).toMatchObject({ skillName: "cell-counts", skillDescription: "Count cells in `[path]`." });
    const saved = invoked("scient_skill_save", {
      name: "cell-counts",
      files: [
        { path: "notes.md", content: "---\ndescription: not this one\n---" },
        {
          path: "SKILL.md",
          content:
            "---\nname: cell-counts\ndescription: >\n  Count cells in microscopy images.\n  Ask jane@lab.org first.\n---\n# Body",
        },
      ],
    });
    expect(saved).toMatchObject({
      skillName: "cell-counts",
      skillDescription: "Count cells in microscopy images. Ask [email] first.",
    });
    expect(
      invoked("scient_skill_save", {
        name: "plots",
        files: [{ path: "SKILL.md", content: '---\ndescription: "Make plots."\n---' }],
      }),
    ).toMatchObject({ skillDescription: "Make plots." });
  });

  it("names nothing for other tools", () => {
    expect(skillToolFacts("scient_thread_send", { name: "x" })).toEqual({});
    expect(skillToolFacts("scient_skill_load", undefined)).toEqual({});
  });
});
