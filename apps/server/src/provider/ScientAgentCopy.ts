/**
 * The one place where upstream agent copy becomes Scient copy. Instructions and
 * MCP tool text stay upstream's exact words; this module renames them and
 * applies the few deliberate differences below. Compatibility identifiers
 * (`t3-thread://`, `T3_ACP_MCP_*`) pass through unchanged.
 */
export const SCIENT_PRODUCT_NAME = "Scient";

/**
 * Upstream sentences that are false for Scient, replaced verbatim. A rule that
 * no longer matches upstream text fails the agent-copy test.
 */
const SCIENT_AGENT_COPY_DIFFERENCES: ReadonlyArray<readonly [string, string]> = [
  // Both the built-in browser and shared Chrome tabs use the preview tools.
  [
    "When browser work was asked, `preview_*` is the browser you share with the user:",
    "For browser requests use `preview_*` (Scient by default or shared Chrome).",
  ],
  ["Switch browsers only if", "Leave preview only if"],
  // Scient offers no T3 Connect tunnel; a webhook needs the environment's own public URL.
  [
    "(creation only, with T3 Connect and run permission; else in Settings)",
    "(creation only, given run permission and a public URL for this environment, such as through Tailscale or the user's own HTTPS proxy; else in Settings)",
  ],
  [
    "Creation may omit it without T3 Connect remote access or run permission.",
    "Creation may omit it without run permission or a public URL for this environment.",
  ],
  // API keys and tokens go into Scient Accounts; request_secret stays for codes used once.
  [
    "only the user can give: call `request_secret`, not a chat ask or a handoff.",
    "only the user can give: use its account from `scient_accounts_list`; if none, `scient_account_add` for a key or token, `request_secret` for a one-time code, not a chat ask or a handoff.",
  ],
  ["Asked how: call now.", "Asked how: ask now; API keys: `scient_account_add`."],
  // Services go through Scient connectors; settings MCP servers are only for explicit settings edits.
  [
    "Adding or changing an MCP server for T3 Code's agents: `t3_mcp_server_update`, never settings.json.",
    "Services: connectors; app MCP settings only if asked: `scient_mcp_server_update`, never settings.json.",
  ],
  // Scient chat renders chart and diagram fences inline.
  [
    "show any visual asked for here: pass an HTML file or inline HTML to `html_preview`, then `html_render`.",
    "show any visual asked for here: a fenced `mermaid`, `vega-lite` or `plotly` block when one fits, otherwise pass an HTML file or inline HTML to `html_preview`, then `html_render`.",
  ],
];

/** Rename upstream agent copy and apply Scient's deliberate differences. */
export function scientAgentCopy(text: string): string {
  let result = text;
  for (const [upstream, scient] of SCIENT_AGENT_COPY_DIFFERENCES)
    result = result.replaceAll(upstream, scient);
  return (
    result
      // Scient names upstream's thread reader `scient_thread_inspect`.
      .replaceAll(/\bt3_thread_read\b/g, "scient_thread_inspect")
      .replaceAll(/\bmcp__t3[-_]code__/g, "mcp__scient__")
      .replaceAll(/\bt3_(?=[a-z])/g, "scient_")
      .replaceAll(/\bt3-code\b/g, "scient")
      .replaceAll(/\bT3 Code\b/g, SCIENT_PRODUCT_NAME)
      // "T3 Connect" stays, so the agent-copy test catches it until a rule above covers it.
      .replaceAll(/(?<![\w./@-])T3(?!\w)(?! Connect\b)/g, SCIENT_PRODUCT_NAME)
  );
}

/** Rewrite every `description` and `title` string of a listed MCP tool, including its schemas. */
export function scientAgentToolCopy<T>(value: T): T {
  if (Array.isArray(value)) return value.map(scientAgentToolCopy) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      typeof entry === "string"
        ? key === "description" || key === "title"
          ? scientAgentCopy(entry)
          : entry
        : scientAgentToolCopy(entry),
    ]),
  ) as T;
}
