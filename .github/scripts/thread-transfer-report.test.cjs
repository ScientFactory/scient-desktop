const assert = require("node:assert/strict");
const test = require("node:test");

const {
  renderComment,
  validateResult,
  validateScenarios,
} = require("./thread-transfer-report.cjs");

function result(overrides = {}) {
  const observed = {
    totalWireBytes: 2_200_000,
    threadSnapshotWireBytes: 1_950_000,
    threadSnapshotDecodedBytes: 9_100_000,
    measuredTurnWebSocketWireBytes: 250_000,
    measuredTurnWebSocketDecodedBytes: 1_150_000,
    measuredTurnWebSocketMessages: 15,
  };
  const ceiling = {
    totalWireBytes: 2_900_000,
    threadSnapshotWireBytes: 2_600_000,
    measuredTurnWebSocketWireBytes: 320_000,
    measuredTurnWebSocketDecodedBytes: 1_550_000,
    measuredTurnWebSocketMessages: 20,
  };
  return {
    schemaVersion: 1,
    scenario: {
      id: "thread-transfer-v1",
      historyTurns: 10,
      historyCommandToolsPerTurn: 5,
      historyMcpResultBytes: 900_000,
      measuredCommandTools: 20,
      measuredMcpResultBytes: 1_100_000,
    },
    providers: {
      codex: { observed: { ...observed, ...overrides }, ceiling },
      claudeAgent: { observed, ceiling },
    },
  };
}

function scenarios(overrides = {}) {
  const rows = [
    {
      phase: "long turn finished, cold open",
      metric: "HTTP decoded",
      unit: "bytes",
      observed: 390_000,
      ceiling: 420_000,
    },
    {
      phase: "idle thread resume",
      metric: "WebSocket messages",
      unit: "count",
      observed: 1,
      ceiling: 1,
    },
  ];
  return {
    schemaVersion: 1,
    providers: { codex: [{ ...rows[0], ...overrides }, rows[1]], claudeAgent: rows },
  };
}

test("validates the fixed artifact schema", () => {
  assert.equal(validateResult(result()).schemaVersion, 1);
  assert.throws(
    () => validateResult({ ...result(), injectedMarkdown: "@everyone" }),
    /unexpected fields/,
  );
  assert.throws(
    () => validateResult(result({ totalWireBytes: "lots" })),
    /non-negative safe integer/,
  );

  assert.equal(validateScenarios(scenarios()).schemaVersion, 1);
  for (const phase of ["@everyone", "[link](https://example.com)", "a | b", "<img>", ""]) {
    assert.throws(() => validateScenarios(scenarios({ phase })), /short plain label/);
  }
  assert.throws(() => validateScenarios(scenarios({ note: "extra" })), /unexpected fields/);
  assert.throws(() => validateScenarios(scenarios({ ceiling: null })), /non-negative safe integer/);
  assert.throws(
    () =>
      validateScenarios(scenarios({ phase: "idle thread resume", metric: "WebSocket messages" })),
    /repeats an earlier row/,
  );
});

test("distinguishes startup transports and historical artifacts", () => {
  const current = result();
  current.schemaVersion = 2;
  current.scenario.id = "thread-transfer-v2";
  current.scenario.startupTransport = ["full-compact-http-with-live-cursor"];
  validateResult(current);
  const render = (baseline) =>
    renderComment({
      current,
      baseline,
      currentRun: { sha: "bbbbbbbb", conclusion: "success", url: "https://example.com/current" },
      baselineRun: { sha: "aaaaaaaa", matchesBase: true, url: "https://example.com/baseline" },
    });
  assert.match(render(current), /Full compact HTTP snapshot with live cursor/);
  assert.doesNotMatch(render(current), /fixture changed/);
  const historical = result();
  historical.scenario.id = "thread-transfer-v2";
  assert.match(render(validateResult(historical)), /fixture changed/);
  const bounded = structuredClone(current);
  bounded.scenario.startupTransport = ["bounded-compact-http-with-live-cursor"];
  assert.match(render(validateResult(bounded)), /fixture changed/);
});

test("rejects untrusted transport metadata while preserving historical artifacts", () => {
  assert.equal(validateResult(result()).schemaVersion, 1);
  for (const transport of [
    undefined,
    "full-compact-http-with-live-cursor",
    [],
    ["@everyone"],
    ["toString"],
    ["full-compact-http-with-live-cursor", "full-compact-http-with-live-cursor"],
  ]) {
    const current = result();
    current.schemaVersion = 2;
    current.scenario.startupTransport = transport;
    assert.throws(() => validateResult(current), /unique supported transports/);
  }
  const injected = result();
  injected.schemaVersion = 2;
  injected.scenario.startupTransport = ["full-compact-http-with-live-cursor"];
  injected.scenario.injectedMarkdown = "@everyone";
  assert.throws(() => validateResult(injected), /unexpected fields/);
});

test("renders baseline, impact, ceiling, and ceiling changes", () => {
  const baseline = result();
  const current = result({ measuredTurnWebSocketWireBytes: 260_000 });
  current.providers.codex.ceiling = {
    ...current.providers.codex.ceiling,
    measuredTurnWebSocketWireBytes: 330_000,
  };
  const comment = renderComment({
    current,
    baseline,
    currentRun: {
      sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      conclusion: "success",
      url: "https://github.com/pingdotgg/t3code/actions/runs/2",
    },
    baselineRun: {
      sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      matchesBase: true,
      url: "https://github.com/pingdotgg/t3code/actions/runs/1",
    },
  });

  assert.match(comment, /Main baseline \| This PR \| Impact \| PR ceiling/);
  assert.match(comment, /\+9\.8 KiB \(\+4\.0%\)/);
  assert.match(comment, /This PR changes transfer ceilings/);
  assert.match(comment, /312\.5 KiB → 322\.3 KiB/);
  assert.match(comment, /<!-- t3-thread-transfer-report -->/);
  assert.match(
    comment,
    /<!-- t3-thread-transfer-result-sha:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb -->/,
  );
});
