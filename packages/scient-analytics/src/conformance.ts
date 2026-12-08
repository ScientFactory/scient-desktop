import {
  ANALYTICS_CONTRACT_REVISION,
  ANALYTICS_EVENT_NAMES,
  ANALYTICS_SCHEMA_VERSION,
  normalizedKeys,
  normalizeInheritedEvent,
} from "./contract.ts";

const context = { appVersion: "0.6.8", buildChannel: "stable" } as const;
const representativeProperties = {
  provider: "antigravity",
  email: "synthetic@scient.test",
  plan: "Pro",
  accountType: "subscription",
  workKinds: "scientific,code",
  field: "biology",
  role: "researcher",
  otherWork: "Teaching",
  usageStatus: "complete",
  inputTokens: 1500,
  outputTokens: 100,
  cachedInputTokens: 500,
  reasoningTokens: 50,
  hasSubagents: false,
  category: "browser",
  section: "synced-folders",
  feature: "search",
  metric: "tokens",
  window: "7",
  breakdown: "model",
  model: "gpt-5.6-sol",
  runtimeMode: "full-access",
  interactionMode: "plan",
  hasResumeCursor: true,
  hasCwd: true,
  hasModel: true,
  strategy: "adopt-existing",
  sessionCount: 4,
  attachmentCount: 1,
  hasInput: true,
  usedTools: true,
  hasAttachment: true,
  durationMs: 12_000,
  audioDurationMs: 9_000,
  shutdownClass: "graceful",
  platform: "macos",
  architecture: "arm64",
  decision: "accept",
  turns: 2,
  method: "picker",
  projectState: "existing",
  initializationState: "initialized",
  outcome: "completed",
  filesCreated: 3,
  creationSource: "new",
  workspaceMode: "local",
  boundaryClass: "checkpoint",
  refork: true,
  engineClass: "local-whisper",
  languageMode: "automatic",
  surface: "preview",
  setting: "direction",
  value: "rtl",
  source: "scient_managed",
  state: "ready",
  installed: true,
  fromInstalled: false,
  toInstalled: true,
  action: "repair",
  stage: "downloading",
  failureClass: "permission",
  attempt: 2,
  downloadSource: "fallback",
  sourceKind: "github",
  downloadVariant: "raw",
  downloadAttempts: 5,
  networkKind: "stalled",
  compressedFailure: "checksum",
  failedCheck: "rpc_start",
  failureReason: "no_signin_page",
  signInPage: "manual_fallback",
  toolServerOwner: "connector",
  customEndpoint: true,
  progressPercent: 37,
  bytesPerSecond: 410_000,
  resumedBytes: 41_000_000,
  percent: 64,
  component: "server",
  operation: "startup",
  queuedCount: 8,
  droppedCount: 2,
  retryCount: 1,
  deliveryClass: "network",
  operationKind: "latex-build",
  trigger: "agent",
  reviewRequired: true,
  threadCount: 84,
  projectCount: 6,
  ownerSource: "openai",
  ownerId: "9f2c47a1b0d3e6f58c1a7e4d92b03f6a15d8c7e2049ba6f13e5d7c8a01f4e01a",
  observedBy: "server",
  clientDeviceType: "desktop",
  clientOs: "macOS",
  connectionMethod: "direct",
  workspaceStrategy: "worktree",
  variant: "with_files",
  tool: "delegate_task",
  callerProvider: "claudeAgent",
  callerModel: "gpt-5.6-sol",
  callerOrigin: "user",
  callerDepth: 1,
  errorCode: "thread_not_found",
  targetProvider: "codex",
  targetModel: "gpt-5.6-sol",
  targetRuntimeMode: "full-access",
  targetInteractionMode: "default",
  crossProvider: true,
  targetChosen: true,
  mode: "wait",
  waitTimedOut: false,
  batchSize: 2,
  workspace: "worktree",
  delivery: "auto",
  bindToCurrentThread: true,
  status: "completed",
  completionWake: "settled_only",
  durationSeconds: 90,
  createdBy: "user",
  scheduled: false,
  subagent: false,
  failureOwner: "code",
  failureCategory: "code-error",
  language: "python",
  actor: "agent",
  entry: "cell",
  runtimeSource: "managed",
  commandCategory: "python",
  commandCount: 3,
  failedCount: 1,
  stoppedCount: 1,
  failureCode: "retry_stalled",
  httpStatus: 400,
  retryAttempts: 2,
  failurePhase: "provider",
};
// Content sentinels must not reach the wire; account email is the explicit exception.
const privateProperties = {
  path: "/private/fixture",
  email: "fixture@example.invalid",
  prompt: "PRIVATE-CONTENT",
  error: "PRIVATE-CONTENT",
  authorizationUrl: "https://example.invalid/PRIVATE-CONTENT",
};
// Fields with no Scient normalizer, sent as recorded: what the server records today.
const passThroughCases = [
  {
    name: "client.turn.requested",
    properties: {
      surface: "desktop",
      clientDeviceType: "desktop",
      clientOs: "macOS",
      connectionMethod: "direct",
      messageChars: 57,
      messageWords: 11,
      yelling: 0,
      profanity: 0,
      anguish: 1,
      negation: 2,
      repetition: 0,
      blame: 1,
    },
  },
  {
    name: "feature.used",
    properties: { feature: "overleaf.sync", outcome: "ok", durationMs: 840 },
  },
  {
    name: "provider.turn.completed",
    properties: {
      reportVersion: 2,
      provider: "scient",
      terminalStatus: "completed",
      usageStatus: "complete",
      usageScope: "main_agent",
      usageReported: true,
      hasSubagents: false,
      inputTokens: 1200,
      cachedInputTokens: 300,
      outputTokens: 40,
      requests: 1,
      failedRequests: 0,
      estimatedCostUsd: 0.0042,
      modelDurationMs: 2300,
      firstTokenMs: 410,
      model: "gpt-5.6-sol",
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "new",
      scheduled: false,
      subagent: false,
    },
  },
  // T3's request summary has no Scient normalizer at all.
  {
    name: "provider.request.completed",
    properties: {
      reportVersion: 2,
      provider: "scient",
      requestKind: "user",
      terminalStatus: "completed",
      lifecycleObserved: true,
      model: "gpt-5.6-sol",
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "user",
      creationSource: "new",
      scheduled: false,
      subagent: false,
      providerTurns: 1,
      continuations: 0,
      steeringRestarts: 0,
      usageStatus: "complete",
      inputTokens: 1200,
      cachedInputTokens: 300,
      outputTokens: 40,
      requests: 1,
      failedRequests: 0,
      estimatedCostUsd: 0.0042,
      modelDurationMs: 2300,
      nativeChildTurns: 0,
      childUsageStatus: "none",
    },
  },
] as const;

/** One event's input: the fields its normalizer uses, so unrelated sample fields stay out. */
function representativeInput(
  name: string,
  overrides: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const sample: Record<string, unknown> = { ...representativeProperties, ...overrides };
  const used = normalizedKeys(name, sample, context);
  return {
    ...Object.fromEntries(Object.entries(sample).filter(([key]) => used.has(key))),
    ...privateProperties,
    ...(name === "install.account_observed" ? { email: sample.email } : {}),
  };
}

function fixtureCase(
  label: string,
  name: string,
  properties: Readonly<Record<string, unknown>> | undefined,
) {
  const event = normalizeInheritedEvent(name, properties, context);
  if (event === null) throw new Error(`Missing event normalizer: ${name}`);
  return {
    case: `${name}:${label}`,
    name: event.name,
    privacyLevel: event.privacyLevel,
    consentLevel: event.privacyLevel,
    properties: event.properties,
  };
}

/** Generated wire examples are copied across repositories, never imported at runtime. */
export function buildAnalyticsConformanceFixture() {
  const cases = ANALYTICS_EVENT_NAMES.flatMap((name) => [
    // An owner event without a valid hash is dropped, so it has no fallback case.
    ...(["install.owner_observed", "install.account_observed"].includes(name)
      ? []
      : [fixtureCase("fallbacks", name, undefined)]),
    fixtureCase("representative", name, representativeInput(name)),
  ]);
  for (const captureSource of ["interactive", "run-file"]) {
    cases.push(
      fixtureCase(`capture-v2-${captureSource}-started`, "scient.operation.started", {
        operationKind: "compute-artifact",
        captureSchemaVersion: 2,
        captureSource,
      }),
    );
  }
  cases.push(
    fixtureCase("capture-v2-run-file-unenumerated", "scient.operation.failed", {
      operationKind: "compute-artifact",
      captureSchemaVersion: 2,
      captureSource: "run-file",
      captureOutcome: "partial",
      captureCoverage: "unavailable",
      captureReason: "artifact-collection-failed",
      retainedOutputCount: 1,
    }),
  );
  // Who a failure belongs to and what an agent ran are closed: free text becomes `unknown`.
  cases.push(
    fixtureCase("attribution-hostile", "scient.operation.failed", {
      operationKind: "compute-run",
      failureOwner: "PRIVATE-CONTENT",
      failureCategory: "PrivatePatientStudyError",
      actor: "someone@example.invalid",
      entry: "/private/fixture.py",
    }),
    // A failure code is an identifier and a status is a real HTTP status, or neither is sent.
    fixtureCase("failure-cause-hostile", "provider.turn.failed", {
      provider: "scient",
      model: "gpt-5.6-sol",
      failureClass: "provider_error",
      failureCode: "PRIVATE CONTENT /private/fixture",
      httpStatus: 4040,
      retryAttempts: -1,
    }),
    fixtureCase("delegated-failure-hostile", "mcp.delegated_task.finished", {
      status: "failed",
      callerProvider: "claudeAgent",
      targetProvider: "scient",
      failurePhase: "PRIVATE-CONTENT",
      failureCode: "someone@example.invalid",
      httpStatus: 99.5,
    }),
    // Identifier-shaped codes that are not the provider's known categories are dropped too.
    fixtureCase("failure-code-unknown-identifier", "provider.turn.failed", {
      provider: "scient",
      model: "gpt-5.6-sol",
      failureClass: "provider_error",
      failureCode: "private_prompt_fragment",
    }),
    fixtureCase("delegated-failure-unknown-identifier", "mcp.delegated_task.finished", {
      status: "failed",
      callerProvider: "claudeAgent",
      targetProvider: "codex",
      failurePhase: "provider",
      failureCode: "chatpass_private_prompt_fragment",
    }),
    fixtureCase("command-hostile", "provider.commands.observed", {
      provider: "codex",
      model: "gpt-5.6-sol",
      commandCategory: "python /private/fixture.py",
      commandCount: -4,
      failedCount: "2",
    }),
  );
  // Desktop app updates: closed steps and outcomes, validated release versions, buckets only.
  cases.push(
    fixtureCase("download-failed", "app.update.outcome", {
      step: "download",
      outcome: "failed",
      failureClass: "signature",
      trigger: "background",
      targetVersion: "0.6.30",
      sourceKind: "github",
      packageKind: "nsis",
      attemptRef: "3f9a0c1d2e4b5a67",
      durationMs: 95_000,
      ...privateProperties,
    }),
    // Revision 12: what a download transferred, whether differentially, and how fast.
    fixtureCase("download-differential", "app.update.outcome", {
      step: "download",
      outcome: "completed",
      trigger: "background",
      targetVersion: "0.6.36",
      sourceKind: "scient_mirror",
      packageKind: "nsis",
      attemptRef: "3f9a0c1d2e4b5a67",
      durationMs: 14_000,
      downloadMode: "differential",
      downloadedBytes: 24 * 1024 ** 2,
      bytesPerSecond: 1_800_000,
    }),
    fixtureCase("download-full", "app.update.outcome", {
      step: "download",
      outcome: "completed",
      trigger: "user",
      targetVersion: "0.6.36",
      sourceKind: "github",
      packageKind: "zip",
      attemptRef: "3f9a0c1d2e4b5a67",
      durationMs: 240_000,
      downloadMode: "full",
      downloadedBytes: 303_675_731,
      bytesPerSecond: 1_265_000,
    }),
    fixtureCase("download-hostile", "app.update.outcome", {
      step: "download",
      outcome: "failed",
      failureClass: "network",
      downloadMode: "/private/blockmap",
      downloadedBytes: -5,
      bytesPerSecond: "fast",
    }),
    fixtureCase("apply-download-fields", "app.update.outcome", {
      step: "apply",
      outcome: "completed",
      downloadMode: "full",
      downloadedBytes: 303_675_731,
      bytesPerSecond: 1_265_000,
    }),
    fixtureCase("apply-not-applied", "app.update.outcome", {
      step: "apply",
      outcome: "not-applied",
      trigger: "user",
      targetVersion: "0.6.30",
      packageKind: "zip",
      attemptRef: "3f9a0c1d2e4b5a67",
      durationMs: 2 * 86_400_000,
    }),
    fixtureCase("outcome-hostile", "app.update.outcome", {
      step: "install",
      outcome: "completed",
      failureClass: "PRIVATE-CONTENT",
      trigger: "agent",
      targetVersion: "0.6.30-private.build",
      sourceKind: "https://example.invalid/feed",
      packageKind: "dmg",
      attemptRef: "PRIVATE",
      message: "PRIVATE-CONTENT",
    }),
    fixtureCase("summary-downloading", "app.update.summary", {
      reason: "change",
      status: "downloading",
      channel: "latest",
      behind: "yes",
      stageAgeMs: 25 * 60_000,
      downloadPercent: 40,
      sinceProgressMs: 12 * 60_000,
      lastCheckAgeMs: 26 * 60_000,
      droppedFactCount: 0,
      ...privateProperties,
    }),
    fixtureCase("summary-ready", "app.update.summary", {
      reason: "daily",
      status: "downloaded",
      channel: "beta",
      behind: "yes",
      stageAgeMs: 4 * 86_400_000,
      readyAgeMs: 4 * 86_400_000,
      lastCheckAgeMs: 3 * 3_600_000,
      droppedFactCount: 12,
    }),
    fixtureCase("summary-disabled", "app.update.summary", {
      reason: "launch",
      status: "disabled",
      channel: "latest",
      behind: "unknown",
      stageAgeMs: 0,
      disabledClass: "policy",
      message: "Updates are turned off by PRIVATE-CONTENT.",
    }),
  );
  // Desktop startup: the desktop journals coarse buckets only; raw times and free text never pass.
  cases.push(
    fixtureCase("startup-first-after-install", "app.startup.timing", {
      launchKind: "first-after-install",
      platform: "windows",
      architecture: "x64",
      uiReadyBucket: "30-60s",
      backendReadyBucket: "30-60s",
      windowShownBucket: "30-60s",
      projectRestored: false,
    }),
    fixtureCase("startup-later", "app.startup.timing", {
      launchKind: "later",
      platform: "macos",
      architecture: "arm64",
      uiReadyBucket: "under-2s",
      backendReadyBucket: "under-2s",
      windowShownBucket: "under-2s",
      projectRestored: true,
    }),
    fixtureCase("startup-hostile", "app.startup.timing", {
      launchKind: "PRIVATE-CONTENT",
      platform: "/private/os",
      architecture: "PRIVATE-CONTENT",
      uiReadyBucket: "1437ms",
      uiReadyMs: 1_437,
      backendReadyBucket: 640,
      projectRestored: "yes",
      hostname: "PRIVATE-CONTENT",
      ...privateProperties,
    }),
    // Revision 12: minute steps at the slow end, and an update restart's click to usable.
    fixtureCase("startup-after-update-restart", "app.startup.timing", {
      launchKind: "first-after-update",
      platform: "windows",
      architecture: "x64",
      uiReadyBucket: "1-3m",
      backendReadyBucket: "30-60s",
      windowShownBucket: "3-10m",
      restartReadyBucket: "over-10m",
      projectRestored: true,
    }),
    fixtureCase("startup-before-revision-12", "app.startup.timing", {
      launchKind: "later",
      platform: "windows",
      architecture: "x64",
      uiReadyBucket: "over-60s",
      projectRestored: true,
    }),
  );
  // Windows installer timing: buckets the app derives from the installer's own times.
  cases.push(
    fixtureCase("install-update", "app.install.timing", {
      platform: "windows",
      architecture: "x64",
      installKind: "update",
      installerRunBucket: "15-30s",
      restartToInstallerBucket: "4-8s",
      installerToLaunchBucket: "under-2s",
    }),
    fixtureCase("install-fresh", "app.install.timing", {
      platform: "windows",
      architecture: "x64",
      installKind: "fresh",
      installerRunBucket: "1-3m",
      restartToInstallerBucket: "4-8s",
      installerToLaunchBucket: "3-10m",
    }),
    fixtureCase("install-hostile", "app.install.timing", {
      platform: "C:\\Users\\private",
      architecture: "PRIVATE-HOST",
      installKind: "PRIVATE-CONTENT",
      installerRunBucket: 18_250,
      installerStartedAt: 1_764_500_000_000,
      installerToLaunchBucket: "1.2s",
      ...privateProperties,
    }),
  );
  // Background running: closed kinds, ways and buckets; no window titles, paths or free text.
  cases.push(
    fixtureCase("background-summary-launch", "app.background.summary", {
      reason: "launch",
      platform: "windows",
      enabled: false,
      setBy: "default",
    }),
    fixtureCase("background-summary-daily", "app.background.summary", {
      reason: "daily",
      platform: "linux",
      enabled: true,
      setBy: "person",
      windowlessCount: 3,
      windowlessTimeBucket: "1-6h",
    }),
    fixtureCase("background-summary-quit", "app.background.summary", {
      reason: "quit",
      platform: "windows",
      enabled: true,
      setBy: "person",
      windowlessCount: 1,
      windowlessTimeBucket: "10-60m",
    }),
    fixtureCase("background-window-returned", "app.background.event", {
      kind: "window-returned",
      platform: "windows",
      via: "tray",
      windowlessBucket: "10-60m",
    }),
    fixtureCase("background-quit-cancelled", "app.background.event", {
      kind: "quit",
      platform: "linux",
      via: "tray",
      quitPrompt: "cancelled",
      windowlessBucket: "6-24h",
    }),
    fixtureCase("background-tray-failed", "app.background.event", {
      kind: "tray-failed",
      platform: "linux",
      reason: "no-icon",
    }),
    fixtureCase("background-setting-changed", "app.background.event", {
      kind: "setting-changed",
      platform: "macos",
      enabled: false,
      previousSetBy: "default",
    }),
    fixtureCase("background-hostile", "app.background.event", {
      kind: "window-returned",
      platform: "/private/os",
      via: "PRIVATE-CONTENT",
      windowlessBucket: 90_000,
      windowlessMs: 90_000,
      windowTitle: "PRIVATE-CONTENT",
      ...privateProperties,
    }),
  );
  for (const captureOutcome of ["retained", "partial", "none", "failed", "unobserved"]) {
    const rejected = captureOutcome === "partial" || captureOutcome === "failed";
    const retained = captureOutcome === "partial" || captureOutcome === "retained";
    cases.push(
      fixtureCase(
        `capture-v2-${captureOutcome}`,
        rejected
          ? "scient.operation.failed"
          : retained
            ? "scient.operation.completed"
            : "scient.operation.skipped",
        {
          operationKind: "compute-artifact",
          captureSchemaVersion: 2,
          captureSource: "interactive",
          captureOutcome,
          captureCoverage: captureOutcome === "unobserved" ? "partial" : "complete",
          captureReason: rejected
            ? "output-limit"
            : captureOutcome === "unobserved"
              ? "scan-entry-limit"
              : "none",
          retainedOutputCount: retained ? 1 : 0,
          rejectedOutputCount: rejected ? 1 : 0,
        },
      ),
    );
  }
  for (const correctionOutcome of ["disabled", "corrected", "fallback", "bypassed", "cancelled"]) {
    cases.push(
      fixtureCase(
        `voice-v2-${correctionOutcome}`,
        correctionOutcome === "cancelled"
          ? "voice.transcription.cancelled"
          : "voice.transcription.completed",
        {
          voiceSchemaVersion: 2,
          engineClass: "local-whisper",
          correctionOutcome,
          durationMs: 900,
          transcriptionDurationMs: 300,
          ...(correctionOutcome === "disabled" ? {} : { correctionDurationMs: 600 }),
          ...(correctionOutcome === "cancelled" ? { stage: "correcting" } : {}),
          audioDurationMs: 3000,
        },
      ),
    );
  }
  for (const name of [
    "feature.viewed",
    "scient.operation.started",
    "scient.operation.completed",
    "scient.operation.failed",
    "scient.operation.cancelled",
  ] as const) {
    cases.push(
      fixtureCase(
        "latex-visual",
        name,
        representativeInput(name, {
          feature: "latex-visual",
          operationKind: "latex-visual-edit",
          trigger: "user",
        }),
      ),
    );
  }
  cases.push(
    fixtureCase("provider-initial-warning", "provider.readiness.observed", {
      provider: "claudeAgent",
      state: "warning",
      runtimeSource: "system",
      checkFailure: "not_authenticated",
    }),
    fixtureCase("provider-unrecognized-values", "provider.readiness.observed", {
      provider: "private-label",
      state: "private-tag",
      runtimeSource: "private-runtime",
      checkFailure: "private-message",
      customField: "private-experiment",
    }),
    fixtureCase("visual-editable", "latex.visual.opened", { outcome: "editable" }),
    fixtureCase("visual-source-only", "latex.visual.opened", { outcome: "source-only-content" }),
    fixtureCase("visual-unavailable", "latex.visual.opened", {
      outcome: "unavailable",
      reason: "source-truncated",
    }),
    fixtureCase("visual-private-input", "latex.visual.opened", {
      outcome: "open-error",
      reason: "private-construct",
      customField: "private-experiment",
    }),
    fixtureCase("visual-source-fallback", "latex.visual.source-fallback", {
      outcome: "open-error",
      reason: "projection",
    }),
  );
  for (const fileType of ["csv", "none", "PRIVATE"]) {
    cases.push(
      fixtureCase(`file-${fileType.toLowerCase()}`, "panel.viewed", {
        category: "file-preview",
        fileType,
      }),
    );
  }
  for (const provider of ["scient", "omp", "muse", "acpRegistry"]) {
    for (const name of [
      "provider.turn.sent",
      "provider.turn.completed",
      "provider.turn.usage",
      "provider.installation.observed",
      "provider.installation.changed",
      "provider.lifecycle.completed",
    ] as const) {
      cases.push(fixtureCase(provider, name, representativeInput(name, { provider })));
    }
  }
  // Built-in browser: host names, closed values, counts and buckets only.
  const browserTab = {
    owner: "agent",
    takenOver: true,
    runtime: "server",
    headless: false,
    profile: "main",
  };
  const browserHostile = {
    ...privateProperties,
    owner: "someone@example.invalid",
    openedFor: "PRIVATE CONTENT",
    profile: "/private/fixture",
    site: "journals.example.org/private/fixture?q=PRIVATE-CONTENT",
    title: "PRIVATE-CONTENT",
    url: "https://journals.example.org/private/fixture",
    pageUrl: "https://journals.example.org/private/fixture",
    username: "someone",
  };
  cases.push(
    fixtureCase("agent-load", "browser.page.loaded", {
      ...browserTab,
      site: "journals.example.org",
      loadMs: 840,
      outcome: "loaded",
    }),
    fixtureCase("failed-load", "browser.page.loaded", {
      owner: "user",
      runtime: "desktop",
      headless: false,
      profile: "incognito",
      site: "local",
      loadMs: 120,
      outcome: "failed",
      errorCode: -105,
      errorName: "ERR_NAME_NOT_RESOLVED",
    }),
    fixtureCase("hostile", "browser.page.loaded", {
      ...browserHostile,
      outcome: "loaded",
      errorCode: 12.5,
      errorName: "PRIVATE-CONTENT",
    }),
    fixtureCase("papers-tab", "browser.tab.closed", {
      ...browserTab,
      popup: true,
      openedFor: "papers",
      lifetimeMs: 64_000,
      pageLoads: 3,
      pageFailures: 0,
      siteCount: 2,
    }),
    fixtureCase("paywall", "browser.page.blocked", {
      ...browserTab,
      site: "journals.example.org",
      block: "paywall",
      openedFor: "papers",
    }),
    fixtureCase("hostile", "browser.page.blocked", { ...browserHostile, block: "PRIVATE text" }),
    // Code-shaped names in closed fields, and an address as a site: none is a listed value.
    fixtureCase("identifier-shaped", "browser.page.blocked", {
      owner: "john.smith",
      runtime: "Lab-JaneDoe",
      profile: "Lab-JaneDoe",
      openedFor: "grant_proposal_2027",
      block: "grant_proposal_2027",
      site: "8.8.8.8",
    }),
    fixtureCase("ip-site", "browser.page.loaded", { ...browserTab, site: "ip", outcome: "loaded" }),
    fixtureCase("saved", "browser.download.finished", {
      ...browserTab,
      openedFor: "papers",
      site: "journals.example.org",
      outcome: "saved",
      sizeBytes: 2_400_000,
    }),
    fixtureCase("hostile", "browser.download.finished", {
      ...browserHostile,
      outcome: "saved",
      fileName: "PRIVATE-CONTENT.pdf",
      sizeBytes: -1,
    }),
    fixtureCase("viewed", "browser.site.viewed", {
      owner: "user",
      runtime: "desktop",
      profile: "main",
      site: "scholar.example.org",
      visibleMs: 95_000,
    }),
    fixtureCase("hostile", "browser.site.viewed", { ...browserHostile, visibleMs: "long" }),
    fixtureCase("turn", "browser.turn.summary", {
      provider: "claudeAgent",
      modelKey: "claude-opus-5",
      runRef: "3f9a0c1d2e4b5a67",
      turnOutcome: "completed",
      calls: 5,
      failures: 1,
      recoveredFailures: 1,
      longestFailureStreak: 1,
      endedOnFailure: false,
      totalMs: 9_300,
      p50Ms: 900,
      p95Ms: 6_000,
      maxMs: 6_000,
      openCalls: 1,
      openMs: 2_000,
      openMsBuckets: [0, 0, 1, 0, 0, 0, 0],
      actCalls: 4,
      actFailures: 1,
      actMs: 7_300,
      actMsBuckets: [1, 2, 0, 1, 0, 0, 0],
      siteCount: 2,
      sites: ["journals.example.org", "local"],
      siteCalls: [4, 1],
      siteFailures: [1, 0],
      actActions: ["click", "type"],
      actActionCalls: [3, 1],
      actActionFailures: [1, 0],
      failedSites: ["journals.example.org"],
      errorCodes: ["timeout"],
      loadErrors: 1,
      loadErrorCodes: [-102],
      accountNotes: 0,
    }),
    fixtureCase("hostile", "browser.turn.summary", {
      ...privateProperties,
      provider: "claudeAgent",
      modelKey: "claude-opus-5",
      runRef: "PRIVATE-CONTENT",
      calls: 3,
      actMsBuckets: [1, 2],
      snapshotMsBuckets: [1, 0, 0, 0, 0, 0, "/private/fixture"],
      sites: ["https://journals.example.org/private/fixture", "journals.example.org", "local"],
      siteCalls: [1, 1, 1],
      siteFailures: [0, 1],
      actActions: ["click", "type PRIVATE-CONTENT"],
      actActionCalls: [1, 1],
      actActionFailures: [0, 0],
      failedSites: ["someone@example.invalid", "journals.example.org"],
      errorCodes: ["PRIVATE CONTENT", "timeout"],
      loadErrorCodes: [-105, 1.5],
      title: "PRIVATE-CONTENT",
    }),
    fixtureCase("identifier-shaped", "browser.turn.summary", {
      provider: "codex",
      modelKey: "gpt-5",
      turnOutcome: "Lab-JaneDoe",
      calls: 2,
      sites: ["[2001:db8::1]", "journals.example.org"],
      siteCalls: [1, 1],
      actActions: ["JaneDoe", "click"],
      actActionCalls: [1, 1],
      errorCodes: ["grant_proposal_2027", "timeout"],
    }),
  );
  for (const { name, properties } of passThroughCases) {
    cases.push(fixtureCase("passthrough", name, { ...properties, ...privateProperties }));
  }
  return {
    schemaVersion: ANALYTICS_SCHEMA_VERSION,
    contractRevision: ANALYTICS_CONTRACT_REVISION,
    cases,
  };
}
