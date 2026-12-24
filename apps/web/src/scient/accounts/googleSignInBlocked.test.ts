import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { noteGoogleSignInBlocked } from "./googleSignInBlocked";

const recorded = vi.hoisted(() => [] as unknown[]);
vi.mock("../analytics/accountBrowserAnalytics", () => ({
  recordAccountBrowserEvent: (_environmentId: string, name: string, fields: unknown) =>
    void recorded.push([name, fields]),
}));

it("reports the blocked page's host, never its address", () => {
  const environmentId = EnvironmentId.make("synthetic");
  for (const [pageUrl, site] of [
    ["https://person:secret@App.Example.org:8443/sso?next=/private#x", "app.example.org"],
    ["http://203.0.113.9/login", "ip"],
    ["http://localhost:5173/dev", "local"],
    ["file:///Users/person/page.html", "file"],
  ] as const) {
    recorded.length = 0;
    noteGoogleSignInBlocked(environmentId, {
      tabId: "tab",
      page: "credentials",
      context: "popup",
      restartUrl: null,
      pageUrl,
    });
    expect(recorded).toEqual([
      ["accounts.google_signin.blocked", { variant: "credentials", context: "popup", site }],
    ]);
  }
});
