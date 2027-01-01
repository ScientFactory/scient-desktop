import { describe, expect, it } from "vite-plus/test";

describe("ompDashboardCommand", () => {
  it("names the dashboard commands only", () => {
    expect(ompDashboardCommand("/stats")).toBe("stats");
    expect(ompDashboardCommand("  /stats --port 4000")).toBe("stats");
    expect(ompDashboardCommand("/trace")).toBe("trace");
    expect(ompDashboardCommand("/statsx")).toBeUndefined();
    expect(ompDashboardCommand("/status")).toBeUndefined();
    expect(ompDashboardCommand("show me /stats")).toBeUndefined();
  });
});

import {
  ompDashboardThroughLink,
  ompDashboardUrl,
  ompDashboardCommand,
} from "./OmpDashboardPage.ts";

describe("ompDashboardUrl", () => {
  it("finds the address the agent reports", () => {
    expect(
      ompDashboardUrl(
        "Dashboard available at: http://127.0.0.1:3847 (sessions sync in the background)\n\n",
      ),
    ).toBe("http://127.0.0.1:3847");
    expect(
      ompDashboardUrl("Dashboard already running at: http://localhost:3847 (requested … ignored)"),
    ).toBe("http://localhost:3847");
    expect(ompDashboardUrl("http://[::1]:3847/#/traces?s=%2Fa%2Fb.jsonl\n\n")).toBe(
      "http://[::1]:3847/#/traces?s=%2Fa%2Fb.jsonl",
    );
  });

  it("ignores progress lines and other sites", () => {
    expect(ompDashboardUrl("Syncing session files...")).toBeUndefined();
    expect(ompDashboardUrl("See https://example.org:443/stats")).toBeUndefined();
    expect(ompDashboardUrl("Stats dashboard failed: port in use")).toBeUndefined();
  });
});

describe("ompDashboardThroughLink", () => {
  const sessions = { root: "/state/scient-agent-sessions", link: "/agent/root/agent/sessions" };
  const file = "/state/scient-agent-sessions/abc/2026-11-01_x.jsonl";

  it("names the conversation through the dashboard's sessions link", () => {
    const text = `http://127.0.0.1:3847/#/traces?s=${encodeURIComponent(file)}\n\n`;
    expect(ompDashboardUrl(ompDashboardThroughLink(text, sessions))).toBe(
      `http://127.0.0.1:3847/#/traces?s=${encodeURIComponent("/agent/root/agent/sessions/abc/2026-11-01_x.jsonl")}`,
    );
  });
});
