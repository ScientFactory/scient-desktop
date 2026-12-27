import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { connectorStatusText } from "./scientExtensions.ts";

type Local = NonNullable<ConnectorSummary["local"]>;

const status = (local: Partial<Local> | undefined, rest: Partial<ConnectorSummary> = {}) =>
  connectorStatusText(
    {
      status: "connected",
      enabled: true,
      ...(local === undefined
        ? {}
        : {
            local: {
              kind: "command",
              directory: "/connectors/notes",
              setup: [],
              missing: [],
              running: 0,
              owned: true,
              canUndo: false,
              ...local,
            },
          }),
      ...rest,
    },
    mSource,
  );

it("names what stops a local connector from starting before what it needs next", () => {
  const signIn = { site: "https://notes.example", state: "needs-user" } as const;
  const stopped = { missing: ["API key"], signIn };
  const missingProgram = "Needs uv (docs.astral.sh/uv) on this computer.";

  expect(status({ ...stopped, missingProgram }, { lastError: "exited with code 1" })).toBe(
    "Program not installed",
  );
  expect(status({ ...stopped, missingProgram, problem: "manifest.json is gone" })).toBe(
    "Can't read its folder",
  );
  expect(status({ missingProgram }, { enabled: false })).toBe("Off");
  expect(status(stopped)).toBe("Needs sign-in");
  expect(status({ missing: ["API key"] })).toBe("Needs setup");
  expect(status({}, { lastError: "exited with code 1" })).toBe("Stopped with an error");
  expect(status({})).toBeNull();
  // A hosted connector's last error does not change its status.
  expect(status(undefined, { lastError: "timed out" })).toBeNull();
  expect(status(undefined, { status: "needs-credential" })).toBe("Needs credential");
});
