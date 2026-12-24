import type { AgentPluginNote } from "@t3tools/contracts/scient/extensions";
import type { useGT } from "gt-react";

type Gt = ReturnType<typeof useGT>;

const componentLabel = (gt: Gt, component: "mcp" | "hooks" | "skills") =>
  component === "mcp" ? gt`MCP servers` : component === "hooks" ? gt`Hooks` : gt`Skills`;

/** One sentence for a package note: what Scient leaves out, and why. */
export function agentPluginNoteText(gt: Gt, note: AgentPluginNote): string {
  switch (note.kind) {
    case "field-ignored":
      return gt`plugin.json field “${{ field: note.field }}” is not part of the format; it is ignored.`;
    case "component-off": {
      const part = componentLabel(gt, note.component);
      const file = note.component === "skills" ? "skills" : `${note.component}.json`;
      switch (note.reason) {
        case "wrong-kind":
          return note.component === "skills"
            ? gt`${{ part }} are off: “skills” is a file, not a folder.`
            : gt`${{ part }} are off: ${{ file }} is a folder, not a file.`;
        case "not-json":
          return gt`${{ part }} are off: ${{ file }} is not a JSON object.`;
        case "no-schema":
          return gt`${{ part }} are off: ${{ file }} names no Agent Plugins $schema.`;
        case "other-version":
          return gt`${{ part }} are off: ${{ file }} targets Agent Plugins ${{ version: note.version ?? "" }}, not the version plugin.json targets.`;
        case "bad-shape":
          return gt`${{ part }} are off: ${{ file }} holds fields the format does not define.`;
      }
      break;
    }
    case "server-skipped": {
      const server = note.server;
      switch (note.reason) {
        case "not-an-object":
          return gt`MCP server “${{ server }}” is not an object; it is skipped.`;
        case "extensions":
          return gt`MCP server “${{ server }}” has an invalid “extensions” field; it is skipped.`;
        case "fields":
          return gt`MCP server “${{ server }}” has a field its type does not take; it is skipped.`;
        case "command":
          return gt`MCP server “${{ server }}” needs “command” to be a program name or a ./ path inside the plugin; it is skipped.`;
        case "args":
          return gt`MCP server “${{ server }}” has arguments that are not all text; it is skipped.`;
        case "env":
          return gt`MCP server “${{ server }}” has environment values that are not all text; it is skipped.`;
        case "reserved-env":
          return gt`MCP server “${{ server }}” sets PLUGIN_ROOT or PLUGIN_DATA, which the agent provides; it is skipped.`;
        case "cwd":
          return gt`MCP server “${{ server }}” has a working folder outside the plugin or its data folder; it is skipped.`;
        case "url":
          return gt`MCP server “${{ server }}” needs an https address (http only on this computer); it is skipped.`;
        case "headers":
          return gt`MCP server “${{ server }}” has invalid or repeated headers; it is skipped.`;
        case "type":
          return gt`MCP server “${{ server }}” has an unknown type; it is skipped.`;
      }
      break;
    }
    case "hook-skipped": {
      const event = note.event;
      switch (note.reason) {
        case "unknown-event":
          return gt`Hook event “${{ event }}” is not an Agent Plugins event; it is skipped.`;
        case "no-handlers":
          return gt`Hook event “${{ event }}” has no handlers; it is skipped.`;
        case "invalid-handler":
          return gt`A “${{ event }}” hook handler is invalid; it is skipped.`;
      }
      break;
    }
    case "link-left-out": {
      const path = note.path;
      const reason =
        note.reason === "outside"
          ? gt`Scient skipped “${{ path }}” because it points outside the plugin folder.`
          : note.reason === "broken"
            ? gt`Scient skipped “${{ path }}” because the link is broken.`
            : gt`Scient skipped “${{ path }}” because the link creates a loop.`;
      if (note.more === 0) return reason;
      return note.more === 1
        ? gt`${{ reason }} Scient skipped one more link for the same reason.`
        : gt`${{ reason }} Scient skipped ${{ count: note.more }} more links for the same reason.`;
    }
    case "skill-name-taken": {
      const skill = note.skill;
      if (note.holder === "scient")
        return gt`The built-in skill “${{ skill }}” takes priority over this plugin’s skill.`;
      if (note.holder === "personal")
        return gt`You already added a skill named “${{ skill }}”. This plugin’s skill will become available when the name is free.`;
      return gt`“${{ plugin: note.plugin ?? "" }}” already provides “${{ skill }}”. This plugin’s skill will become available when the name is free.`;
    }
    case "server-not-connected": {
      const server = note.server;
      if (note.reason === "not-in-file")
        return gt`“${{ server }}” is off because it is missing from mcp.json. Reinstall the plugin to restore it.`;
      if (note.reason === "no-connector")
        return gt`“${{ server }}” has no connector. Reinstall the plugin to add it again.`;
      return gt`“${{ server }}” uses the same address as “${{ connector: note.connector ?? "" }}”. Scient kept the existing connector.`;
    }
    case "skill-left-out":
      return note.reason === "duplicate"
        ? gt`Skill “${{ skill: note.skill }}” repeats another skill's name; it is left out.`
        : gt`Skill “${{ skill: note.skill }}” is not a valid Agent Skill; it is left out.`;
    case "server-not-carried":
      return note.reason === "sse"
        ? gt`MCP server “${{ server: note.server }}” uses SSE, which Scient's connectors do not carry. An agent with its own copy of the plugin may support it.`
        : gt`MCP server “${{ server: note.server }}” has the same address as another server in this plugin; Scient adds one connector for both.`;
    default:
      note satisfies never;
  }
  return gt`Scient skipped part of this plugin.`;
}
