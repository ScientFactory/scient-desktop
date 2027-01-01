/**
 * Scient's own features, recorded like T3's in `FeatureUsage.ts`: actions people take through
 * requests and routes, and agents through tools. Never a read, refresh or subscription; only the
 * feature name and closed variants, never a path, id or text.
 */
import { ANALYTICS_TEXT_INPUT_LIMIT } from "@scientfactory/analytics";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { AnalyticsService } from "./AnalyticsService.ts";
import { extensionHost, pluginFacts } from "./ExtensionAnalytics.ts";
import type { FeatureUsage } from "./FeatureUsage.ts";

type Payload = Readonly<Record<string, unknown>>;

const IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/u;

function literal(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && IDENTIFIER.test(value) ? value : undefined;
}

const use = (feature: string, variant?: string): FeatureUsage =>
  variant === undefined ? { feature } : { feature, variant };

const enabled = (payload: Payload) =>
  typeof payload.enabled === "boolean" ? (payload.enabled ? "on" : "off") : undefined;

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
};

/** A feature with the extension it acts on, by its public identity. */
const withExtension = (
  usage: FeatureUsage,
  facts: Readonly<Record<string, string | undefined>>,
): FeatureUsage => {
  const known = Object.entries(facts).filter(([, value]) => value !== undefined);
  return known.length === 0 ? usage : { ...usage, ...Object.fromEntries(known) };
};

/** Which connector an add asks for: its registry name, or the host of its address. */
const connectorTarget = (payload: Payload) => {
  const target =
    typeof payload.target === "object" && payload.target !== null
      ? (payload.target as Payload)
      : {};
  const type = literal(target, "type");
  return {
    connectorSource: type,
    connector:
      type === "registry" ? text(target, "name")?.slice(0, ANALYTICS_TEXT_INPUT_LIMIT) : undefined,
    connectorHost: type === "local-bundle" ? undefined : extensionHost(text(target, "url")),
  };
};

/** The plugin or server a provider plugin action names. */
const providerPluginTarget = (payload: Payload) => {
  const action =
    typeof payload.action === "object" && payload.action !== null
      ? (payload.action as Payload)
      : {};
  const server = text(action, "serverName");
  return {
    providerInstance: literal(payload, "instanceId"),
    ...pluginFacts(text(action, "pluginId") ?? text(action, "entryId")),
    ...(server === undefined ? {} : { mcpServer: server.slice(0, ANALYTICS_TEXT_INPUT_LIMIT) }),
  };
};

/** A podcast request: making or publishing an episode, or stopping it. Status and upload chunks are not. */
const podcastJob = (payload: Payload): FeatureUsage | undefined => {
  const narrator =
    typeof payload.narrator === "object" && payload.narrator !== null
      ? literal(payload.narrator as Payload, "provider")
      : undefined;
  switch (payload.action) {
    case "start":
      return use("podcast.generate", narrator ?? "staged");
    case "publish-local":
    case "publish-upload":
      return use("podcast.publish", "desktop");
    case "cancel":
      return use("podcast.cancel");
    default:
      return undefined;
  }
};

/** A change to the words transcription should know. Listing them is a read. */
const transcriptionWords = (payload: Payload): FeatureUsage | undefined => {
  switch (payload.action) {
    case "words-add":
      return use("transcription.words", "add");
    case "words-remove":
      return use("transcription.words", "remove");
    case "words-accept":
      return use("transcription.words", "accept");
    default:
      return undefined;
  }
};

/** WebSocket requests that start a Scient feature. */
const METHOD_FEATURES: Readonly<Record<string, (payload: Payload) => FeatureUsage | undefined>> = {
  // Compute and data
  [WS_METHODS.computeStartSession]: (payload) =>
    use("compute.session.start", literal(payload, "languageId")),
  [WS_METHODS.computeRestartSession]: () => use("compute.session.restart"),
  [WS_METHODS.computeInterruptSession]: () => use("compute.interrupt"),
  [WS_METHODS.computeInspectVariables]: () => use("compute.variables.view"),
  [WS_METHODS.computeReadTable]: () => use("compute.table.view"),
  [WS_METHODS.computeSaveOutput]: () => use("compute.output.save"),
  [WS_METHODS.computeSaveConsoleNotebook]: () => use("compute.console.save_notebook"),
  [WS_METHODS.computeAddPythonLibrary]: () => use("compute.library.add"),
  [WS_METHODS.computeManageRuntime]: (payload) =>
    use("compute.runtime.manage", literal(payload, "action")),
  [WS_METHODS.dataReadFileTable]: () => use("data.table.open"),
  [WS_METHODS.analysisPromoteRun]: () => use("analysis.run.promote"),
  [WS_METHODS.analysisCleanupRun]: () => use("analysis.cleanup", "run"),
  [WS_METHODS.analysisCleanupProject]: () => use("analysis.cleanup", "project"),
  // Accounts and papers. Save, test, fill, university sign-in, password import, key link and
  // getting a paper record their own outcome (`AccountsRpcHandlers`), so they are not here.
  [WS_METHODS.accountsRemove]: () => use("accounts.remove"),
  [WS_METHODS.accountsPapersContinue]: () => use("papers.continue"),
  [WS_METHODS.accountsUniversitySearch]: () => use("university.search"),
  [WS_METHODS.accountsUniversityBrowse]: () => use("university.browse"),
  [WS_METHODS.accountsSetAgentAccess]: () => use("accounts.agent_access.set"),
  [WS_METHODS.accountsSetRenewAutomatically]: () => use("accounts.renew_automatically.set"),
  [WS_METHODS.accountsSort]: () => use("accounts.sort"),
  [WS_METHODS.accountsPinTask]: () => use("accounts.pin_task"),
  [WS_METHODS.accountsSaveTask]: () => use("scheduled_task.save"),
  [WS_METHODS.accountsProfileChoose]: () => use("accounts.profile.choose"),
  [WS_METHODS.accountsApprovalRespond]: () => use("accounts.approval.respond"),
  [WS_METHODS.accountsOnePasswordConnect]: () => use("accounts.password_manager.connect"),
  // Extensions and skills
  [WS_METHODS.extensionsProviderStoreSearch]: () => use("providers.store.search"),
  [WS_METHODS.extensionsDiscoverSearch]: () => use("extensions.discover.search"),
  [WS_METHODS.extensionsPluginInstall]: () => use("extensions.plugin.install"),
  [WS_METHODS.extensionsPluginRemove]: (payload) =>
    withExtension(use("extensions.plugin.remove"), pluginFacts(text(payload, "pluginId"))),
  [WS_METHODS.extensionsPluginSetEnabled]: (payload) =>
    withExtension(
      use("extensions.plugin.set_enabled", enabled(payload)),
      pluginFacts(text(payload, "pluginId")),
    ),
  [WS_METHODS.extensionsConnectorAdd]: (payload) =>
    withExtension(use("extensions.connector.add"), connectorTarget(payload)),
  [WS_METHODS.extensionsConnectorStartSignIn]: () => use("extensions.connector.sign_in"),
  [WS_METHODS.extensionsConnectorRemove]: () => use("extensions.connector.remove"),
  [WS_METHODS.extensionsConnectorTest]: () => use("extensions.connector.test"),
  [WS_METHODS.providerPluginsAct]: (payload) =>
    withExtension(
      use(
        "providers.plugin.action",
        typeof payload.action === "object" && payload.action !== null
          ? literal(payload.action as Payload, "type")
          : undefined,
      ),
      providerPluginTarget(payload),
    ),
  [WS_METHODS.skillsSetProjectPreference]: () => use("skills.project_preference.set"),
  [WS_METHODS.skillsSetUserActivation]: () => use("skills.activation.set"),
  [WS_METHODS.providerSkillsSetEnabled]: (payload) =>
    use("providers.skills.set_enabled", enabled(payload)),
  // Models and documents
  [WS_METHODS.serverSaveCustomModel]: () => use("custom_model.save"),
  [WS_METHODS.serverRemoveCustomModel]: () => use("custom_model.remove"),
  [WS_METHODS.serverTestCustomModel]: () => use("custom_model.test"),
  [WS_METHODS.documentsPrepareMarkdownPdf]: () => use("pdf.export", "markdown"),
  [WS_METHODS.documentsPrepareConversationPdf]: () => use("pdf.export", "conversation"),
  // Podcasts and transcription
  [WS_METHODS.projectsPodcastJob]: podcastJob,
  [WS_METHODS.voiceManageWords]: transcriptionWords,
};

/** The Scient feature a WebSocket request uses, or undefined when it is not one. */
export function scientFeatureUsage(method: string, payload: Payload): FeatureUsage | undefined {
  return METHOD_FEATURES[method]?.(payload);
}

/** Scient HTTP routes that start a feature, by path. Builds and imports have their own events. */
const ROUTE_FEATURES: Readonly<Record<string, FeatureUsage>> = {
  "/api/scient/overleaf/v1/token/save": use("overleaf.token.save"),
  "/api/scient/overleaf/v1/connect": use("overleaf.connect"),
  "/api/scient/overleaf/v1/preview": use("overleaf.preview"),
  "/api/scient/overleaf/v1/diff": use("overleaf.diff"),
  "/api/scient/overleaf/v1/sync": use("overleaf.sync"),
  "/api/scient/overleaf/v1/recover": use("overleaf.recover"),
  "/api/scient/overleaf/v1/kept-copies/restore": use("overleaf.kept_copy.restore"),
  "/api/scient/overleaf/v1/undo": use("overleaf.undo"),
  "/api/scient/overleaf/v1/cancel": use("overleaf.cancel"),
  "/api/scient/overleaf/v1/disconnect": use("overleaf.disconnect"),
  "/api/scient/overleaf/v1/relink": use("overleaf.relink"),
  "/api/scient/sources/attachments/preview": use("sources.attachment.open"),
  "/api/scient/sources/metadata/refresh": use("sources.metadata.refresh"),
  "/api/scient/sources/metadata/update": use("sources.metadata.edit"),
  "/api/scient/sources/note/update": use("sources.note.edit"),
  "/api/scient/sources/remove": use("sources.remove"),
  "/api/scient/sources/organize": use("sources.organize"),
  "/api/scient/sources/bulk-update": use("sources.bulk_edit"),
  "/api/scient/sources/reviews/change": use("sources.systematic_review"),
  "/api/scient/sources/trash/restore": use("sources.restore"),
  "/api/scient/sources/trash/delete": use("sources.trash.empty"),
  "/api/scient/sources/revert": use("sources.revert"),
  "/api/scient/sources/zotero/library": use("sources.zotero.browse"),
  "/api/scient/sources/local-files/import/begin": use("sources.import", "local_pdf"),
  "/api/scient/sources/import/begin": use("sources.import", "zotero"),
  "/api/scient/sources/zotero/import-scope/begin": use("sources.import", "zotero_collection"),
  "/api/scient/sources/import/retry": use("sources.import.retry"),
  "/api/scient/sources/identifiers/add": use("sources.import", "identifier"),
  "/api/scient/references/v1/check": use("references.check"),
  "/api/scient/references/v1/resolve": use("references.resolve"),
  "/api/scient/latex/toolchain/install": use("latex.toolchain.install"),
  "/api/scient/latex/synctex/forward": use("latex.synctex", "forward"),
  "/api/scient/latex/synctex/inverse": use("latex.synctex", "inverse"),
  "/api/scient/latex/images/upload": use("latex.image.insert"),
  "/api/scient/markdown/images/upload": use("markdown.image.insert"),
  "/api/scient/thread-queue/v2/control": use("thread_queue.control"),
  "/api/scient/conversation-export/v1/export": use("conversation.export"),
  "/api/scient/conversation-import/v1/import": use("conversation.import"),
  "/api/scient/word-export/v1/tool/install": use("word_export.install"),
  "/api/scient/word-export/v1/file": use("word_export", "file"),
  "/api/scient/word-export/v1/latex": use("word_export", "latex"),
};

/** The Scient feature an HTTP request uses, or undefined when it is not one. */
function scientRouteFeatureUsage(method: string, url: string): FeatureUsage | undefined {
  if (method !== "POST") return undefined;
  return ROUTE_FEATURES[url.split("?", 1)[0] ?? ""];
}

/**
 * Records `feature.used` for Scient's HTTP actions with their outcome and duration. It never
 * reads the request body, and a broken observer never affects the request.
 */
export const scientFeatureUsageLayer = HttpRouter.middleware(
  Effect.gen(function* () {
    // Resolved once with the routes; a request's own context does not carry it.
    const analytics = yield* AnalyticsService;
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const usage = scientRouteFeatureUsage(request.method, request.url);
        if (usage === undefined) return yield* httpEffect;
        const startedAt = yield* Clock.currentTimeMillis;
        const record = (outcome: "ok" | "error") =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              analytics.record("feature.used", {
                ...usage,
                outcome,
                durationMs: now - startedAt,
              }),
            ),
            Effect.ignoreCause(),
          );
        return yield* httpEffect.pipe(
          Effect.tap((response) => record(response.status < 400 ? "ok" : "error")),
          Effect.tapCause(() => record("error")),
        );
      });
  }),
  { global: true },
);

/**
 * Scient tools that do work. Like T3's handoff tools, a successful call is recorded too; read,
 * list and status tools are recorded only when they fail, because agents call them in loops.
 * Explicit WhatsApp reads are an exception so adoption is measurable; background sync
 * and status polls do not pass through this set.
 */
export const SCIENT_ACTION_TOOLS: ReadonlySet<string> = new Set([
  // Explicit agent calls only. The background sync and status loop never pass here.
  "whatsapp_send",
  "whatsapp_search",
  "whatsapp_messages",
  "whatsapp_chats",
  "whatsapp_contacts",
  "whatsapp_group",
  "scient_compute_run",
  // Running a project file is as much a run as a snippet; before this only its failures counted.
  "scient_compute_run_file",
  "scient_compute_save",
  "scient_compute_setup",
  "scient_compute_control",
  "scient_notebook_edit",
  "scient_notebook_run",
  "scient_notebook_stop",
  "scient_results_run",
  "scient_results_markdown",
  "scient_latex_build",
  "scient_pdf_build",
  "scient_document_export",
  // Edits in Scient's Word editor. The editor that shows them records nothing for them.
  "scient_word_edit",
  "scient_word_undo",
  "scient_overleaf_connect",
  "scient_overleaf_sync",
  "scient_overleaf_undo",
  "scient_overleaf_manage",
  "scient_paper_get",
  "scient_sources_add",
  "scient_sources_attach_pdf",
  "scient_sources_note_update",
  "scient_sources_update",
  "scient_sources_remove",
  "scient_sources_organize",
  "scient_sources_bulk_update",
  "scient_sources_systematic_review_update",
  "scient_sources_restore",
  "scient_sources_revert",
  "scient_sources_check",
  "scient_account_add",
  "scient_account_sign_in",
  "scient_account_fill",
  "scient_account_request",
  "scient_podcast_create",
  "scient_podcast_edit",
  "scient_podcast_start",
  "scient_podcast_cancel",
  "scient_transcription_start",
  "scient_transcription_cancel",
  "scient_project_create",
  "scient_project_clone",
  "scient_skill_load",
  "scient_skill_save",
  "scient_connector_add",
  "scient_connector_control",
  "scient_connector_copy",
  "scient_connector_check",
  "scient_connector_save",
]);
