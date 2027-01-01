export interface ClaudeAuthStatus {
  readonly loggedIn: boolean;
}

const EXTERNAL_CLAUDE_ACCOUNT_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;
const EXTERNAL_CLAUDE_BACKEND_FLAGS = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
] as const;

function environmentValue(environment: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = environment[key]?.trim();
  return value ? value : undefined;
}

/** Whether provider configuration intentionally replaces first-party Claude account sign-in. */
export function hasExternalClaudeAccountConfiguration(environment: NodeJS.ProcessEnv): boolean {
  if (EXTERNAL_CLAUDE_ACCOUNT_KEYS.some((key) => environmentValue(environment, key))) {
    return true;
  }
  return EXTERNAL_CLAUDE_BACKEND_FLAGS.some((key) => {
    const value = environmentValue(environment, key)?.toLowerCase();
    return value !== undefined && !["0", "false", "no", "off"].includes(value);
  });
}

/** Decode the machine-readable result of `claude auth status --json`. */
export function decodeClaudeAuthStatus(output: string): ClaudeAuthStatus | undefined {
  try {
    const value = JSON.parse(output) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const loggedIn = (value as Record<string, unknown>).loggedIn;
    return typeof loggedIn === "boolean" ? { loggedIn } : undefined;
  } catch {
    return undefined;
  }
}

/** Only named configuration sources reported by this query can displace sign-in guidance. */
export function claudeAuthenticationOverride(
  account:
    | {
        readonly tokenSource?: string;
        readonly apiKeySource?: string;
      }
    | undefined,
) {
  if (!account) return undefined;
  const { apiKeySource, tokenSource } = account;
  // An explicit key outranks OAuth. A key saved by Console login does not.
  if (apiKeySource === "ANTHROPIC_API_KEY" || apiKeySource === "apiKeyHelper") return apiKeySource;
  if (apiKeySource && apiKeySource !== "none" && apiKeySource !== "/login managed key")
    return undefined;
  if (tokenSource === "CLAUDE_CODE_OAUTH_TOKEN" || tokenSource === "ANTHROPIC_AUTH_TOKEN")
    return tokenSource;
  return undefined;
}

export type ClaudeAuthenticationOverride = NonNullable<
  ReturnType<typeof claudeAuthenticationOverride>
>;

export function claudeOverrideFailureMessage(source: ClaudeAuthenticationOverride): string {
  if (source === "apiKeyHelper") {
    return "Claude could not authenticate. Check the API key returned by apiKeyHelper, then start a new thread.";
  }
  if (source !== "CLAUDE_CODE_OAUTH_TOKEN") {
    return `Claude could not authenticate. Update or remove ${source}, then start a new thread.`;
  }
  return `Claude could not authenticate with \`${source}\`, and signing in won't replace it. Update or remove it where you set it (provider environment, \`settings.json\` or \`--settings\`), then start a new thread. For managed settings, contact your administrator.`;
}
