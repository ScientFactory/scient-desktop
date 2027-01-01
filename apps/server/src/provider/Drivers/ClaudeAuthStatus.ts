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

/** A slow helper can appear only as tokenSource at startup, or first show up in system/init. */
export function claudeAuthenticationOverride(
  account: { readonly tokenSource?: string; readonly apiKeySource?: string } | undefined,
  initApiKeySource: string | undefined,
) {
  const { apiKeySource, tokenSource } = account ?? {};
  const key =
    initApiKeySource === "ANTHROPIC_API_KEY" || initApiKeySource === "apiKeyHelper"
      ? initApiKeySource
      : apiKeySource;
  // Explicit keys displace OAuth, but Claude can send a bearer token alongside a key.
  if (key === "ANTHROPIC_API_KEY") {
    if (tokenSource === "apiKeyHelper") return "apiKeyWithHelper";
    return tokenSource === "ANTHROPIC_AUTH_TOKEN" ? "apiKeyWithAuthToken" : key;
  }
  if (key === "apiKeyHelper") {
    return tokenSource === "ANTHROPIC_AUTH_TOKEN" ? "helperWithAuthToken" : key;
  }
  if (key && key !== "none" && key !== "/login managed key") return undefined;
  if (
    tokenSource === "CLAUDE_CODE_OAUTH_TOKEN" ||
    tokenSource === "ANTHROPIC_AUTH_TOKEN" ||
    tokenSource === "apiKeyHelper"
  )
    return tokenSource;
  return undefined;
}

export type ClaudeAuthenticationOverride = NonNullable<
  ReturnType<typeof claudeAuthenticationOverride>
>;

export function claudeOverrideFailureMessage(source: ClaudeAuthenticationOverride): string {
  if (source === "apiKeyWithHelper") {
    return "Claude authentication failed. Check ANTHROPIC_API_KEY and the key from apiKeyHelper. Start a new thread.";
  }
  if (source === "apiKeyWithAuthToken" || source === "helperWithAuthToken") {
    const key =
      source === "apiKeyWithAuthToken" ? "ANTHROPIC_API_KEY" : "the key from apiKeyHelper";
    return `Claude authentication failed. Check ANTHROPIC_AUTH_TOKEN and ${key}. Start a new thread.`;
  }
  if (source === "apiKeyHelper") {
    return "Claude could not authenticate. Check the API key returned by apiKeyHelper, then start a new thread.";
  }
  if (source !== "CLAUDE_CODE_OAUTH_TOKEN") {
    return `Claude could not authenticate. Update or remove ${source}, then start a new thread.`;
  }
  return `Claude could not authenticate with \`${source}\`, and signing in won't replace it. Update or remove it where you set it (provider environment, \`settings.json\` or \`--settings\`), then start a new thread. For managed settings, contact your administrator.`;
}
