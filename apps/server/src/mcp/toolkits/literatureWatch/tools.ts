import {
  LiteratureWatchBriefing,
  LiteratureWatchBriefingSummary,
  LiteratureWatchCandidate,
  LiteratureWatchDefinition,
  LiteratureWatchEvidence,
  LiteratureWatchInstructions,
  LiteratureWatchLastRun,
  LiteratureWatchQueries,
  LiteratureWatchServiceProbe,
  LiteratureWatchServiceRun,
  LiteratureWatchSettingsPatch,
  ScientSourceActor,
} from "@scientfactory/scient-sources";
import {
  ScientLiteratureWatchChangeResult,
  ScientLiteratureWatchPaperChange,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import { WorkspaceBindingResolver } from "../../../scient/projectScope/WorkspaceBindingResolver.ts";
import { ScientOperation } from "../../ScientOperationTool.ts";
import { ScientSourcesToolError } from "../sources/tools.ts";

const dependencies = [AgentInvocationContext.AgentInvocationContext, WorkspaceBindingResolver];
const Id = Schema.String.check(Schema.isNonEmpty());
const Line = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(600));

const operation = (id: string, write: boolean) => ({
  id,
  scope: "workspace" as const,
  requiredCapabilities: write
    ? (["sources:read", "sources:write"] as const)
    : (["sources:read"] as const),
});

const WatchSummary = Schema.Struct({
  watchId: Id,
  title: Schema.String,
  everyDays: Schema.Int,
  paused: Schema.Boolean,
  lastBriefingAt: Schema.optionalKey(Schema.String),
  briefings: Schema.Int,
  unread: Schema.Int,
});

const TriageExample = Schema.Struct({
  title: Schema.String,
  action: Schema.optionalKey(Schema.Literals(["kept", "dismissed"])),
  note: Schema.optionalKey(Schema.String),
  noteBy: Schema.optionalKey(ScientSourceActor),
});

export const ScientWatchesInput = Schema.Struct({
  watchId: Schema.optionalKey(Id),
  briefingId: Schema.optionalKey(Id),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
  probe: Schema.optionalKey(
    Schema.Struct({
      queries: LiteratureWatchQueries,
      days: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 90 }))),
    }),
  ),
});

export const ScientWatchesResult = Schema.Struct({
  watches: Schema.optionalKey(Schema.Array(WatchSummary)),
  watch: Schema.optionalKey(
    Schema.Struct({
      ...WatchSummary.fields,
      request: Schema.String,
      details: Schema.optionalKey(Schema.String),
      queries: LiteratureWatchQueries,
      settingsVersion: Id,
      covered: Schema.Record(Schema.String, Schema.String),
      lastRun: Schema.optionalKey(LiteratureWatchLastRun),
      briefingHistory: Schema.Array(LiteratureWatchBriefingSummary),
      recentTriage: Schema.Array(TriageExample),
      openRunId: Schema.optionalKey(Id),
    }),
  ),
  briefing: Schema.optionalKey(LiteratureWatchBriefing),
  total: Schema.optionalKey(Schema.Int),
  nextOffset: Schema.optionalKey(Schema.Int),
  probe: Schema.optionalKey(Schema.Array(LiteratureWatchServiceProbe)),
  issues: Schema.optionalKey(Schema.Array(Schema.String)),
});

const ScientWatchesTool = Tool.make("scient_watches", {
  description:
    "List literature watches, inspect one watch (watchId), read a briefing's papers (watchId + briefingId), or dry-run candidate database queries (probe) to check hit counts and sample titles before saving.",
  parameters: ScientWatchesInput,
  success: ScientWatchesResult,
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Read literature watches")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("sources.watches", false));

export const WatchManageInput = Schema.Struct({
  /** Required for every action except `create`. */
  watchId: Schema.optionalKey(Id),
  change: Schema.Union([
    Schema.Struct({
      action: Schema.Literal("create"),
      ...LiteratureWatchDefinition.fields,
      paused: Schema.optionalKey(Schema.Boolean),
      runNow: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({
      action: Schema.Literal("update"),
      ifMatch: Id,
      patch: LiteratureWatchSettingsPatch,
    }),
    Schema.Struct({
      action: Schema.Literals(["pause", "resume", "run-now"]),
    }),
    Schema.Struct({
      action: Schema.Literal("delete"),
      confirmDelete: Schema.Literal(true),
    }),
    ScientLiteratureWatchPaperChange,
    Schema.Struct({
      action: Schema.Literal("keep-many"),
      briefingId: Id,
      candidateIds: Schema.Array(Id).check(Schema.isMinLength(1), Schema.isMaxLength(40)),
    }),
  ]),
});

const ScientWatchManageTool = Tool.make("scient_watch_manage", {
  description:
    "Create, update, pause, resume, run, delete, or triage papers in a Literature Watch at the user's request (blocked during scheduled watch rounds). Probe queries with scient_watches first. For update, pass settingsVersion as ifMatch.",
  parameters: WatchManageInput,
  success: Schema.Struct({
    watchId: Schema.optionalKey(Id),
    created: Schema.optionalKey(Schema.Boolean),
    firstRunStarted: Schema.optionalKey(Schema.Boolean),
    ...ScientLiteratureWatchChangeResult.fields,
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Manage a literature watch")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("sources.watch.manage", true));

const TitleLine = Schema.Struct({
  id: Id,
  title: Schema.String,
  venue: Schema.optionalKey(Schema.String),
  published: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.Array(Schema.String)),
  noAbstract: Schema.optionalKey(Schema.Literal(true)),
  inLibrary: Schema.optionalKey(Schema.Literal(true)),
});

const ScientWatchRunTool = Tool.make("scient_watch_run", {
  description:
    "Start or resume a watch run. Page through all titles (offset -> nextOffset until allTitlesRead), then read abstracts with abstractsFor (up to 30). Pass fullAbstract=true (up to 10 ids) for finalists whose excerpt was cut.",
  parameters: Schema.Struct({
    watchId: Id,
    runId: Schema.optionalKey(Id),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    abstractsFor: Schema.optionalKey(
      Schema.Array(Id).check(Schema.isMinLength(1), Schema.isMaxLength(30)),
    ),
    fullAbstract: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    runId: Id,
    instructions: Schema.optionalKey(LiteratureWatchInstructions),
    services: Schema.Array(LiteratureWatchServiceRun),
    candidates: Schema.Int,
    alreadySeen: Schema.Int,
    titles: Schema.optionalKey(Schema.Array(TitleLine)),
    allTitlesRead: Schema.optionalKey(Schema.Boolean),
    nextOffset: Schema.optionalKey(Schema.Int),
    abstracts: Schema.optionalKey(Schema.Array(LiteratureWatchCandidate)),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Run a literature watch")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(ScientOperation, operation("sources.watch.run", true));

const ScientWatchPublishTool = Tool.make("scient_watch_publish", {
  description:
    "After all titles are read, publish picks in order of importance (or none) with an optional synthesis citing picked IDs like [c1] or [c1, c2]. Server enforces that abstract evidence was read via scient_watch_run.",
  parameters: Schema.Struct({
    watchId: Id,
    runId: Id,
    summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_400))),
    picks: Schema.Array(
      Schema.Struct({
        candidateId: Id,
        why: Line,
        details: Schema.Array(Line).check(Schema.isMaxLength(12)),
        evidence: LiteratureWatchEvidence,
      }),
    ).check(Schema.isMaxLength(40)),
  }),
  success: Schema.Struct({
    briefingId: Id,
    picks: Schema.Int,
    screened: Schema.Int,
    unscreened: Schema.optionalKey(Schema.Int),
  }),
  failure: ScientSourcesToolError,
  dependencies,
})
  .annotate(Tool.Title, "Publish a literature watch briefing")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(ScientOperation, operation("sources.watch.publish", true));

export const ScientLiteratureWatchToolkit = Toolkit.make(
  ScientWatchesTool,
  ScientWatchManageTool,
  ScientWatchRunTool,
  ScientWatchPublishTool,
);
