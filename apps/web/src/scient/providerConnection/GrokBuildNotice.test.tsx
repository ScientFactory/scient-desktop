import { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { GrokBuildNotice } from "./GrokBuildNotice";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);
vi.mock("../../state/entities", () => ({
  useServerConfigs: () =>
    new Map(
      (["windows", "darwin"] as const).map((os) => [
        EnvironmentId.make(os),
        { environment: { platform: { os } } },
      ]),
    ),
}));

const render = (driver: string, server: string) =>
  renderToStaticMarkup(
    <GrokBuildNotice
      driver={ProviderDriverKind.make(driver)}
      environmentId={EnvironmentId.make(server)}
      onOpenGrokBuild={() => undefined}
    />,
  );

it.each([
  { driver: "grok", server: "windows", move: true, limits: true },
  { driver: "grok", server: "darwin", move: true, limits: false },
  { driver: "cursor", server: "windows", move: false, limits: true },
  { driver: "cursor", server: "darwin", move: false, limits: false },
  { driver: "codex", server: "windows", move: false, limits: false },
])("shows $driver on a $server server its own notice", ({ driver, server, move, limits }) => {
  const markup = render(driver, server);
  expect(markup.includes("Open Grok Build")).toBe(move);
  expect(markup.includes("run without file isolation")).toBe(limits);
});
