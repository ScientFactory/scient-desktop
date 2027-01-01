import type { ProviderConnectionMethod } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";

import { oneClickSignInMethod } from "./oneClickSignIn";

it.each<[ReadonlyArray<ProviderConnectionMethod>, ProviderConnectionMethod | null]>([
  [["codex_browser"], "codex_browser"],
  [["antigravity_google"], "antigravity_google"],
  [["cursor_browser"], "cursor_browser"],
  // The device code is shown in the setup view; the browser flow stays one click.
  [["codex_browser", "codex_device_code"], "codex_browser"],
  [["claude_console", "claude_subscription"], "claude_subscription"],
  [["claude_console"], null],
  [["antigravity_credentials"], null],
  [["droid_device_pairing"], null],
])("starts sign-in from the row with %j: %s", (methods, method) => {
  const provider = { connection: { methods, operation: null } } as unknown as ServerProvider;
  expect(oneClickSignInMethod(provider)).toBe(method);
});
