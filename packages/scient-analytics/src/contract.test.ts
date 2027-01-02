import { describe, expect, it } from "@effect/vitest";

import {
  ANALYTICS_TEXT_INPUT_LIMIT,
  durationBucket,
  modelKey,
  normalizeInheritedEvent,
} from "./contract.ts";
import { ANALYTICS_CONTRACT_REVISION, eventContractViolation } from "./wireContract.ts";

const context = {
  appVersion: "0.0.32",
  buildChannel: "development" as const,
};

describe("Scient analytics contract", () => {
  it("does not turn inherited terminal notifications into duplicate successes", () => {
    for (const terminalStatus of ["completed", "failed", "cancelled", "interrupted"]) {
      expect(
        normalizeInheritedEvent(
          "provider.turn.completed",
          { provider: "pi", terminalStatus },
          context,
        ),
      ).toMatchObject({
        name: "provider.turn.usage",
        privacyLevel: "product",
        properties: {
          terminalStatus:
            terminalStatus === "cancelled" || terminalStatus === "interrupted"
              ? "stopped"
              : terminalStatus,
          usageStatus: "unavailable",
        },
      });
    }
    expect(
      normalizeInheritedEvent("provider.turn.completed", { provider: "pi" }, context)?.name,
    ).toBe("provider.turn.completed");
  });

  it("sends driver and model names as the code passes them, as T3 does", () => {
    const event = normalizeInheritedEvent(
      "provider.turn.sent",
      { provider: "newDriver", model: "lab-model-7b" },
      context,
    );
    expect(event?.properties).toMatchObject({
      provider: "newDriver",
      modelKey: "lab-model-7b",
      attachmentCountBucket: "unknown",
    });
    expect(event?.properties).not.toHaveProperty("hasInput");
    expect(
      normalizeInheritedEvent("provider.turn.sent", { hasInput: false }, context)?.properties
        .hasInput,
    ).toBe(false);
    const freeText = normalizeInheritedEvent(
      "provider.turn.sent",
      { provider: "a sentence, not a driver", model: "  Lab   Model 7B!  " },
      context,
    );
    expect(freeText?.properties).toMatchObject({ provider: "other", modelKey: "lab model 7b!" });
  });
  it("folds model aliases and pinned versions, and sends other model ids as they are", () => {
    expect(modelKey("gpt-5-codex")).toBe("gpt-5.4");
    expect(modelKey("claude-opus-4-6-20251117")).toBe("claude-opus-4-6");
    expect(modelKey("claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(modelKey("anthropic/claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(modelKey("lab-model-alpha")).toBe("lab-model-alpha");
    expect(modelKey("gemini-4-argon")).toBe("gemini-4-argon");
    expect(modelKey("A Model\tName  with Spaces")).toBe("a model name with spaces");
    expect(modelKey(`x${"y".repeat(300)}`)).toHaveLength(120);
    for (const privateLooking of [
      "https://models.example.test/v1",
      "/Users/someone/model.gguf",
      "C:\\models\\local.gguf",
      "someone@example.test",
    ])
      expect(modelKey(privateLooking)).toBe("other");
    expect(modelKey("   ")).toBe("unknown");
    expect(modelKey(undefined)).toBe("unknown");
  });

  it("says why a sign-in failed and which page it waited on, from closed values only", () => {
    const failed = normalizeInheritedEvent(
      "provider.lifecycle.failed",
      {
        provider: "claudeAgent",
        action: "sign-in",
        stage: "waiting_for_browser",
        failureClass: "unknown",
        failureReason: "timeout",
        signInPage: "manual_fallback",
      },
      context,
    );
    expect(failed?.properties).toMatchObject({
      failureReason: "timeout",
      signInPage: "manual_fallback",
    });
    const completed = normalizeInheritedEvent(
      "provider.lifecycle.completed",
      {
        provider: "claudeAgent",
        action: "sign-in",
        stage: "verifying",
        signInPage: "primary",
        failureReason: "timeout",
      },
      context,
    );
    expect(completed?.properties).toMatchObject({ signInPage: "primary" });
    expect(completed?.properties).not.toHaveProperty("failureReason");
    const started = normalizeInheritedEvent(
      "provider.lifecycle.started",
      { provider: "claudeAgent", action: "sign-in", stage: "starting", signInPage: "primary" },
      context,
    );
    expect(started?.properties).not.toHaveProperty("signInPage");
    const stray = normalizeInheritedEvent(
      "provider.lifecycle.failed",
      {
        provider: "claudeAgent",
        action: "sign-in",
        stage: "waiting_for_browser",
        failureReason: "the user's browser at /private/path",
        signInPage: "https://example.invalid",
      },
      context,
    );
    expect(stray?.properties).not.toHaveProperty("signInPage");
    expect(JSON.stringify(stray)).not.toContain("private");
  });

  it("uses bounded duration and failure values", () => {
    expect(durationBucket(450)).toBe("under-1s");
    expect(durationBucket(75_000)).toBe("1-3m");
    expect(durationBucket(Number.POSITIVE_INFINITY)).toBe("unknown");

    expect(
      normalizeInheritedEvent(
        "provider.turn.failed",
        {
          provider: "codex",
          model: "gpt-5.6-sol",
          durationMs: 75_000,
          failureClass: "a private raw error",
        },
        context,
      ),
    ).toMatchObject({
      properties: {
        modelKey: "gpt-5.6-sol",
        durationBucket: "1-3m",
        failureClass: "unknown",
      },
    });
    // The run's hash and the agent build pass; anything shaped otherwise is dropped.
    const run = (runRef: string, providerVersion: string) =>
      normalizeInheritedEvent(
        "provider.turn.failed",
        { provider: "scient", runRef, providerVersion, started: false },
        context,
      )?.properties;
    expect(run("0123456789abcdef", "0.1.11")).toMatchObject({
      runRef: "0123456789abcdef",
      providerVersion: "0.1.11",
      started: false,
    });
    expect(run("private-run-id", "custom build")).not.toHaveProperty("runRef");
    expect(run("private-run-id", "custom build")).not.toHaveProperty("providerVersion");

    // A turn that went to a user's own endpoint says so; only a boolean passes.
    const endpoint = (customEndpoint: unknown) =>
      normalizeInheritedEvent(
        "provider.turn.failed",
        { provider: "claudeAgent", customEndpoint },
        context,
      )?.properties;
    expect(endpoint(true)).toMatchObject({ customEndpoint: true });
    expect(endpoint("proxy.example")).not.toHaveProperty("customEndpoint");
  });

  it("never sends free text, paths, links, email addresses or nested objects", () => {
    const event = normalizeInheritedEvent(
      "provider.request.completed",
      {
        provider: "codex",
        serviceTier: "fast",
        inputTokens: 12,
        tags: ["a", "b"],
        prompt: "short",
        Message: "short",
        errorMessage: "short",
        file: "C:\\Users\\someone\\notes.txt",
        relative: "./notes/today.md",
        home: "~/notes",
        nestedPath: "data/Users/someone/x",
        link: "https://example.com/x",
        fileLink: "file:x",
        who: "someone@example.com",
        list: ["ok", "/etc/passwd"],
        long: "x".repeat(257),
        nested: { a: 1 },
        notFinite: Number.NaN,
        "bad key": 1,
      },
      context,
    );
    expect(event?.properties).toEqual({
      provider: "codex",
      serviceTier: "fast",
      inputTokens: 12,
      tags: ["a", "b"],
      ...context,
      contractRevision: ANALYTICS_CONTRACT_REVISION,
    });
  });

  it("keeps every event within the wire limits", () => {
    const many = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`field${index}`, "y".repeat(250)]),
    );
    const event = normalizeInheritedEvent("bulk.event", many, context);
    if (!event) throw new Error("Missing event");
    expect(
      eventContractViolation({
        name: event.name,
        privacyLevel: event.privacyLevel,
        consentLevel: event.privacyLevel,
        properties: event.properties,
      }),
    ).toBeNull();
    expect(event.properties.contractRevision).toBe(ANALYTICS_CONTRACT_REVISION);
  });

  it("accepts only hashed owner ids from a known source", () => {
    const ownerId = "a".repeat(64);
    expect(
      normalizeInheritedEvent(
        "install.owner_observed",
        { ownerSource: "claude", ownerId, observedBy: "server", email: "private@example.invalid" },
        context,
      )?.properties,
    ).toEqual({
      ownerSource: "claude",
      ownerId,
      observedBy: "server",
      ...context,
      contractRevision: ANALYTICS_CONTRACT_REVISION,
    });
    for (const properties of [
      { ownerSource: "claude", ownerId: "user-raw-account-id" },
      { ownerSource: "claude", ownerId: "A".repeat(64) },
      { ownerSource: "email", ownerId },
      {},
    ])
      expect(normalizeInheritedEvent("install.owner_observed", properties, context)).toBeNull();
  });

  it("keeps who started a turn on its usage event", () => {
    const usage = normalizeInheritedEvent(
      "provider.turn.completed",
      {
        provider: "codex",
        terminalStatus: "completed",
        createdBy: "agent",
        creationSource: "mcp",
        scheduled: true,
        subagent: false,
      },
      context,
    );
    expect(usage).toMatchObject({
      name: "provider.turn.usage",
      properties: { createdBy: "agent", creationSource: "mcp", scheduled: true, subagent: false },
    });
    const freeText = normalizeInheritedEvent(
      "provider.turn.completed",
      { provider: "codex", terminalStatus: "completed", createdBy: "some one" },
      context,
    );
    expect(freeText?.properties).not.toHaveProperty("createdBy");
  });

  it("records client and feature events without free text", () => {
    const turn = normalizeInheritedEvent(
      "client.turn.requested",
      {
        surface: "desktop",
        clientDeviceType: "desktop",
        clientOs: "macOS",
        connectionMethod: "direct",
        clientAppVersion: "9.9.9",
        appVersion: "9.9.9",
      },
      context,
    );
    expect(turn?.properties).toEqual({
      surface: "desktop",
      clientDeviceType: "desktop",
      clientOs: "macOS",
      connectionMethod: "direct",
      clientAppVersion: "9.9.9",
      ...context,
      contractRevision: ANALYTICS_CONTRACT_REVISION,
    });
    const feature = normalizeInheritedEvent(
      "feature.used",
      { feature: "checkpoint.rollback", variant: "with_files", surface: "web" },
      context,
    );
    expect(feature?.properties).toMatchObject({
      feature: "checkpoint.rollback",
      variant: "with_files",
      surface: "web",
    });
    const unsafe = normalizeInheritedEvent(
      "feature.used",
      { feature: "/Users/private/file", variant: "a private sentence" },
      context,
    );
    expect(unsafe?.properties).toMatchObject({ feature: "other", surface: "unknown" });
    expect(unsafe?.properties).not.toHaveProperty("variant");
  });

  it("measures agent tools without arguments or free text", () => {
    const tool = normalizeInheritedEvent(
      "mcp.tool.invoked",
      {
        tool: "delegate_task",
        callerProvider: "claudeAgent",
        callerModel: "lab-model",
        targetProvider: "codex",
        outcome: "error",
        errorCode: "a private error sentence",
        durationMs: 1200,
        crossProvider: true,
        prompt: "PRIVATE",
      },
      context,
    );
    expect(tool?.properties).toMatchObject({
      tool: "delegate_task",
      callerProvider: "claudeAgent",
      callerModel: "lab-model",
      targetProvider: "codex",
      outcome: "error",
      durationMs: 1200,
      crossProvider: true,
    });
    expect(JSON.stringify(tool)).not.toMatch(/private|PRIVATE/u);
    const finished = normalizeInheritedEvent(
      "mcp.delegated_task.finished",
      { status: "completed", callerProvider: "codex", targetProvider: "grok", durationSeconds: 90 },
      context,
    );
    expect(finished?.properties).toMatchObject({
      status: "completed",
      targetProvider: "grok",
      durationSeconds: 90,
    });
  });

  it("sends slow startups and update restarts in minutes, and keeps earlier builds' over-60s", () => {
    const startup = (input: Record<string, unknown>) =>
      normalizeInheritedEvent("app.startup.timing", input, context)?.properties;
    expect(
      startup({
        uiReadyBucket: "3-10m",
        backendReadyBucket: "over-60s",
        windowShownBucket: "1-3m",
        restartReadyBucket: "over-10m",
      }),
    ).toMatchObject({
      uiReadyBucket: "3-10m",
      backendReadyBucket: "over-60s",
      windowShownBucket: "1-3m",
      restartReadyBucket: "over-10m",
    });
    for (const restartReadyBucket of ["over-60s", "74.9s", 75_000, null])
      expect(startup({ restartReadyBucket })).not.toHaveProperty("restartReadyBucket");
  });

  it("allows only coarse observed intervals on the corresponding performance facts", () => {
    const intervals = {
      downloadElapsedBucket: "15-30s",
      firstProgressBucket: "4-8s",
      longestProgressGapBucket: "8-15s",
      progressToEndBucket: "2-4s",
      progressPattern: "counter-reset",
    };
    const startup = { restoreBucket: "8-15s", windowToReadyBucket: "2-4s" };
    for (const outcome of ["completed", "failed"]) {
      const event = normalizeInheritedEvent(
        "app.update.outcome",
        {
          ...intervals,
          ...startup,
          step: "download",
          outcome,
          durationMs: 21_000,
        },
        context,
      )!;
      expect(event.properties).toMatchObject({ ...intervals, durationBucket: "under-1m" });
      expect(event.properties).not.toHaveProperty("windowToReadyBucket");
      expect(eventContractViolation({ ...event, consentLevel: "diagnostic" })).toBeNull();
    }
    for (const [step, outcome] of [
      ["download", "started"],
      ["check", "completed"],
    ]) {
      const props = normalizeInheritedEvent(
        "app.update.outcome",
        {
          ...intervals,
          step,
          outcome,
        },
        context,
      )?.properties;
      for (const key of Object.keys(intervals)) expect(props).not.toHaveProperty(key);
    }
    const invalid = normalizeInheritedEvent(
      "app.update.outcome",
      {
        step: "download",
        outcome: "failed",
        downloadElapsedBucket: 4000,
        firstProgressBucket: "300ms",
        longestProgressGapBucket: 35600000000,
        progressToEndBucket: "over-60s",
        progressPattern: "PRIVATE",
        firstReportNanos: 1234,
      },
      context,
    )?.properties;
    for (const key of [...Object.keys(intervals), "firstReportNanos"])
      expect(invalid).not.toHaveProperty(key);
    const launch = normalizeInheritedEvent(
      "app.startup.timing",
      {
        ...startup,
        ...intervals,
        launchId: "PRIVATE",
      },
      context,
    )!;
    expect(launch.properties).toMatchObject(startup);
    expect(launch.properties).not.toHaveProperty("progressPattern");
    expect(launch.properties).not.toHaveProperty("launchId");
    expect(eventContractViolation({ ...launch, consentLevel: "diagnostic" })).toBeNull();
  });

  it("sends background-running summaries with closed values, counts only daily and at Quit", () => {
    const daily = normalizeInheritedEvent(
      "app.background.summary",
      {
        reason: "daily",
        platform: "windows",
        enabled: true,
        setBy: "person",
        windowlessCount: 4,
        windowlessTimeBucket: "1-6h",
        machineName: "PRIVATE-HOST",
      },
      context,
    );
    expect(daily).toEqual({
      name: "app.background.summary",
      privacyLevel: "essential",
      priority: "summary",
      properties: {
        appVersion: "0.0.32",
        buildChannel: "development",
        contractRevision: ANALYTICS_CONTRACT_REVISION,
        reason: "daily",
        platform: "windows",
        enabled: true,
        setBy: "person",
        windowlessCount: 4,
        windowlessTimeBucket: "1-6h",
      },
    });

    const launch = normalizeInheritedEvent(
      "app.background.summary",
      { reason: "launch", platform: "linux", enabled: "yes", setBy: "admin", windowlessCount: 2 },
      context,
    );
    expect(launch?.properties).toMatchObject({
      reason: "launch",
      platform: "linux",
      enabled: false,
      setBy: "unknown",
    });
    expect(launch?.properties).not.toHaveProperty("windowlessCount");
    const quit = normalizeInheritedEvent(
      "app.background.summary",
      { reason: "quit", platform: "windows", windowlessCount: 1, windowlessTimeBucket: "1-10m" },
      context,
    );
    expect(quit?.properties).toMatchObject({
      reason: "quit",
      windowlessCount: 1,
      windowlessTimeBucket: "1-10m",
    });
  });

  describe("built-in browser", () => {
    const tabEvents = [
      "browser.page.loaded",
      "browser.tab.closed",
      "browser.page.blocked",
      "browser.download.started",
      "browser.download.finished",
      "browser.site.viewed",
    ];

    it("sends no address, path, title, form value or name from hostile browser input", () => {
      const hostile = {
        site: "journals.example.org/private?q=secret",
        url: "https://journals.example.org/private?q=secret",
        pageUrl: "https://journals.example.org/private",
        title: "Secret title",
        username: "someone",
        value: "typed secret",
        fileName: "secret.pdf",
        owner: "someone@example.org",
        openedFor: "secret words",
        profile: "/Users/someone/profile",
      };
      for (const name of tabEvents) {
        const event = normalizeInheritedEvent(name, hostile, context)!;
        expect(JSON.stringify(event.properties), name).not.toMatch(/secret|someone|private/iu);
      }
      const summary = normalizeInheritedEvent(
        "browser.turn.summary",
        {
          ...hostile,
          sites: ["https://secret.example.org/", "printer", "journals.example.org"],
          siteCalls: [1, 2, 3],
          siteFailures: [0, 1, 0],
          failedSites: ["someone@example.org", "journals.example.org"],
          actActions: ["type secret", "click"],
          actActionCalls: [1, 1],
          actActionFailures: [1],
          errorCodes: ["secret words", "timeout"],
          actMsBuckets: [1, 2, 3],
        },
        context,
      )!;
      expect(summary.properties).toMatchObject({
        sites: ["journals.example.org"],
        siteCalls: [3],
        siteFailures: [0],
        failedSites: ["journals.example.org"],
        actActions: ["click"],
        actActionCalls: [1],
        errorCodes: ["timeout"],
      });
      expect(summary.properties).not.toHaveProperty("actActionFailures");
      expect(summary.properties).not.toHaveProperty("actMsBuckets");
      expect(JSON.stringify(summary.properties)).not.toMatch(/secret|someone|private|printer/iu);
    });

    it("sends only listed values in closed browser fields and no IP address as a site", () => {
      const names = ["john.smith", "Lab-JaneDoe", "grant_proposal_2027"];
      for (const name of names) {
        const tabFields = {
          owner: name,
          profile: name,
          openedFor: name,
          runtime: name,
          block: name,
          outcome: name,
        };
        for (const event of tabEvents) {
          const properties = normalizeInheritedEvent(event, tabFields, context)!.properties;
          expect(JSON.stringify(properties), `${event} ${name}`).not.toContain(name);
        }
        const summary = normalizeInheritedEvent(
          "browser.turn.summary",
          {
            turnOutcome: name,
            errorCodes: [name, "timeout"],
            actActions: [name, "click"],
            actActionCalls: [1, 2],
          },
          context,
        )!.properties;
        expect(JSON.stringify(summary), name).not.toContain(name);
        expect(summary).toMatchObject({
          errorCodes: ["timeout"],
          actActions: ["click"],
          actActionCalls: [2],
        });
      }
      // The producer reports a cancelled turn as `cancelled`.
      expect(
        normalizeInheritedEvent("browser.turn.summary", { turnOutcome: "cancelled" }, context)
          ?.properties,
      ).toMatchObject({ turnOutcome: "cancelled" });
      // A site is a host name: a file name or an address is not one unless it looks like a host.
      const site = (value: string) =>
        normalizeInheritedEvent("browser.site.viewed", { site: value }, context)?.properties.site;
      expect(site("Lab-JaneDoe")).toBeUndefined();
      expect(site("grant_proposal_2027")).toBeUndefined();
      expect(site("8.8.8.8")).toBeUndefined();
      expect(site("[2001:db8::1]")).toBeUndefined();
      expect(site("ip")).toBe("ip");
      // Dotted names are host-shaped, so they pass as sites; the browser only reports real hosts.
      expect(site("thesis-draft.pdf")).toBe("thesis-draft.pdf");
      expect(site("john.smith")).toBe("john.smith");
    });
  });
});

it("discards protected field events from older clients", () => {
  for (const facts of [
    { feature: "accounts.autofill", kind: "protected", stage: "offered" },
    { feature: "accounts.detail_lookup", result: "manual", outcome: "ok" },
  ])
    expect(normalizeInheritedEvent("feature.used", facts, context)).toBeNull();
});
it("keeps only coarse categories for detail operations, lookups and recommendations", () => {
  for (const facts of [
    {
      feature: "accounts.autofill",
      stage: "filled",
      kind: "address",
      basis: "ambiguous",
      choices: "many",
      speed: "fast",
      position: "other",
      chosenBasis: "profile",
    },
    { feature: "accounts.autofill", stage: "failed", outcome: "stale", kind: "email" },
    {
      feature: "accounts.detail_lookup",
      variant: "field",
      result: "none",
      basis: "purpose_mismatch",
      outcome: "ok",
    },
    {
      feature: "accounts.personal_details",
      variant: "insert",
      outcome: "error",
      failureClass: "conflict",
    },
  ]) {
    const extra = {
      value: "sentinel",
      site: "sentinel",
      profileId: "sentinel",
      label: "sentinel",
      url: "sentinel",
      task: "sentinel",
      token: "sentinel",
      error: "sentinel",
      id: "sentinel",
    };
    const normalized = normalizeInheritedEvent(
      "feature.used",
      { ...facts, ...extra, durationMs: 423 },
      context,
    )!;
    expect(normalized.properties).toMatchObject(facts);
    expect(JSON.stringify(normalized)).not.toContain("sentinel");
    expect(eventContractViolation({ ...normalized, consentLevel: "product" })).toBeNull();
    const invalid = Object.fromEntries(Object.keys(facts).map((k) => [k, "sentinel"]));
    expect(
      JSON.stringify(
        normalizeInheritedEvent("feature.used", { ...invalid, feature: facts.feature }, context),
      ),
    ).not.toContain("sentinel");
  }
});
it("only sends fixed HUJI facts, even if arbitrary setup fields are supplied", () => {
  const extra = {
    pin: "synthetic",
    id: "synthetic",
    sealed: "synthetic",
    site: "synthetic",
    sample: "synthetic",
    notice: "synthetic",
    trialId: "synthetic",
  };
  for (const facts of [
    {
      feature: "accounts.huji_setup",
      variant: "guided",
      stage: "captured",
      reveal: "prompted",
      browserPlatform: "macos",
    },
    {
      feature: "accounts.huji_setup",
      variant: "guided",
      stage: "closed",
      closedAt: "capture",
      browserPlatform: "macos",
    },
    {
      feature: "accounts.huji_profile",
      durationMs: 120,
      outcome: "ok",
    },
    {
      feature: "accounts.huji_trial",
      browser: "managed",
      browserState: "installed",
      purpose: "first",
      retry: false,
      reached: "submit",
      durationMs: 100,
      variant: "import",
      stage: "refused",
      timing: "sample",
      interval: 30,
      response: "refusal",
      refusalBefore: false,
      navigation: "changed",
      outcome: "error",
    },
  ]) {
    const normalized = normalizeInheritedEvent("feature.used", { ...facts, ...extra }, context)!;
    expect(normalized.properties).toMatchObject(facts);
    expect(JSON.stringify(normalized)).not.toContain("synthetic");
    expect(eventContractViolation({ ...normalized, consentLevel: "product" })).toBeNull();
    const invalid = Object.fromEntries(Object.keys(facts).map((key) => [key, "synthetic"]));
    expect(
      JSON.stringify(
        normalizeInheritedEvent("feature.used", { ...invalid, feature: facts.feature }, context),
      ),
    ).not.toContain("synthetic");
  }
});

describe("names and descriptions people wrote", () => {
  const named = (value: string, key = "extensionName") =>
    normalizeInheritedEvent("extension.observed", { owner: "codex", [key]: value }, context)
      ?.properties[key];

  it("finds paths inside Markdown, quotes and brackets, and Windows paths with spaces", () => {
    expect(named("See `~/patient-a/results.csv` now")).toBe("See `[path]` now");
    expect(named("Data (/tmp/case.txt) here")).toBe("Data ([path]) here");
    expect(named('Open "C:\\Lab\\case.log".')).toBe('Open "[path]".');
    expect(named("Log C:\\Program Files\\Lab\\case.log done")).toBe("Log [path] done");
    expect(named("Notes at /Users/Jane Doe/notes.txt end")).toBe("Notes at [path] end");
    expect(named("Reads `data/run1/output.json` files")).toBe("Reads `[path]` files");
    expect(named("C:\\Users\\Jane Doe\\notes.txt")).toBeUndefined();
    // Registry names, scoped packages and plain slashes are not paths.
    expect(named("io.github.example/papers")).toBe("io.github.example/papers");
    expect(named("@lab/research")).toBe("@lab/research");
    expect(named("and/or works; use / here")).toBe("and/or works; use / here");
  });

  it("finds an address before any cut, and never cuts a marker or a partial address", () => {
    expect(named(`${"x".repeat(70)} alice+test@example.org`)).toBe(`${"x".repeat(70)} [email]`);
    // No room for the whole marker: it is left out, never cut to `[ema`.
    expect(named(`${"x".repeat(76)} alice+test@example.org`)).toBe("x".repeat(76));
    expect(named("Mail [alice@lab.org] or 'bob@lab.org'.")).toBe("Mail [[email]] or '[email]'.");
    // A producer's cut at the input limit may end inside an address: that token is dropped.
    const cut = `${"word ".repeat(817)}alice+test@zzz.org`.slice(0, ANALYTICS_TEXT_INPUT_LIMIT);
    expect(cut.length).toBe(ANALYTICS_TEXT_INPUT_LIMIT);
    expect(named(cut)).not.toMatch(/alice|zzz/u);
    expect(named("[path] [email]")).toBeUndefined();
    expect(named("Call +1 (415) 555-0100 now")).toBe("Call [number] now");
    expect(named("github.com/alice/private-repo")).toBeUndefined();
  });

  it("gives a registry-shaped name no pass, and closes extension actions on feature.used", () => {
    expect(named("org.example/12345678", "connector")).toBe("org.example/[number]");
    expect(named(`io.github.example/${"p".repeat(120)}`, "connector")).toHaveLength(80);
    const action = normalizeInheritedEvent(
      "feature.used",
      {
        feature: "providers.plugin.action",
        variant: "install",
        surface: "desktop",
        providerInstance: "Jane jane@lab.org",
        plugin: "lab-tools",
        marketplace: "lab-market",
        version: "1.2.3",
        scope: "user",
        pluginSource: "local",
        extra: "dropped",
      },
      context,
    )?.properties;
    expect(action).toMatchObject({
      feature: "providers.plugin.action",
      variant: "install",
      providerInstance: "Jane [email]",
      plugin: "lab-tools",
      marketplace: "lab-market",
    });
    for (const key of ["version", "scope", "pluginSource", "extra"])
      expect(action).not.toHaveProperty(key);
  });
});
