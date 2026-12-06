import {
  isPreviewStaticImageSurfaceDescriptor,
  type PreviewStaticImageSurfaceDescriptor,
} from "~/previewStaticImageSurface";
import {
  PdfSourceDescriptor,
  type PdfSourceDescriptor as PdfSourceDescriptorType,
} from "@scientfactory/document-artifacts";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import {
  MAX_COMPUTE_CONTEXT_ID_LENGTH,
  type ComputeContextId,
} from "~/scient/compute/computeContextStore";

type GeneratedPdfSourceDescriptor = Extract<
  PdfSourceDescriptorType,
  { readonly _tag: "generated-pdf" }
>;
const isPdfSourceDescriptor = Schema.is(PdfSourceDescriptor);

export type ScientRightPanelSurface =
  | {
      readonly id: "scient:podcast";
      readonly kind: "scient";
      readonly module: "podcast";
      readonly collection?: "project" | "all";
    }
  | { readonly id: "scient:sources"; readonly kind: "scient"; readonly module: "sources" }
  | {
      readonly id: "scient:recordings";
      readonly kind: "scient";
      readonly module: "recordings";
      /** Absent for every project's sessions. */
      readonly projectId?: string;
    }
  | {
      readonly id: `scient:recording:${string}`;
      readonly kind: "scient";
      readonly module: "recording";
      readonly projectId: string;
      readonly source: string;
      readonly sessionId?: string;
      readonly match?: { readonly version: string; readonly time: number; readonly query: string };
      readonly title: string;
    }
  | { readonly id: `scient:new-tab:${string}`; readonly kind: "scient"; readonly module: "new-tab" }
  | {
      readonly id: `scient:compute:${string}`;
      readonly kind: "scient";
      readonly module: "compute";
      readonly cwd: string;
      /** Absent means the project Compute overview; present means an owning tab. */
      readonly contextId?: ComputeContextId;
    }
  | {
      readonly id: `scient:source-pdf:${string}`;
      readonly kind: "scient";
      readonly module: "source-pdf";
      readonly sourceId: string;
      readonly attachmentId: string;
      readonly fileName: string;
    }
  | {
      readonly id: `scient:artifact:${string}`;
      readonly kind: "scient";
      readonly module: "artifact";
      readonly artifact: PreviewStaticImageSurfaceDescriptor;
    }
  | {
      readonly id: `scient:generated-pdf:${string}`;
      readonly kind: "scient";
      readonly module: "generated-pdf";
      readonly source: GeneratedPdfSourceDescriptor;
    }
  | {
      readonly id: `scient:file:${string}`;
      readonly kind: "scient";
      readonly module: "file";
      readonly path: string;
      readonly line: number | null;
    }
  | {
      readonly id: `scient:skill:${string}`;
      readonly kind: "scient";
      readonly module: "skill";
      readonly releaseKey: string;
      readonly title: string;
    }
  | {
      /** One Overleaf link's review: its changes and any conflicts to settle. */
      readonly id: `scient:overleaf-review:${string}`;
      readonly kind: "scient";
      readonly module: "overleaf-review";
      readonly cwd: string;
      readonly connectionId: string;
      /** The linked folder, for the tab's title. */
      readonly folder: string;
    };

export function scientRecordingsSurface(
  projectId?: string,
): Extract<ScientRightPanelSurface, { module: "recordings" }> {
  return {
    id: "scient:recordings",
    kind: "scient",
    module: "recordings",
    ...(projectId ? { projectId } : {}),
  };
}

export function scientRecordingSurface(
  projectId: string,
  source: string,
  match?: { version: string; time: number; query: string },
  title?: string,
  sessionId?: string,
): Extract<ScientRightPanelSurface, { module: "recording" }> {
  return {
    id: `scient:recording:${encodeURIComponent(projectId)}:${encodeURIComponent(sessionId ?? source)}`,
    kind: "scient",
    module: "recording",
    projectId,
    source,
    ...(sessionId ? { sessionId } : {}),
    ...(match ? { match } : {}),
    title: title || (source.split(/[\\/]/).at(-1) ?? source),
  };
}

export function scientSourcesSurface(): Extract<ScientRightPanelSurface, { module: "sources" }> {
  return { id: "scient:sources", kind: "scient", module: "sources" };
}

/** The launcher page as a tab: what "+" opens. Each one is a separate tab. */
export function scientNewTabSurface(
  key: string = randomUUID(),
): Extract<ScientRightPanelSurface, { module: "new-tab" }> {
  return { id: `scient:new-tab:${key}`, kind: "scient", module: "new-tab" };
}

export function isScientNewTabSurface(surface: { readonly id: string } | undefined): boolean {
  return surface?.id.startsWith("scient:new-tab:") === true;
}

export function scientComputeSurface(input: {
  readonly cwd: string;
  readonly contextId?: ComputeContextId;
}): Extract<ScientRightPanelSurface, { module: "compute" }> {
  const contextSuffix =
    input.contextId === undefined ? "" : `:${encodeURIComponent(input.contextId)}`;
  return {
    id: `scient:compute:${encodeURIComponent(input.cwd)}${contextSuffix}`,
    kind: "scient",
    module: "compute",
    cwd: input.cwd,
    ...(input.contextId === undefined ? {} : { contextId: input.contextId }),
  };
}

export function scientSourcePdfSurface(input: {
  readonly sourceId: string;
  readonly attachmentId: string;
  readonly fileName: string;
}): Extract<ScientRightPanelSurface, { module: "source-pdf" }> {
  return {
    id: `scient:source-pdf:${encodeURIComponent(input.sourceId)}:${encodeURIComponent(input.attachmentId)}`,
    sourceId: input.sourceId,
    kind: "scient",
    module: "source-pdf",
    attachmentId: input.attachmentId,
    fileName: input.fileName,
  };
}

export function scientArtifactSurfaceId(
  artifact: PreviewStaticImageSurfaceDescriptor,
): `scient:artifact:${string}` {
  return `scient:artifact:${artifact.surfaceId}`;
}

export function scientArtifactSurface(
  artifact: PreviewStaticImageSurfaceDescriptor,
): Extract<ScientRightPanelSurface, { module: "artifact" }> {
  return {
    id: scientArtifactSurfaceId(artifact),
    kind: "scient",
    module: "artifact",
    artifact,
  };
}

export function scientGeneratedPdfSurface(
  source: GeneratedPdfSourceDescriptor,
): Extract<ScientRightPanelSurface, { module: "generated-pdf" }> {
  return {
    // Immutable revisions advance within one stable logical artifact tab.
    id: `scient:generated-pdf:${encodeURIComponent(source.authority)}:${encodeURIComponent(source.artifactId)}`,
    kind: "scient",
    module: "generated-pdf",
    source,
  };
}

export function scientEnvironmentFileSurface(input: {
  readonly path: string;
  readonly line?: number | null;
}): Extract<ScientRightPanelSurface, { module: "file" }> {
  return {
    id: `scient:file:${encodeURIComponent(input.path)}`,
    kind: "scient",
    module: "file",
    path: input.path,
    line:
      typeof input.line === "number" && Number.isFinite(input.line)
        ? Math.max(1, Math.trunc(input.line))
        : null,
  };
}

export function scientSkillSurface(input: {
  readonly releaseKey: string;
  readonly title: string;
}): Extract<ScientRightPanelSurface, { module: "skill" }> {
  return {
    id: `scient:skill:${encodeURIComponent(input.releaseKey)}`,
    kind: "scient",
    module: "skill",
    releaseKey: input.releaseKey,
    title: input.title,
  };
}

export function scientOverleafReviewSurface(input: {
  readonly cwd: string;
  readonly connectionId: string;
  readonly folder: string;
}): Extract<ScientRightPanelSurface, { module: "overleaf-review" }> {
  return {
    id: `scient:overleaf-review:${encodeURIComponent(input.cwd)}:${encodeURIComponent(input.connectionId)}`,
    kind: "scient",
    module: "overleaf-review",
    cwd: input.cwd,
    connectionId: input.connectionId,
    folder: input.folder,
  };
}

export const scientPodcastSurface = {
  id: "scient:podcast",
  kind: "scient",
  module: "podcast",
} as const;

export function normalizeScientRightPanelSurface(value: unknown): ScientRightPanelSurface | null {
  if (typeof value !== "object" || value === null) return null;
  const surface = value as Record<string, unknown>;
  if (surface.kind !== "scient") return null;
  if (surface.id === "scient:podcast" && surface.module === "podcast") {
    return surface.collection === "all" || surface.collection === "project"
      ? { ...scientPodcastSurface, collection: surface.collection }
      : scientPodcastSurface;
  }
  if (surface.id === "scient:recordings" && surface.module === "recordings") {
    if (surface.projectId === undefined) return scientRecordingsSurface();
    if (typeof surface.projectId === "string" && surface.projectId.length > 0)
      return scientRecordingsSurface(surface.projectId);
  }
  if (
    surface.module === "recording" &&
    typeof surface.projectId === "string" &&
    typeof surface.source === "string" &&
    surface.source.length > 0 &&
    surface.source.length <= 4096
  ) {
    const match = surface.match as
      | Partial<{ version: string; time: number; query: string }>
      | null
      | undefined;
    return scientRecordingSurface(
      surface.projectId,
      surface.source,
      match &&
        typeof match.version === "string" &&
        typeof match.time === "number" &&
        Number.isFinite(match.time) &&
        match.time >= 0 &&
        typeof match.query === "string"
        ? { version: match.version, time: match.time, query: match.query }
        : undefined,
      typeof surface.title === "string" ? surface.title.slice(0, 200) : undefined,
      typeof surface.sessionId === "string" && /^[a-f0-9-]{36}$/.test(surface.sessionId)
        ? surface.sessionId
        : undefined,
    );
  }
  if (surface.id === "scient:sources" && surface.module === "sources") {
    return scientSourcesSurface();
  }
  if (
    surface.module === "new-tab" &&
    typeof surface.id === "string" &&
    surface.id.startsWith("scient:new-tab:") &&
    surface.id.length <= 128
  ) {
    return scientNewTabSurface(surface.id.slice("scient:new-tab:".length));
  }
  if (
    surface.module === "compute" &&
    typeof surface.cwd === "string" &&
    surface.cwd.length > 0 &&
    surface.cwd.length <= 4_096 &&
    !surface.cwd.includes("\0")
  ) {
    const contextId = surface.contextId;
    if (
      contextId !== undefined &&
      (typeof contextId !== "string" ||
        contextId.length === 0 ||
        contextId.length > MAX_COMPUTE_CONTEXT_ID_LENGTH ||
        contextId.includes("\0"))
    ) {
      return null;
    }
    return scientComputeSurface({
      cwd: surface.cwd,
      ...(contextId === undefined ? {} : { contextId: contextId as ComputeContextId }),
    });
  }
  if (
    surface.module === "source-pdf" &&
    typeof surface.sourceId === "string" &&
    surface.sourceId.length > 0 &&
    typeof surface.attachmentId === "string" &&
    surface.attachmentId.length > 0 &&
    typeof surface.fileName === "string" &&
    surface.fileName.length > 0
  ) {
    return scientSourcePdfSurface({
      sourceId: surface.sourceId,
      attachmentId: surface.attachmentId,
      fileName: surface.fileName,
    });
  }
  if (surface.module === "artifact" && isPreviewStaticImageSurfaceDescriptor(surface.artifact)) {
    return scientArtifactSurface(surface.artifact);
  }
  if (surface.module === "generated-pdf" && isPdfSourceDescriptor(surface.source)) {
    const source = surface.source as PdfSourceDescriptorType;
    if (source._tag === "generated-pdf") return scientGeneratedPdfSurface(source);
  }
  if (
    surface.module === "file" &&
    typeof surface.path === "string" &&
    surface.path.length > 0 &&
    surface.path.length <= 4_096 &&
    !surface.path.includes("\0")
  ) {
    return scientEnvironmentFileSurface({
      path: surface.path,
      line: typeof surface.line === "number" ? surface.line : null,
    });
  }
  if (
    surface.module === "skill" &&
    typeof surface.releaseKey === "string" &&
    surface.releaseKey.length > 0 &&
    surface.releaseKey.length <= 1_024 &&
    !surface.releaseKey.includes("\0") &&
    typeof surface.title === "string" &&
    surface.title.length > 0 &&
    surface.title.length <= 256 &&
    !surface.title.includes("\0")
  ) {
    return scientSkillSurface({ releaseKey: surface.releaseKey, title: surface.title });
  }
  if (
    surface.module === "overleaf-review" &&
    typeof surface.cwd === "string" &&
    surface.cwd.length > 0 &&
    surface.cwd.length <= 4_096 &&
    !surface.cwd.includes("\0") &&
    typeof surface.connectionId === "string" &&
    /^[a-z0-9][a-z0-9-]{0,63}$/u.test(surface.connectionId) &&
    typeof surface.folder === "string" &&
    surface.folder.length <= 4_096 &&
    !surface.folder.includes("\0")
  ) {
    return scientOverleafReviewSurface({
      cwd: surface.cwd,
      connectionId: surface.connectionId,
      folder: surface.folder,
    });
  }
  return null;
}

export function scientRightPanelSurfaceTitle(
  surface: ScientRightPanelSurface,
  resolve: MessageResolver = m,
): string {
  switch (surface.module) {
    case "podcast":
      return surface.collection ? resolve(msg("Podcasts")) : resolve(msg("Podcast"));
    case "recording":
      return surface.title;
    case "recordings":
      return resolve(msg("Sessions"));
    case "sources":
      return resolve(msg({ context: "the reference library panel" })`Library`);
    case "new-tab":
      return resolve(msg("New tab"));
    case "compute":
      return surface.contextId === undefined
        ? resolve(msg("Compute history"))
        : resolve(msg({ context: "compute console panel" })`Console`);
    case "source-pdf":
      return surface.fileName;
    case "artifact":
      return surface.artifact.label;
    case "generated-pdf":
      return surface.source.title;
    case "file": {
      const normalized = surface.path.replaceAll("\\", "/");
      return normalized.slice(normalized.lastIndexOf("/") + 1) || surface.path;
    }
    case "skill":
      return surface.title;
    case "overleaf-review": {
      const folder = surface.folder.replace(/\/+$/u, "");
      // oxlint-disable-next-line t3code/no-untranslated-copy -- product name, then a folder name
      return folder === "" ? "Overleaf" : `Overleaf · ${folder.slice(folder.lastIndexOf("/") + 1)}`;
    }
  }
}
