import {
  SCIENT_MCP_TOOLS,
  scientSkillDisplayName,
} from "@t3tools/shared/scientMcpToolPresentation";
import type { T3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { msg, part, select, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

type ActivityStatus = "inProgress" | "completed" | "failed" | "declined" | "stopped" | "other";

// Whole sentences with the skill's name as a variable, so each language orders them itself.
type SkillValues = { status: ActivityStatus; skill: string };
type SkillSentence = (values: SkillValues) => string | Msg;
const SKILL_SENTENCES: ReadonlyMap<T3McpToolDefinition | undefined, SkillSentence> = new Map([
  [
    SCIENT_MCP_TOOLS.t3_skill_load,
    ({ status, skill }: SkillValues) =>
      msg`${select(
        { status },
        {
          inProgress: part`Loading ${{ skill }}`,
          completed: part`Used ${{ skill }}`,
          failed: part`Failed to load ${{ skill }}`,
          declined: part`Declined to load ${{ skill }}`,
          stopped: part`Stopped loading ${{ skill }}`,
          other: part`Loading ${{ skill }}`,
        },
      )}`,
  ],
  [
    SCIENT_MCP_TOOLS.t3_skill_save,
    ({ status, skill }: SkillValues) =>
      msg`${select(
        { status },
        {
          inProgress: part`Saving ${{ skill }}`,
          completed: part`Saved ${{ skill }}`,
          failed: part`Failed to save ${{ skill }}`,
          declined: part`Declined to save ${{ skill }}`,
          stopped: part`Stopped saving ${{ skill }}`,
          other: part`Saving ${{ skill }}`,
        },
      )}`,
  ],
  [
    SCIENT_MCP_TOOLS.t3_skill_read,
    ({ status, skill }: SkillValues) =>
      msg`${select(
        { status },
        {
          inProgress: part`Reading ${{ skill }}`,
          completed: part`Read ${{ skill }}`,
          failed: part`Failed to read ${{ skill }}`,
          declined: part`Declined to read ${{ skill }}`,
          stopped: part`Stopped reading ${{ skill }}`,
          other: part`Reading ${{ skill }}`,
        },
      )}`,
  ],
  [
    SCIENT_MCP_TOOLS.t3_skill_read_resource,
    ({ status, skill }: SkillValues) =>
      msg`${select(
        { status },
        {
          inProgress: part`Reading a file of ${{ skill }}`,
          completed: part`Read a file of ${{ skill }}`,
          failed: part`Failed to read a file of ${{ skill }}`,
          declined: part`Declined to read a file of ${{ skill }}`,
          stopped: part`Stopped reading a file of ${{ skill }}`,
          other: part`Reading a file of ${{ skill }}`,
        },
      )}`,
  ],
]);

/** A Scient skill tool's work-log row, naming the skill its input names. */
export function scientSkillActivityLabel(
  definition: T3McpToolDefinition,
  input: Record<string, unknown> | null,
  status: ActivityStatus,
  resolve: M,
): string | undefined {
  const sentence = SKILL_SENTENCES.get(definition);
  if (sentence === undefined) return undefined;
  const skill = scientSkillDisplayName(input);
  return skill === null ? undefined : resolve(sentence({ status, skill }));
}
