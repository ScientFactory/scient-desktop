import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { selectThreadPreviewMiniPlayer, usePreviewMiniPlayerStore } from "./previewMiniPlayerStore";
import type { PreviewStaticImageSurfaceDescriptor } from "./previewStaticImageSurface";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));

const artifact = (runId: string, label = "Figure 1"): PreviewStaticImageSurfaceDescriptor => ({
  surfaceId: "project-a:script.m:figure-001",
  label,
  fileName: "figure-001.png",
  mediaType: "image/png",
  sourcePath: "script.m",
  resource: {
    _tag: "analysis-artifact",
    projectId: "project-a",
    runId,
    artifactId: "figure-001",
    representationId: "static-png",
  } as PreviewStaticImageSurfaceDescriptor["resource"],
});

beforeEach(() => {
  usePreviewMiniPlayerStore.setState({ byThreadKey: {} });
});

describe("Scient floating previews", () => {
  it("updates an open artifact without losing the card layout", () => {
    const first = artifact("run-1");
    const updated = {
      ...artifact("run-2", "Updated figure"),
      reloadKey: "revision-2",
      statusLabel: "Previous figure",
    };
    usePreviewMiniPlayerStore.getState().openArtifact(refA, first, { x: 90, y: 70 });
    usePreviewMiniPlayerStore.getState().resize(refA, first.surfaceId, { width: 500, height: 340 });
    usePreviewMiniPlayerStore.getState().updateArtifact(refA, updated);

    expect(
      selectThreadPreviewMiniPlayer(usePreviewMiniPlayerStore.getState().byThreadKey, refA),
    ).toEqual({
      content: { kind: "static-artifact", id: updated.surfaceId, artifact: updated },
      position: { x: 90, y: 70 },
      size: { width: 500, height: 340 },
    });
  });

  it("never recreates a floating card during a passive artifact update", () => {
    const first = artifact("run-1");
    const updated = artifact("run-2");
    usePreviewMiniPlayerStore.getState().updateArtifact(refA, updated);
    expect(usePreviewMiniPlayerStore.getState().byThreadKey).toEqual({});

    usePreviewMiniPlayerStore.getState().openArtifact(refA, first);
    usePreviewMiniPlayerStore.getState().close(refA);
    usePreviewMiniPlayerStore.getState().updateArtifact(refA, updated);
    expect(usePreviewMiniPlayerStore.getState().byThreadKey).toEqual({});
  });
});
