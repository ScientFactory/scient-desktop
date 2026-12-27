import { parse as parseYamlDocument } from "yaml";

import type { AgentSkillMetadata } from "./model.ts";

const MAX_SKILL_DOCUMENT_BYTES = 256 * 1024;
export const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const SKILL_NAME_PATTERN = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u;

/** One spelling of a skill name: Unicode writes `é` as one character or as two. */
export const normalizeSkillName = (name: string): string => name.trim().normalize("NFKC");

/**
 * The Agent Skills name rule (agentskills.io/specification): 1-64 lowercase Unicode letters and
 * digits, with single hyphens between them. Checked on the normalized name, as Scient Agent does.
 */
export const isSkillName = (name: string): boolean =>
  Array.from(name).length <= 64 &&
  name === name.toLowerCase() &&
  name === normalizeSkillName(name) &&
  SKILL_NAME_PATTERN.test(name);

export interface ParsedSkillDocument {
  readonly metadata: AgentSkillMetadata;
  readonly instructions: string;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- @scientfactory/scient-skills has no Effect runtime; this is a local validation throw.
class SkillDocumentError extends Error {
  override readonly name = "SkillDocumentError";
}

function optionalTrimmedString(
  record: Readonly<Record<string, unknown>>,
  key: string,
  maximumLength: number,
): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new SkillDocumentError(`SKILL.md frontmatter field '${key}' must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maximumLength) {
    throw new SkillDocumentError(
      `SKILL.md frontmatter field '${key}' must contain 1 to ${maximumLength} characters.`,
    );
  }
  return trimmed;
}

function parseMetadata(value: unknown): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new SkillDocumentError("SKILL.md metadata must be a string-to-string mapping.");
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      throw new SkillDocumentError("SKILL.md metadata must be a string-to-string mapping.");
    }
    result[key] = entry;
  }
  return result;
}

/** Parse the current Agent Skills format without treating `allowed-tools` as permission. */
export function parseSkillDocument(contents: string, directoryName: string): ParsedSkillDocument {
  if (Buffer.byteLength(contents, "utf8") > MAX_SKILL_DOCUMENT_BYTES) {
    throw new SkillDocumentError("SKILL.md exceeds the 256 KiB instruction limit.");
  }
  const match = FRONTMATTER_PATTERN.exec(contents);
  if (!match) {
    throw new SkillDocumentError("SKILL.md requires YAML frontmatter.");
  }

  let frontmatter: unknown;
  try {
    frontmatter = parseYamlDocument(match[1] ?? "");
  } catch {
    throw new SkillDocumentError("SKILL.md frontmatter is not valid YAML.");
  }
  if (typeof frontmatter !== "object" || frontmatter === null || Array.isArray(frontmatter)) {
    throw new SkillDocumentError("SKILL.md frontmatter must be a mapping.");
  }
  const record = frontmatter as Record<string, unknown>;
  const name = normalizeSkillName(optionalTrimmedString(record, "name", 512) ?? "");
  if (!isSkillName(name)) {
    throw new SkillDocumentError(
      "Skill name must be at most 64 lowercase letters or digits, without consecutive hyphens.",
    );
  }
  if (name !== normalizeSkillName(directoryName)) {
    throw new SkillDocumentError("Skill name must match its parent directory name.");
  }
  const description = optionalTrimmedString(record, "description", 1_024);
  if (description === undefined) {
    throw new SkillDocumentError("Skill description is required.");
  }
  const instructions = contents.slice(match[0].length).trim();
  if (instructions.length === 0) {
    throw new SkillDocumentError("SKILL.md has no instructions after its frontmatter.");
  }

  const license = optionalTrimmedString(record, "license", 500);
  const compatibility = optionalTrimmedString(record, "compatibility", 500);
  const allowedTools = optionalTrimmedString(record, "allowed-tools", 2_048);
  const metadata = parseMetadata(record.metadata);
  return {
    metadata: {
      name,
      description,
      ...(license === undefined ? {} : { license }),
      ...(compatibility === undefined ? {} : { compatibility }),
      ...(metadata === undefined ? {} : { metadata }),
      ...(allowedTools === undefined ? {} : { allowedTools }),
    },
    instructions,
  };
}
