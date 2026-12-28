/**
 * The ChatGPT apps Scient Agent's own ChatGPT sign-in has connected (Gmail, Google Drive and the
 * others the person added in ChatGPT). The agent holds the sign-in and lists them with
 * `scient-agent apps --json`; Scient only reports them, and every Scient Agent conversation gets
 * their tools through `SCIENT_AGENT_CHATGPT_APPS`.
 */
import { supportsScientClaudePlugins } from "@t3tools/contracts/scient/extensions";
import type { ProviderConnectionAccount } from "@t3tools/contracts/providerLifecycle";
import type { ServerProviderMcpServer } from "@t3tools/contracts/server";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  canonicalOmpExecutablePath,
  OmpExecutableGate,
} from "../../provider/omp/OmpExecutableGate.ts";
import {
  SCIENT_AGENT_CODEX_REMOTE_PLUGINS_ENV,
  scientAgentAgentPlugins,
  scientAgentEnableSources,
  scientAgentHostCommands,
  scientAgentHostEnvironment,
  scientAgentTarget,
} from "../../provider/scient/ScientAgentTarget.ts";
import { runProviderPluginCommand } from "./ProviderPluginCommand.ts";

/** Every connected app, in every Scient Agent conversation; the agent skips ChatGPT's own features. */
export const SCIENT_AGENT_CHATGPT_APPS_ENV = "SCIENT_AGENT_CHATGPT_APPS";
export const SCIENT_AGENT_CHATGPT_APPS_ALL = "all";

/** Marks a Scient Agent server row as a ChatGPT app rather than one from its MCP settings. */
const CHATGPT_APP_SCOPE = "chatgpt";

/** Where a person adds more apps to their ChatGPT account. */
const CHATGPT_APPS_PAGE = "https://chatgpt.com/apps";

const ChatGptAppsOutput = Schema.Struct({
  apps: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/)),
      name: Schema.String,
      tools: Schema.Finite,
    }),
  ),
});
const decodeOutput = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      ChatGptAppsOutput,
      Schema.Struct({ error: Schema.Struct({ kind: Schema.Literal("signed-out") }) }),
    ]),
  ),
);

export const hasChatGptAccount = (
  accounts: ReadonlyArray<ProviderConnectionAccount> | undefined,
): boolean =>
  accounts?.some((account) => account.connected && account.id === "openai-codex") ?? false;

/**
 * ChatGPT's page for one app, where the person connects or reconnects it: built exactly as Codex
 * builds its install links (each character but a-z and 0-9 becomes "-", then the app's id).
 */
function chatGptAppPage(app: { readonly id: string; readonly name: string }): string {
  const slug = app.name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${CHATGPT_APPS_PAGE}/${slug || "app"}/${app.id}`;
}

/** An unreadable answer is distinct from a successful empty listing. */
export function chatGptAppRows(stdout: string): ReadonlyArray<ServerProviderMcpServer> | undefined {
  const decoded = decodeOutput(stdout.trim().split("\n").at(-1) ?? "");
  if (decoded._tag === "None") return undefined;
  if ("error" in decoded.value) return [];
  return decoded.value.apps.flatMap((app): ReadonlyArray<ServerProviderMcpServer> => {
    const name = app.name.trim();
    if (!name) return [];
    return [
      {
        name,
        scope: CHATGPT_APP_SCOPE,
        status: "connected",
        toolCount: Math.max(0, Math.trunc(app.tools)),
        connectUrl: chatGptAppPage({ id: app.id, name }),
        signedIn: true,
      },
    ];
  });
}

const runtimeInfo = Effect.fn("scientAgentRuntimeInfo")(function* (
  executable: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
) {
  const resolved =
    (yield* resolveCommandPath(executable, { env, bypassCache: true })) ?? executable;
  const gate = yield* OmpExecutableGate;
  yield* gate.acquireProcess(yield* canonicalOmpExecutablePath(resolved), {
    target: scientAgentTarget,
    kind: "one-shot",
  });
  const info = yield* runProviderPluginCommand(resolved, env, cwd, ["--runtime-info"]);
  const runtime = scientAgentTarget.identify(info);
  const codexPlugins =
    runtime !== undefined &&
    // Scient enables the source only for a build that loads Claude's plugins too.
    supportsScientClaudePlugins(runtime.version) &&
    scientAgentEnableSources(info).includes("codex-plugins");
  return {
    resolved,
    agentPlugins: runtime === undefined ? undefined : scientAgentAgentPlugins(info),
    runsApps: runtime !== undefined && scientAgentHostCommands(info).includes("apps"),
    codexPlugins,
    codexRemotePlugins:
      codexPlugins &&
      scientAgentHostEnvironment(info).includes(SCIENT_AGENT_CODEX_REMOTE_PLUGINS_ENV),
  };
});

const DisabledSources = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ value: Schema.Array(Schema.String) })),
);

export interface ScientAgentCapabilities {
  /** Package support reported by the build, including whether it accepts host hook roots. */
  readonly agentPlugins?: {
    readonly versions: ReadonlyArray<string>;
    readonly components: ReadonlyArray<string>;
  };
  readonly runsApps: boolean;
  readonly codexPlugins: boolean;
  /** It also loads the Codex plugins from OpenAI's online catalogs that Scient lists for it. */
  readonly codexRemotePlugins: boolean;
}

/**
 * From one runtime-info read: ChatGPT apps, Agent Plugins support, and Codex's plugins
 * (online-catalog ones too when the build reads Scient's list), the last two unless
 * `disabledProviders` turns that source off.
 * `undefined` when it could not be read, so callers keep what they last knew.
 */
export const scientAgentCapabilities = Effect.fn("scientAgentCapabilities")(
  function* (executable: string, env: NodeJS.ProcessEnv, cwd: string) {
    const { resolved, agentPlugins, runsApps, codexPlugins, codexRemotePlugins } =
      yield* runtimeInfo(executable, env, cwd);
    if (!codexPlugins && agentPlugins === undefined)
      return { runsApps, codexPlugins: false, codexRemotePlugins: false };
    const disabled = yield* runProviderPluginCommand(resolved, env, cwd, [
      "config",
      "get",
      "disabledProviders",
      "--json",
    ]).pipe(Effect.option);
    // The answer is the last top-level JSON object, which the agent indents over several lines,
    // after anything it logged first.
    const lines = disabled._tag === "Some" ? disabled.value.trim().split("\n") : [];
    const sources = DisabledSources(
      lines.slice(lines.findLastIndex((line) => line.startsWith("{"))).join("\n"),
    );
    // A build without Codex's plugins never needed this answer; its package support still counts.
    if (sources._tag === "None" && codexPlugins) return undefined;
    const off = sources._tag === "Some" ? sources.value.value : [];
    const codexOn = codexPlugins && !off.includes("codex-plugins");
    return {
      // Turned off there, it runs no package hooks, Scient's included.
      ...(agentPlugins === undefined || off.includes("agent-plugins") ? {} : { agentPlugins }),
      runsApps,
      codexPlugins: codexOn,
      codexRemotePlugins: codexOn && codexRemotePlugins,
    };
  },
  Effect.scoped,
  Effect.timeoutOrElse({ duration: "30 seconds", orElse: () => Effect.undefined }),
  Effect.orElseSucceed(() => undefined),
);

/**
 * An executable without `apps` would read the word as a prompt, so its runtime info must name
 * it first. Failed reads stay failures so callers retain the last published inventory.
 */
export const readScientAgentChatGptApps = Effect.fn("readScientAgentChatGptApps")(
  function* (executable: string, env: NodeJS.ProcessEnv, cwd: string) {
    const { resolved, runsApps } = yield* runtimeInfo(executable, env, cwd);
    if (!runsApps) return [];
    // Signed-out answers are JSON on stdout with exit code 1.
    const output = yield* runProviderPluginCommand(resolved, env, cwd, ["apps", "--json"], {
      acceptNonZeroExit: true,
    });
    const rows = chatGptAppRows(output);
    if (rows === undefined)
      return yield* Effect.fail({ message: "Scient Agent could not read ChatGPT apps." });
    return rows;
  },
  Effect.scoped,
  Effect.timeout("90 seconds"),
  Effect.mapError(() => ({ message: "Scient Agent could not read ChatGPT apps." })),
);
