/**
 * Agent tools that show a person a card or a sign-in and wait on them. Their call succeeds
 * whatever the person did, so `mcp.tool.invoked`'s `outcome: ok` alone cannot tell a saved key
 * from a declined card; `answer` says which, from the result's closed status.
 */
const ANSWER_FIELDS: Readonly<Record<string, string>> = {
  scient_account_add: "status",
  request_secret: "status",
  scient_account_sign_in: "outcome",
};

/** Every status those tools return (their result schemas); anything else is not an answer. */
const TOOL_ANSWERS: ReadonlySet<string> = new Set([
  // A card or sign-in the person answered, or one that ended without them.
  "saved",
  "declined",
  "cancelled",
  "timed_out",
  // Accounts already had it, or it lives elsewhere, so no card was shown.
  "exists",
  "signed-in",
  "turned_off",
  "linked",
  "choose",
  "unavailable",
  // A sign-in on the agent's tab that still waits on the person, or failed.
  "needs-user",
  "password-rejected",
  "code-rejected",
  "limited",
  "failed",
]);

/** Answers that come from the person; the rest were settled before any card was shown. */
const PERSON_ANSWERS: ReadonlySet<string> = new Set([
  "saved",
  "declined",
  "cancelled",
  "timed_out",
  "signed-in",
]);

const ACCOUNT_KINDS: Readonly<Record<string, string>> = {
  "api-key": "api_key",
  website: "website",
  university: "university",
};

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;

export interface ToolAnswer {
  readonly answer: string;
  /** Whether the person saw a card: an agent passing a value it already had shows none. */
  readonly cardShown?: boolean;
  readonly accountKind?: string;
}

/**
 * The answer a person-facing tool's result reports: a closed status, never a value, a name or a
 * site. Undefined for other tools and for results without a known status.
 */
export function toolAnswer(tool: string, args: unknown, content: unknown): ToolAnswer | undefined {
  const field = ANSWER_FIELDS[tool];
  if (field === undefined) return undefined;
  const status = fieldOf(content, field);
  if (typeof status !== "string" || !TOOL_ANSWERS.has(status)) return undefined;
  // A value the agent already had (pasted in chat, or a key it created) is saved without a card.
  const valuePassed = fieldOf(args, "value") !== undefined;
  if (tool === "request_secret") return { answer: status, cardShown: !valuePassed };
  if (tool === "scient_account_add") {
    const kind = fieldOf(args, "kind");
    const accountKind = ACCOUNT_KINDS[typeof kind === "string" ? kind : "api-key"];
    return {
      answer: status,
      cardShown: PERSON_ANSWERS.has(status) && !(accountKind === "api_key" && valuePassed),
      ...(accountKind === undefined ? {} : { accountKind }),
    };
  }
  return { answer: status };
}
