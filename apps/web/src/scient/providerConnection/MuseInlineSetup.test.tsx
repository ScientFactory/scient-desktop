import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ProviderLifecycleController } from "./useProviderLifecycleController";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const auth = vi.hoisted(() => ({ state: null as ProviderAuthState | null }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: auth.state, error: null }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../../state/server", () => ({
  serverEnvironment: new Proxy({}, { get: () => () => ({}) }),
  providersByEnvironmentIgnoringCheckedAtAtom: {},
}));
vi.mock("./useProviderEnableAction", () => ({
  useProviderEnableAction: () => ({ access: "granted" }),
}));

const { MuseInlineSetup } = await import("./MuseInlineSetup");

const instanceId = ProviderInstanceId.make("muse");
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("muse"),
  enabled: true,
  installed: true,
  version: "1.4.7-R6101.1",
  status: "ready",
  auth: { status: "unknown", canLogout: true },
  checkedAt: "2026-10-13T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};
const idle: ProviderAuthState = {
  instanceId,
  flowId: null,
  phase: "idle",
  authorizationUrl: null,
  expiresAt: null,
  credentialOwner: "provider",
  accountVerified: false,
  methods: [
    { id: "muse_device", name: "Meta account", description: null, type: "agent" },
    { id: "muse_key", name: "Meta API key", description: null, type: "credentials" },
  ],
  interaction: null,
  message: null,
};

function render(state: ProviderAuthState) {
  auth.state = state;
  const controller = { openAuthorizationPage: vi.fn(async () => undefined) };
  return renderToStaticMarkup(
    <MuseInlineSetup
      controller={controller as unknown as ProviderLifecycleController}
      displayName="Muse Code"
      environmentId={EnvironmentId.make("environment")}
      provider={provider}
    />,
  );
}

describe("Muse composer account setup", () => {
  beforeEach(() => {
    auth.state = null;
  });

  it("asks for the API key in a secret field", () => {
    const markup = render({
      ...idle,
      flowId: "flow",
      phase: "waiting",
      interaction: {
        type: "credentials",
        id: "interaction",
        fields: [{ name: "apiKey", label: "Meta API key", secret: true }],
      },
    });
    expect(markup).toContain('type="password"');
    expect(markup).toContain("Meta API key");
  });
});
