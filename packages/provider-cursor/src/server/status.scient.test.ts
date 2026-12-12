import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import type { CursorSettings } from "../settings.ts";
import { makeCursorCommandCatalog } from "./commandCatalog.ts";
import { hasCursorSkillMention, rewriteCursorSkillMentions } from "./skills.ts";
import { buildCursorProviderSnapshot } from "./status.ts";

const baseCursorSettings: CursorSettings = {
  enabled: true,
  binaryPath: "cursor-agent",
  apiEndpoint: "",
  customModels: [],
};
const cursorAcpDiscoveryFailedMessage = [
  "Cursor ACP model discovery failed.",
  "Cursor CLI setup may be incomplete; install or enable the Cursor CLI, restart Scient, and try again.",
  "See https://cursor.com/docs/cli/installation.",
  "Check server logs for ACP details.",
].join(" ");

describe("Cursor skill mentions", () => {
  it("detects and invokes digit-leading Cursor skills without rewriting money", () => {
    const names = new Set(["2spec", "20k", "100M", "1e6"]);
    // Repeated presence checks must not carry a global-regex cursor.
    expect(hasCursorSkillMention("use $2spec here")).toBe(true);
    expect(hasCursorSkillMention("use $2spec here")).toBe(true);
    expect(rewriteCursorSkillMentions("use $2spec here", names)).toBe("use /2spec here");
    expect(rewriteCursorSkillMentions("use $2spec here", new Set())).toBe("use $2spec here");
    for (const text of [
      "pay $20 tomorrow",
      "budget $20k here",
      "cost $100M total",
      "limit $1e6 here",
    ]) {
      expect(hasCursorSkillMention(text)).toBe(false);
      expect(rewriteCursorSkillMentions(text, names)).toBe(text);
    }
  });
});

describe("Cursor command catalog", () => {
  effectIt.effect(
    "publishes workspace commands without leaking them globally and retains them across refreshes",
    () =>
      Effect.gen(function* () {
        const base = {
          ...buildCursorProviderSnapshot({
            checkedAt: "2026-01-01T00:00:00.000Z",
            cursorSettings: baseCursorSettings,
            parsed: { version: null, status: "ready", auth: { status: "authenticated" } },
          }),
          instanceId: ProviderInstanceId.make("cursor-catalog"),
          driver: ProviderDriverKind.make("cursor"),
        };
        const catalog = yield* makeCursorCommandCatalog({
          getSnapshot: Effect.succeed(base),
          refresh: Effect.succeed(base),
          streamChanges: Stream.empty,
          resolveMaintenance: () => Effect.die("Not used"),
          applyUsageLimits: () => Effect.void,
        });
        const skills = [
          { name: "review", path: "/one/.cursor/skills/review/SKILL.md", enabled: true },
        ];
        const probedSkills = [
          { name: "explain", path: "/probed/.cursor/skills/explain/SKILL.md", enabled: true },
        ];
        yield* catalog.snapshotForCwd("/probed", probedSkills);
        yield* catalog.onAvailableCommands(
          [
            {
              name: "review",
              description: "Review changes",
              input: { type: "text", hint: "target" },
            },
            { name: "compact", description: "Native duplicate" },
            { name: "review", description: "Duplicate" },
          ],
          "/one",
          skills,
        );
        yield* catalog.onAvailableCommands([{ name: "deploy", description: "Deploy" }], "/two", []);
        const reprobed = yield* catalog.snapshotForCwd("/one", skills);
        expect(reprobed.slashCommands.map((command) => command.name)).toEqual([
          "compact",
          "review",
        ]);
        const published = yield* catalog.snapshot.streamChanges.pipe(
          Stream.take(1),
          Stream.runCollect,
        );
        expect(published[0]?.slashCommands.map((command) => command.name)).toEqual(["compact"]);
        const refreshed = yield* catalog.snapshot.refresh;
        expect(
          refreshed.workspaceSnapshots?.find((entry) => entry.cwd === "/probed"),
        ).toMatchObject({
          slashCommands: [{ name: "compact" }],
          skills: probedSkills,
        });
        expect(refreshed.workspaceSnapshots?.find((entry) => entry.cwd === "/one")).toMatchObject({
          slashCommands: [
            { name: "compact" },
            { name: "review", description: "Review changes", input: { hint: "target" } },
          ],
          skills,
        });
        yield* catalog.onAvailableCommands([], "/one", skills);
        const updated = yield* catalog.snapshot.getSnapshot;
        expect(
          updated.workspaceSnapshots?.find((entry) => entry.cwd === "/probed")?.skills,
        ).toEqual(probedSkills);
        expect(
          updated.workspaceSnapshots
            ?.find((entry) => entry.cwd === "/one")
            ?.slashCommands.map((command) => command.name),
        ).toEqual(["compact"]);
        expect(
          updated.workspaceSnapshots
            ?.find((entry) => entry.cwd === "/two")
            ?.slashCommands.map((command) => command.name),
        ).toEqual(["compact", "deploy"]);
        yield* catalog.onAvailableCommands([{ name: "publish", description: "Publish" }], "/one");
        const afterIncompleteSkillScan = yield* catalog.snapshot.getSnapshot;
        expect(
          afterIncompleteSkillScan.workspaceSnapshots?.find((entry) => entry.cwd === "/one"),
        ).toMatchObject({
          skills,
          slashCommands: [{ name: "compact" }, { name: "publish", description: "Publish" }],
        });
        yield* catalog.onAvailableCommands(
          [{ name: "unscanned", description: "Unscanned" }],
          "/unscanned",
        );
        expect(
          (yield* catalog.snapshot.getSnapshot).workspaceSnapshots?.some(
            (entry) => entry.cwd === "/unscanned",
          ),
        ).toBe(false);
      }),
  );
});

describe("buildCursorProviderSnapshot", () => {
  it("downgrades ready status to warning when ACP model discovery times out", () => {
    expect(
      buildCursorProviderSnapshot({
        checkedAt: "2026-01-01T00:00:00.000Z",
        cursorSettings: baseCursorSettings,
        parsed: {
          version: "2026.04.09-f2b0fcd",
          status: "ready",
          auth: { status: "authenticated", type: "Team", label: "Cursor Team Subscription" },
        },
        discoveryWarning: "Cursor ACP model discovery timed out after 15000ms.",
      }),
    ).toMatchObject({
      status: "warning",
      message: "Cursor ACP model discovery timed out after 15000ms.",
      models: [],
      supportsConversationRollback: true,
    });
  });

  it("preserves provider error state while appending discovery warnings", () => {
    expect(
      buildCursorProviderSnapshot({
        checkedAt: "2026-01-01T00:00:00.000Z",
        cursorSettings: {
          ...baseCursorSettings,
          customModels: ["claude-sonnet-4-6"],
        },
        parsed: {
          version: "2026.04.09-f2b0fcd",
          status: "error",
          auth: { status: "unauthenticated" },
          message: "Cursor Agent is not authenticated. Run `agent login` and try again.",
        },
        discoveryWarning: cursorAcpDiscoveryFailedMessage,
      }),
    ).toMatchObject({
      status: "error",
      message: `Cursor Agent is not authenticated. Run \`agent login\` and try again. ${cursorAcpDiscoveryFailedMessage}`,
      models: [
        {
          slug: "claude-sonnet-4-6",
          isCustom: true,
        },
      ],
    });
  });
});
