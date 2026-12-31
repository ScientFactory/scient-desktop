import * as Context from "effect/Context";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";

import { ScientOperation } from "./ScientOperationTool.ts";

// `read`: changes nothing of the user's and sends nothing new (Scient bookkeeping, caches, thread
// scratch files, and resuming already-requested work allowed when declared with its reason).
// `thread-post`: posts to chat only. `workspace-write`: changes user/Scient state.
// `external-write`: acts on a third party or another agent on the user's behalf.
export type ToolEffect = "read" | "thread-post" | "workspace-write" | "external-write";
export type ToolApproval = "none" | "ask";
export type ToolLoad = "core" | "deferred";
export type ToolAccessKind = "read" | "write" | "ambiguous";

export interface ToolFacts {
  readonly effect: ToolEffect;
  readonly approval: ToolApproval;
  readonly load: ToolLoad;
  readonly blocksOnPerson: boolean;
  readonly blocksOnThread: boolean;
  readonly openWorld: boolean;
  readonly destructive: boolean;
}

export interface ToolFactsDeclaration {
  readonly effect?: ToolEffect;
  readonly approval?: ToolApproval;
  readonly load?: ToolLoad;
  readonly blocksOnPerson?: boolean;
  readonly blocksOnThread?: boolean;
  readonly openWorld?: boolean;
  readonly destructive?: boolean;
}

export interface DerivedMcpAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly openWorldHint: boolean;
}

/**
 * Single source of truth for Scient MCP tool facts that cannot be defaulted from existing
 * annotations and wrappers alone: every `actsAsCaller`/`either` tool's effect, every `core`
 * up-front tool, every person/thread blocking tool, the three `thread-post` tools, and explicit
 * `openWorld` / `approval` / race-audit decisions.
 */
export const SCIENT_TOOL_FACT_DECLARATIONS: Readonly<Record<string, ToolFactsDeclaration>> = {
  // Core up-front orchestration & thread tools
  orchestrator_capabilities: { effect: "read", load: "core", openWorld: false },
  delegate_task: {
    effect: "external-write",
    approval: "ask",
    load: "core",
    blocksOnThread: true,
    openWorld: true,
    destructive: true,
  },
  // Marks delegated child completion delivered, so it stays non-read-only; local-only so no Auto prompt.
  task_status: { effect: "workspace-write", approval: "none", load: "core", openWorld: false },
  task_cancel: { effect: "workspace-write", approval: "ask", openWorld: false },
  // Only registers awaited background task IDs on the caller's thread; required in Claude Plan mode.
  scient_background_wait: { effect: "read", load: "core", openWorld: false },
  schedule_task: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  request_secret: {
    effect: "workspace-write",
    approval: "ask",
    load: "core",
    blocksOnPerson: true,
    openWorld: false,
  },
  create_threads: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  // Marks delegated child completion delivered, so it stays non-read-only; local-only so no Auto prompt.
  scient_thread_inspect: {
    effect: "workspace-write",
    approval: "none",
    load: "core",
    openWorld: false,
  },
  scient_thread_wait: { effect: "read", blocksOnThread: true, openWorld: false },
  scient_environment_links: { effect: "read", openWorld: true },
  scient_environment_unlink: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  scient_workflow: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  scient_thread_configure: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_thread_transfer: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_thread_organize: {
    effect: "workspace-write",
    approval: "ask",
    load: "core",
    openWorld: false,
  },
  // Can let other people ask in a chat, with a thread's permissions.
  whatsapp_connection: { effect: "external-write", approval: "ask", openWorld: true },
  scient_pending_request: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  scient_queue: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_thread_launch: {
    effect: "external-write",
    approval: "ask",
    load: "core",
    openWorld: true,
    destructive: true,
  },

  // Thread-post tools: change no workspace files, stay non-read-only, no Auto prompt, allowed in Claude read-only.
  send_to_user: { effect: "thread-post", approval: "none", load: "core", openWorld: false },
  html_render: { effect: "thread-post", approval: "none", load: "core", openWorld: false },
  // Renders the agent's own page off-screen. Its scripts may load or post to public sites (the
  // renderer blocks local addresses); upstream T3 allows it in read-only chats, and it stays a
  // read so showing a chart never prompts.
  html_preview: { effect: "read", openWorld: true },
  scient_submit_output: { effect: "thread-post", approval: "none", openWorld: false },

  // Preview, device, worktree, feedback & proxy tools
  preview_status: { effect: "read", openWorld: true },
  preview_dialog: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  preview_open: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  preview_navigate: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  preview_resize: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  preview_set_appearance: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  // save=true writes a PNG to disk and snapshotting refreshes browser aria-refs, so it stays non-read-only.
  preview_snapshot: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  preview_act: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  preview_evaluate: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  preview_recording_start: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  preview_recording_stop: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  scient_preview_close: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_worktree_handoff: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  device_open: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  device_close: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
  t3_feedback: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: false,
  },
  tool_search: { effect: "read", openWorld: false },
  tool_call: { effect: "external-write", approval: "ask", openWorld: false, destructive: true },

  // Scient operation tools: core load, person-wait, and explicit local/external boundaries
  scient_compute_run: {
    effect: "external-write",
    approval: "ask",
    load: "core",
    openWorld: true,
    destructive: false,
  },
  scient_compute_run_file: {
    effect: "external-write",
    approval: "ask",
    load: "core",
    openWorld: true,
    destructive: false,
  },
  scient_skills_list: { effect: "read", load: "core", openWorld: false },
  scient_skill_load: { effect: "read", load: "core", openWorld: false },
  scient_paper_get: {
    effect: "external-write",
    approval: "ask",
    load: "core",
    openWorld: true,
    destructive: false,
  },
  scient_personal_details: { effect: "read", openWorld: false },
  scient_accounts_list: { effect: "read", openWorld: false },
  // Reads that keep Scient's own bookkeeping (reviewed 2026-12-05; see ToolEffect "read").
  // Resumes papers already queued when a restart interrupted the queue, so publishers are reached.
  scient_papers_status: { effect: "read", openWorld: true },
  // Opens the account's site in a hidden tab and records who is signed in; changes no account.
  scient_account_check: { effect: "read", openWorld: true },
  // Saves a response body too large to return inline as a scratch file under the thread.
  preview_network: { effect: "read", openWorld: false },
  // Export a Google file through the person's tab; a large result is a scratch file under the thread.
  google_sheet_read: { effect: "read", openWorld: true },
  google_doc_read: { effect: "read", openWorld: true },
  // Re-links a connection record to a restored folder; the project and Overleaf are untouched.
  scient_overleaf_status: { effect: "read", openWorld: false },
  // The project Library backend caches extracted PDF text on first read.
  scient_sources_search: { effect: "read", openWorld: false },
  scient_sources_read_text: { effect: "read", openWorld: false },
  scient_sources_quote_check: { effect: "read", openWorld: false },
  scient_account_credentials: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_account_browser_session: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_account_manage: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_browser_profiles: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_account_add: {
    effect: "external-write",
    approval: "ask",
    blocksOnPerson: true,
    openWorld: true,
    destructive: false,
  },
  scient_account_sign_in: {
    effect: "external-write",
    approval: "ask",
    blocksOnPerson: true,
    openWorld: true,
    destructive: false,
  },
  scient_connector_setup: {
    effect: "workspace-write",
    approval: "ask",
    blocksOnPerson: true,
    openWorld: false,
  },
  scient_connector_add: {
    effect: "external-write",
    approval: "ask",
    blocksOnPerson: true,
    openWorld: true,
    destructive: false,
  },
  scient_connector_control: {
    effect: "external-write",
    approval: "ask",
    blocksOnPerson: true,
    openWorld: true,
    destructive: false,
  },
  scient_connector_copy: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_connector_save: { effect: "workspace-write", approval: "ask", openWorld: false },
  scient_transcription_start: {
    effect: "external-write",
    approval: "ask",
    openWorld: true,
    destructive: true,
  },
};

export const SCIENT_CORE_TOOLS: ReadonlyArray<string> = Object.entries(
  SCIENT_TOOL_FACT_DECLARATIONS,
)
  .filter(([, facts]) => facts.load === "core")
  .map(([name]) => name);

export const SCIENT_PERSON_WAIT_TOOLS: ReadonlyArray<string> = Object.entries(
  SCIENT_TOOL_FACT_DECLARATIONS,
)
  .filter(([, facts]) => facts.blocksOnPerson === true)
  .map(([name]) => name);

export const SCIENT_CODEX_DIRECT_ONLY_TOOLS: ReadonlyArray<string> = [
  ...Object.entries(SCIENT_TOOL_FACT_DECLARATIONS)
    .filter(([, facts]) => facts.blocksOnThread === true)
    .map(([name]) => name)
    // Keep scient_thread_wait before delegate_task to preserve existing config ordering.
    .toSorted((a, b) => (a === "scient_thread_wait" ? -1 : b === "scient_thread_wait" ? 1 : 0)),
  ...SCIENT_PERSON_WAIT_TOOLS,
];

export function resolveToolFacts(
  tool: Tool.Any,
  options?: { readonly accessKind?: ToolAccessKind | undefined },
): ToolFacts {
  const declaration = SCIENT_TOOL_FACT_DECLARATIONS[tool.name];
  const accessKind = options?.accessKind;
  if (accessKind === "ambiguous" && declaration?.effect === undefined) {
    throw new Error(
      `MCP tool "${tool.name}" uses an ambiguous access wrapper and must declare an explicit effect in SCIENT_TOOL_FACT_DECLARATIONS.`,
    );
  }

  const explicitReadonly = Context.getOrUndefined(tool.annotations, Tool.Readonly);
  const explicitDestructive = Context.getOrUndefined(tool.annotations, Tool.Destructive);
  const explicitOpenWorld = Context.getOrUndefined(tool.annotations, Tool.OpenWorld);
  const operation = Context.getOrUndefined(tool.annotations, ScientOperation);

  // Only count an explicit openWorld annotation; Effect defaults Tool.OpenWorld to true.
  const openWorld = declaration?.openWorld ?? explicitOpenWorld === true;

  const effect: ToolEffect =
    declaration?.effect ??
    (explicitReadonly === true ? "read" : openWorld ? "external-write" : "workspace-write");

  if (accessKind === "write" && (effect === "read" || effect === "thread-post")) {
    throw new Error(
      `MCP tool "${tool.name}" has a write access wrapper and cannot declare effect "${effect}".`,
    );
  }
  if (operation !== undefined) {
    const caps = operation.requiredCapabilities;
    if (caps.includes("sources:write") && effect === "read") {
      throw new Error(
        `Scient tool "${tool.name}" requires "sources:write" and cannot declare effect "read".`,
      );
    }
    if (
      caps.length === 1 &&
      (caps[0] === "sources:read" || caps[0] === "skills:read" || caps[0] === "threads:read") &&
      effect !== "read"
    ) {
      throw new Error(
        `Scient tool "${tool.name}" requires only "${caps[0]}" and must declare effect "read".`,
      );
    }
  }

  const approval: ToolApproval =
    declaration?.approval ??
    (effect === "read" || effect === "thread-post"
      ? "none"
      : openWorld
        ? "ask"
        : explicitDestructive === false
          ? "none"
          : "ask");

  if (effect === "read" && approval !== "none") {
    throw new Error(`Read-only MCP tool "${tool.name}" must have approval "none".`);
  }
  if (effect === "thread-post" && (approval !== "none" || openWorld)) {
    throw new Error(
      `Thread-post MCP tool "${tool.name}" must have approval "none" and openWorld false.`,
    );
  }
  if (effect !== "read" && approval === "none" && openWorld) {
    throw new Error(
      `Non-read-only MCP tool "${tool.name}" with openWorld true cannot have approval "none" (Codex Auto prompts on openWorld writes).`,
    );
  }

  const destructive =
    effect === "read" || approval === "none"
      ? false
      : openWorld
        ? (declaration?.destructive ?? explicitDestructive ?? true)
        : true;

  if (approval === "none" && declaration?.destructive === true) {
    throw new Error(`MCP tool "${tool.name}" with approval "none" cannot be destructive.`);
  }

  return {
    effect,
    approval,
    load: declaration?.load ?? "deferred",
    blocksOnPerson: declaration?.blocksOnPerson ?? false,
    blocksOnThread: declaration?.blocksOnThread ?? false,
    openWorld,
    destructive,
  };
}

export function deriveMcpAnnotations(facts: ToolFacts): DerivedMcpAnnotations {
  return {
    readOnlyHint: facts.effect === "read",
    destructiveHint: facts.destructive,
    openWorldHint: facts.openWorld,
  };
}

/** Codex's Auto MCP approval mode skips a prompt only for read-only or non-destructive closed-world tools. */
export function codexAutoPrompts(annotations: {
  readonly readOnlyHint?: boolean | undefined;
  readonly destructiveHint?: boolean | undefined;
  readonly openWorldHint?: boolean | undefined;
}): boolean {
  const readOnly = annotations.readOnlyHint === true;
  const destructive = annotations.destructiveHint ?? true;
  const openWorld = annotations.openWorldHint ?? true;
  return !readOnly && (destructive || openWorld);
}

export function applyToolFactsToMcpTool(
  mcpTool: McpSchema.Tool,
  tool: Tool.Any,
  options?: { readonly accessKind?: ToolAccessKind | undefined },
): McpSchema.Tool {
  const facts = resolveToolFacts(tool, options);
  const derived = deriveMcpAnnotations(facts);
  const baseMeta = mcpTool._meta === undefined ? undefined : { ...mcpTool._meta };
  let meta: Record<string, unknown> | undefined = baseMeta;
  if (facts.load === "core") {
    meta = { ...meta, "anthropic/alwaysLoad": true };
  } else if (meta !== undefined && "anthropic/alwaysLoad" in meta) {
    delete meta["anthropic/alwaysLoad"];
    if (Object.keys(meta).length === 0) meta = undefined;
  }
  return new McpSchema.Tool({
    ...mcpTool,
    annotations: {
      ...mcpTool.annotations,
      readOnlyHint: derived.readOnlyHint,
      destructiveHint: derived.destructiveHint,
      openWorldHint: derived.openWorldHint,
    },
    ...(meta === undefined ? {} : { _meta: meta }),
  });
}
