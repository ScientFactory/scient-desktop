// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import catalog from "../../scient/providerLifecycle/bundled-managed-runtime-catalog.json" with { type: "json" };

/**
 * These fixtures qualify the bundled release, whose wire behavior is
 * version-specific. SCIENT_DROID_TEST_VERSION names another release under test.
 */
export async function qualifyDroidTestBinary(binary: string | undefined): Promise<void> {
  if (!binary) return;
  const expected = process.env.SCIENT_DROID_TEST_VERSION?.trim() || catalog.providers.droid.version;
  const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(binary, ["--version"], {
    timeout: 5_000,
    maxBuffer: 64 * 1024,
    env: { ...process.env, FACTORY_DROID_AUTO_UPDATE_ENABLED: "false" },
  });
  const actual = stdout.trim();
  const diagnostic = `Droid live qualification: ${binary}; expected ${expected}; reported ${actual}`;
  if (actual !== expected && actual !== `v${expected}`) {
    throw new Error(`${diagnostic}. Select the bundled runtime with SCIENT_DROID_TEST_BINARY.`);
  }
  process.stdout.write(`${diagnostic}\n`);
}

/**
 * The Factory API stub's reply. Since Droid 0.236.0 a session starts only when
 * the API key's identity names a user and an organization, as Factory's real
 * `/api/cli/whoami` does; every other Factory endpoint accepts an empty object.
 */
export function factoryFixtureBody(url: string | undefined): string {
  return url?.startsWith("/api/cli/whoami")
    ? '{"userId":"scient-fixture-user","orgId":"scient-fixture-org"}'
    : "{}";
}
