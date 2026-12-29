const OMP_SESSION_MUTATOR_COMMANDS = [
  "new",
  "fresh",
  "clear",
  "delete",
  "resume",
  "fork",
  "tree",
  "branch",
  "handoff",
  "pin",
  "login",
  "logout",
  "restart",
  "export",
  "dump",
  "share",
  "model",
  "provider",
  "thinking",
  "fast",
  "config",
  "settings",
  "permissions",
  "approval",
] as const;

/**
 * Only commands whose effects are understood by this provider are eligible.
 * Discovery is not permission: an extension, skill, or user command is not
 * trusted merely because OMP reports it.
 */
const OMP_QUALIFIED_COMMANDS = [
  "help",
  "status",
  "compact",
  // Read-only reports, verified over RPC against Scient Agent 0.1.4 (Oh My Pi 18.15.0).
  "jobs",
  "usage",
  "context",
  "tools",
  "todo",
  "changelog",
  "memory",
  "dirs",
  "plugins",
  // These start the local dashboard and report its address.
  "stats",
  "trace",
  // Whether tool calls a model writes as text run, saved per model (Oh My Pi 19.8.14). The
  // agent asks once per session; this command is the only way to change the answer later.
  "text-tools",
  // Loop mode, which `OmpLoop.ts` follows: Stop ends a loop, and a loop needs its prompt.
  "loop",
] as const;

/**
 * Builtins the agent offers a host that Scient does not run yet: a guided goal starts goal mode
 * from a chat, and doses steer a model's neurons. They answer as unavailable, since neither is a
 * provider setting.
 */
const OMP_UNSUPPORTED_COMMANDS = ["guided-goal", "dose"] as const;

/**
 * Commands Scient describes in its own words, because the agent's text speaks of its terminal.
 * Loop mode (Oh My Pi 19.8.14) re-sends a prompt after each reply; see `OmpLoop.ts`.
 */
const SCIENT_COMMAND_TEXT: Readonly<
  Record<string, { readonly description: string; readonly hint: string }>
> = {
  loop: {
    description: "Repeat a prompt until a count, a time limit or a command stops it",
    hint: "[count or time] [--until 'command'] prompt",
  },
};

/**
 * Commands of Scient's own extensions: a status report and an idempotent model reload. The
 * catalog names no extension, so a third-party extension of the same name would run too; it
 * already runs code of its own.
 */
const SCIENT_EXTENSION_COMMANDS = new Set(["scient-status", "scient-models-refresh"]);

const mutators = new Set<string>(OMP_SESSION_MUTATOR_COMMANDS);
const qualified = new Set<string>(OMP_QUALIFIED_COMMANDS);
const unsupported = new Set<string>(OMP_UNSUPPORTED_COMMANDS);

export interface OmpCatalogCommand {
  readonly name: string;
  readonly source?: string | undefined;
  readonly description?: string | undefined;
  readonly aliases?: ReadonlyArray<string> | undefined;
}

export interface OmpCommandCatalog {
  readonly advertised: ReadonlyArray<{
    readonly name: string;
    readonly description?: string;
    readonly input?: { readonly hint: string };
  }>;
  readonly allowed: ReadonlySet<string>;
  readonly known: ReadonlySet<string>;
}

export const emptyOmpCommandCatalog = (): OmpCommandCatalog => ({
  advertised: [],
  allowed: new Set(),
  known: new Set(),
});

const clean = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
};

/**
 * Advertise only the qualified command set. Aliases are included only when
 * their canonical command is qualified; an alias can never bypass a blocked
 * canonical command.
 */
export const compileOmpCommandCatalog = (
  commands: ReadonlyArray<OmpCatalogCommand>,
): OmpCommandCatalog => {
  const allowed = new Set<string>();
  const known = new Set<string>();
  const advertised: Array<{ name: string; description?: string; input?: { hint: string } }> = [];
  for (const command of commands) {
    const name = clean(command.name);
    if (!name) continue;
    known.add(name);
    for (const alias of command.aliases ?? []) {
      const trimmed = clean(alias);
      if (trimmed) known.add(trimmed);
    }
    if (command.source === "extension" && SCIENT_EXTENSION_COMMANDS.has(name)) {
      allowed.add(name);
      continue;
    }
    if (
      !qualified.has(name) ||
      mutators.has(name) ||
      name === "session" ||
      command.source !== "builtin"
    ) {
      continue;
    }
    allowed.add(name);
    for (const alias of command.aliases ?? []) {
      const trimmed = clean(alias);
      if (trimmed && !mutators.has(trimmed) && !qualified.has(trimmed)) {
        allowed.add(trimmed);
      }
    }
    const own = SCIENT_COMMAND_TEXT[name];
    const description = own?.description ?? clean(command.description);
    advertised.push({
      name,
      ...(description ? { description } : {}),
      ...(own ? { input: { hint: own.hint } } : {}),
    });
  }
  return { advertised, allowed, known };
};

interface OmpSlashInvocation {
  /** The builtin name: up to the first whitespace or ":" (OMP `parseSlashCommand`). */
  readonly builtin: string;
  /** The builtin's arguments after that separator. */
  readonly args: string;
  /** The extension and custom command name: up to the first space. */
  readonly extension: string;
}

/**
 * OMP builtins split slash commands at whitespace or colon, while extensions/custom commands split
 * only at space. Check every resolved name so neither parser can hide a disallowed command.
 */
const parseOmpSlashInvocation = (input: string): OmpSlashInvocation | undefined => {
  if (!input.startsWith("/")) return undefined;
  const body = input.slice(1);
  const separator = body.search(/[\s:]/u);
  const space = body.indexOf(" ");
  return {
    builtin: separator === -1 ? body : body.slice(0, separator),
    args: separator === -1 ? "" : body.slice(separator + 1).trim(),
    extension: space === -1 ? body : body.slice(0, space),
  };
};

export type OmpCommandDecision = "not-a-command" | "allowed" | "mutator" | "unavailable";

export const ompCommandDecision = (
  input: string,
  catalog: OmpCommandCatalog,
): OmpCommandDecision => {
  const invocation = parseOmpSlashInvocation(input);
  if (!invocation) return "not-a-command";
  const { builtin, args, extension } = invocation;
  // "/" followed by whitespace names nothing; OMP sends it as text.
  if (!builtin && !extension.trim()) return "not-a-command";
  if (mutators.has(builtin) || mutators.has(extension)) return "mutator";
  if (builtin === "session") {
    if (!catalog.known.has("session")) return "unavailable";
    return args === "info" || /^info\s/u.test(args) ? "allowed" : "mutator";
  }
  // An agent that does not offer one of these treats the text as a message, as before.
  if (unsupported.has(builtin) && catalog.known.has(builtin)) return "unavailable";
  for (const name of [builtin, extension]) {
    if (catalog.known.has(name) && !catalog.allowed.has(name)) return "mutator";
  }
  if (catalog.allowed.has(builtin)) return "allowed";
  // No command name contains "/", so a first word like /Users/alice/notes.md
  // is a pasted path and reaches OMP as text, even when discovery failed.
  if (builtin.includes("/")) return "not-a-command";
  // Forward unknown slash text only after successful discovery. Failed discovery leaves an empty
  // fail-closed catalog because unseen extensions/skills cannot be forwarded safely.
  if (catalog.known.size === 0) return "unavailable";
  return "not-a-command";
};
