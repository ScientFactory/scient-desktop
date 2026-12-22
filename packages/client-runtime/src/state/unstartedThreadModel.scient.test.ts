import {
  DEFAULT_MODEL,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { resolveUnstartedThreadModelSelection } from "./unstartedThreadModel.ts";

const codex = ProviderInstanceId.make("codex");
const fallback = { instanceId: codex, model: "gpt-6.1-sol" };

const resolve = (seed: string, status: ServerProvider["status"], offered: string) => {
  const provider: Partial<ServerProvider> = {
    instanceId: codex,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    status,
    auth: { status: "authenticated" },
    models: [{ slug: offered, name: offered, isCustom: false, capabilities: null }],
  };
  return resolveUnstartedThreadModelSelection(
    {
      modelSelection: { instanceId: codex, model: seed },
      latestRun: null,
      itemCount: 0,
      runtime: null,
    },
    [provider as ServerProvider],
    () => fallback,
  ).model;
};

it("replaces the startup seed an older Codex doesn't offer, and keeps a model someone chose", () => {
  expect(resolve(DEFAULT_MODEL, "ready", "gpt-6.1-sol")).toBe("gpt-6.1-sol");
  expect(resolve(DEFAULT_MODEL, "ready", DEFAULT_MODEL)).toBe(DEFAULT_MODEL);
  // Its catalog isn't checked yet.
  expect(resolve(DEFAULT_MODEL, "warning", "gpt-6.1-sol")).toBe(DEFAULT_MODEL);
  expect(resolve("gpt-5.4", "ready", "gpt-6.1-sol")).toBe("gpt-5.4");
});
