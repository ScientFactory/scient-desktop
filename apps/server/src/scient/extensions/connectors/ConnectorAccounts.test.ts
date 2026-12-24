import { expect, it } from "vite-plus/test";
import { ConnectorId } from "@t3tools/contracts/scient/extensions";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { choicesAfterMove, isWithheldIn, withProjectChoice } from "./ConnectorAccounts.ts";

it("keeps both addresses covered when an account moves and the removed copy expires", () => {
  const projectId = ProjectId.make("p");
  const original = {
    connectorId: ConnectorId.make("con_personal0001"),
    url: "https://example.org/mcp",
  };
  const work = { ...original, connectorId: ConnectorId.make("con_business0001") };
  const next = "https://example.org/mcp/v2";
  const records = [original, work];
  const choices = withProjectChoice({ choices: [], records }, work, projectId, true);
  for (const moving of records) {
    const updated = choicesAfterMove({ choices, records }, moving, next);
    const expired = { choices: updated, records: [original] };
    expect(isWithheldIn(original, projectId, expired)).toBe(true);
    expect(isWithheldIn({ ...original, url: next }, projectId, expired)).toBe(true);
    expect(isWithheldIn({ ...original, url: next }, ProjectId.make("other"), expired)).toBe(false);
  }
});

it("keeps both addresses covered when a project chooses either account after a move", () => {
  const projectId = ProjectId.make("p");
  const personal = {
    connectorId: ConnectorId.make("con_personal0001"),
    url: "https://example.org/mcp",
  };
  const work = { ...personal, connectorId: ConnectorId.make("con_business0001") };
  const moved = { ...work, url: "https://example.org/mcp/v2" };
  const records = [personal, work];
  const choices = withProjectChoice({ choices: [], records }, work, projectId, true);
  const view = {
    choices: choicesAfterMove({ choices, records }, work, moved.url),
    records: [personal, moved],
  };
  for (const [selected, excluded] of [
    [personal, moved],
    [moved, personal],
  ] as const) {
    const updated = { ...view, choices: withProjectChoice(view, selected, projectId, true) };
    expect(isWithheldIn(selected, projectId, updated)).toBe(false);
    expect(isWithheldIn(excluded, projectId, updated)).toBe(true);
    const cleared = { ...updated, choices: withProjectChoice(updated, selected, projectId, false) };
    expect(isWithheldIn(excluded, projectId, cleared)).toBe(false);
  }
});
