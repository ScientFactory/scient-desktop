import { ExtensionsError, ScientPluginId } from "@t3tools/contracts/scient/extensions";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vitest";

import { installOrReplacePlugin } from "./installOrReplacePlugin";

const refused = AsyncResult.failure(
  Cause.fail(
    new ExtensionsError({
      reason: "invalid-input",
      message: "Scient already has a different plugin named 'lab'.",
      sameNamePlugin: {
        pluginId: ScientPluginId.make("lab"),
        displayName: "Acme Lab",
        revision: "pair-1",
      },
    }),
  ),
);

it.each([
  { answer: true, calls: [[], ["pair-1"]] },
  { answer: false, calls: [[]] },
])(
  "replaces a same-name plugin only when the person agrees: $answer",
  async ({ answer, calls }) => {
    const confirm = vi.fn(async (_installedName: string) => answer);
    const install = vi.fn(async (replace?: string) =>
      replace ? AsyncResult.success("installed") : refused,
    );
    const result = await installOrReplacePlugin(install, confirm);
    expect(install.mock.calls).toEqual(calls);
    expect(confirm.mock.calls).toEqual([["Acme Lab"]]);
    expect(result?._tag).toBe(answer ? "Success" : undefined);
  },
);
