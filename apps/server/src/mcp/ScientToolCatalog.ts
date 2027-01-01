import type * as Tool from "effect/ai/Tool";

import { CustomModelsToolkit } from "../scient/customModels/agent/tools.ts";
import { ThreadSectionsToolkit } from "../scient/threadSections/tools.ts";
import { scientTools } from "./ScientOperationCatalog.ts";
import { resolveToolFacts, type ToolFacts } from "./ScientToolFacts.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import { DeviceToolkit } from "./toolkits/device/tools.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { FeedbackToolkit } from "./toolkits/feedback/tools.ts";
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import { HtmlToolkit } from "./toolkits/html/tools.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { PreviewToolkit } from "./toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "./toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { WhatsAppToolkit } from "./toolkits/whatsapp/tools.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";

/** Every non-proxy Scient MCP tool (all host toolkits + all Scient operation toolkits). */
export const SCIENT_CATALOG_TOOLS: ReadonlyArray<Tool.Any> = [
  ...Object.values(OrchestratorToolkit.tools),
  ...Object.values(WorkflowToolkit.tools),
  ...Object.values(ThreadToolkit.tools),
  ...Object.values(ThreadSectionsToolkit.tools),
  ...Object.values(AttachmentToolkit.tools),
  ...Object.values(ProjectToolkit.tools),
  ...Object.values(EnvironmentToolkit.tools),
  ...Object.values(ThemeToolkit.tools),
  ...Object.values(HomeWidgetToolkit.tools),
  ...Object.values(CustomModelsToolkit.tools),
  ...Object.values(PreviewToolkit.tools),
  ...Object.values(PreviewControlsToolkit.tools),
  ...Object.values(WorktreeToolkit.tools),
  ...Object.values(PullRequestsToolkit.tools),
  ...Object.values(IssuesToolkit.tools),
  ...Object.values(HtmlToolkit.tools),
  ...Object.values(DeviceToolkit.tools),
  ...Object.values(WhatsAppToolkit.tools),
  ...Object.values(MessageToolkit.tools),
  ...Object.values(FeedbackToolkit.tools),
  ...scientTools,
];

export const SCIENT_TOOL_FACTS: ReadonlyMap<string, ToolFacts> = new Map(
  SCIENT_CATALOG_TOOLS.map((tool) => [tool.name, resolveToolFacts(tool)] as const),
);

/**
 * Claude read-only sandbox allowlist: every Scient tool whose effect is `read` or `thread-post`
 * (they change no files). Derived directly from `ScientToolFacts`.
 */
export const CLAUDE_READ_ONLY_SCIENT_MCP_TOOLS: ReadonlyArray<string> = SCIENT_CATALOG_TOOLS.filter(
  (tool) => {
    const facts = SCIENT_TOOL_FACTS.get(tool.name)!;
    return facts.effect === "read" || facts.effect === "thread-post";
  },
)
  .map((tool) => `mcp__scient__${tool.name}`)
  .toSorted();
