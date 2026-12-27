import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { codexAuthHandoffUrl, readCodexAuthHandoff } from "./codexAuthHandoff.ts";

const authorizationUrl = () => {
  const url = new URL("https://auth.openai.com/api/accounts/authorize");
  url.search = new URLSearchParams({
    client_id: "dynamic_agent_client",
    response_type: "code",
    redirect_uri: "http://127.0.0.1:54213/auth/callback",
    state: "a".repeat(43),
    code_challenge_method: "S256",
    code_challenge: "b".repeat(43),
  }).toString();
  return url.toString();
};
const input = {
  authorizationUrl: authorizationUrl(),
  returnUrl: "http://127.0.0.1:3773/welcome#agents:remote-environment",
  environmentId: EnvironmentId.make("remote-environment"),
  instanceId: ProviderInstanceId.make("work-codex"),
  flowId: "flow-one",
};
describe("Codex desktop handoff (Scient)", () => {
  it("opens Scient desktop through the scheme it registers", () => {
    expect(codexAuthHandoffUrl(input)).toMatch(/^scient:\/\/auth\/codex\?request=/u);
    expect(codexAuthHandoffUrl(input, true)).toMatch(/^scient-next-dev:\/\/auth\/codex\?request=/u);
    const upstreamLink = codexAuthHandoffUrl(input).replace(/^scient:/u, "t3code:");
    expect(readCodexAuthHandoff(upstreamLink, false)).toBeUndefined();
  });

  it("refuses a handoff that returns to the hosted T3 origin", () => {
    expect(
      readCodexAuthHandoff(
        codexAuthHandoffUrl({ ...input, returnUrl: "https://app.t3.codes/welcome" }),
        false,
      ),
    ).toBeUndefined();
  });
});
