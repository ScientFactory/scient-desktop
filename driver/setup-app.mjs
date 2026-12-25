// Prepares a fresh state folder for one dev app: every real provider is off and the only agent is
// test-agent.mjs. Run before the app starts. Usage: node setup-app.mjs <home> <agentPort> <project>
import fs from "node:fs";
import path from "node:path";
const [home, agentPort, project] = process.argv.slice(2);
if (fs.existsSync(home)) throw new Error("The state folder must be new");
fs.mkdirSync(path.join(home, "scient-next-dev"), { recursive: true });
fs.mkdirSync(project, { recursive: true });
fs.writeFileSync(path.join(project, "README.md"), "# Browser click test\n");
const off = ["codex", "claudeAgent", "cursor", "muse", "pi", "opencode", "antigravity"];
fs.writeFileSync(path.join(home, "scient-next-dev", "settings.json"), JSON.stringify({
  defaultModelSelection: { instanceId: "testAgent", model: "test" },
  providerInstances: {
    ...Object.fromEntries(off.map((driver) => [driver, { driver, enabled: false }])),
    testAgent: { displayName: "Test agent", driver: "acpRegistry", config: {
      source: "local", commandPath: process.execPath, commandArgs: [path.join(import.meta.dirname, "test-agent.mjs"), agentPort] } },
  },
}, null, 1));
