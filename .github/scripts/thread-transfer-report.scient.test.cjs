const assert = require("node:assert/strict");
const test = require("node:test");

const { validateResult } = require("./thread-transfer-report.cjs");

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
