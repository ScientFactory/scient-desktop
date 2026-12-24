import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { usePowerPointRevision } from "../office/powerpoint/revision";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import type { AssetUrlState } from "~/assets/assetUrls";
import { render } from "../../../test/render";

const { assets } = vi.hoisted(() => ({
  assets: { state: null as unknown, mounts: vi.fn() },
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: () => assets.state as AssetUrlState,
}));

import { ScientFileRevisionBoundary } from "./ScientFileRevisionBoundary";

const loading = { _tag: "Loading" };
const success = (fileRevision?: string) => ({
  _tag: "Success",
  url: "https://environment.test/report.docx",
  refresh: () => undefined,
  ...(fileRevision === undefined ? {} : { fileRevision }),
});

function Preview() {
  useEffect(() => assets.mounts(), []);
  return <p>Report</p>;
}

const boundary = (refreshToken: string) => (
  <ScientFileRevisionBoundary
    environmentId={EnvironmentId.make("environment")}
    resource={{ _tag: "media-file", threadId: ThreadId.make("thread"), path: "/p/report.docx" }}
    refreshToken={refreshToken}
  >
    <Preview />
  </ScientFileRevisionBoundary>
);

/** Starts a test with no mounts counted and the asset in `state`. */
function setup(state: unknown) {
  assets.mounts.mockReset();
  assets.state = state;
}

// regression: every agent command or edit anywhere in the project remounted an open Word file,
// which loaded it again and went back to its first page.
describe("ScientFileRevisionBoundary", () => {
  it("remounts a preview only when its file's revision changes", async () => {
    setup(loading);
    await using screen = await render(boundary("a"));
    assets.state = success("r1");
    await screen.rerender(boundary("a"));
    // The agent ran a command: the check is under way, then finds the file unchanged.
    assets.state = loading;
    await screen.rerender(boundary("b"));
    assets.state = success("r1");
    await screen.rerender(boundary("b"));
    expect(assets.mounts).toHaveBeenCalledTimes(1);
    // The agent rewrote the file.
    assets.state = success("r2");
    await screen.rerender(boundary("c"));
    expect(assets.mounts).toHaveBeenCalledTimes(2);
  });

  it("remounts on every possible change when the environment reports no revision", async () => {
    setup(success());
    await using screen = await render(boundary("a"));
    await screen.rerender(boundary("b"));
    expect(assets.mounts).toHaveBeenCalledTimes(2);
  });
});

function EditingPresentation() {
  const revision = usePowerPointRevision();
  return <p>{revision?.changed}</p>;
}
it("keeps the same editing session through file changes and releases it on Done", async () => {
  setup(success("r1"));
  const panel = (token: string, editing: boolean) => (
    <ScientFileRevisionBoundary
      environmentId={EnvironmentId.make("environment")}
      resource={{ _tag: "media-file", threadId: ThreadId.make("thread"), path: "/p/report.pptx" }}
      refreshToken={token}
    >
      <Preview />
      {editing && <EditingPresentation />}
    </ScientFileRevisionBoundary>
  );
  await using screen = await render(panel("a", true));
  assets.state = success("r2");
  await screen.rerender(panel("b", true));
  expect(assets.mounts).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("r2");
  await screen.rerender(panel("b", false));
  expect(assets.mounts).toHaveBeenCalledTimes(2);
});
