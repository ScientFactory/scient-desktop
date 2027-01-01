// SCIENT-OWNED: Add project ▸ Overleaf project. The Add project list carries
// the entry; the Connect to Overleaf dialog, in its new-project mode, makes the
// Scient project and brings the paper in as a subfolder of it.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT } from "gt-react";
import { lazy, Suspense, useRef } from "react";
import { create } from "zustand";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import type { MessageResolver } from "~/i18n/messages";
import { waitForProjectProjection } from "~/lib/projectProjection";
import { readLocalApi } from "~/localApi";
import { OverleafMark } from "~/scient/files/ExternalFolderMarks";

import { createProjectForOverleaf, type ProjectForOverleaf } from "./createProjectForOverleaf";

// The Add project list imports this module at startup; the dialog loads when it is opened.
const ConnectOverleafDialog = lazy(() =>
  import("./ConnectOverleafDialog").then((module) => ({ default: module.ConnectOverleafDialog })),
);

interface OverleafNewProjectRequest {
  readonly environmentId: EnvironmentId;
  /** Where Add project starts browsing for this environment. */
  readonly location: string;
  /** The system's folder chooser opens folders on this computer only. */
  readonly canChooseFolder: boolean;
}

const useRequest = create<{ request: OverleafNewProjectRequest | null }>(() => ({
  request: null,
}));

/** The Add project list's "Overleaf project" entry for one environment. */
export function overleafAddProjectItem(
  input: {
    readonly environmentId: EnvironmentId;
    readonly location: string;
    /** Whether the environment runs on this computer. */
    readonly isPrimary: boolean;
  },
  resolve: MessageResolver,
): CommandPaletteActionItem {
  const request: OverleafNewProjectRequest = {
    environmentId: input.environmentId,
    location: input.location,
    canChooseFolder: input.isPrimary && typeof window !== "undefined" && !!window.desktopBridge,
  };
  return {
    kind: "action",
    value: `action:add-project:${input.environmentId}:overleaf`,
    searchTerms: ["overleaf", "latex", "paper", "thesis", "tex"],
    title: resolve(msg("Overleaf project")),
    description: resolve(msg("Bring a paper in from Overleaf")),
    icon: <OverleafMark aria-hidden className={ITEM_ICON_CLASS} />,
    // The palette closes; the dialog takes over.
    run: async () => {
      useRequest.setState({ request });
    },
  };
}

/**
 * Places the Overleaf project choice in the Add project sources: right after
 * GitHub, or after Git URL when GitHub is not listed, else last.
 */
export function insertOverleafAddProjectItem(
  sources: Array<{ readonly value: string }>,
  input: Parameters<typeof overleafAddProjectItem>[0],
  resolve: MessageResolver,
): void {
  const prefix = `action:add-project:${input.environmentId}:`;
  const after = (source: string) =>
    sources.findIndex(
      (item) =>
        item.value === `${prefix}${source}` || item.value === `${prefix}${source}:not-ready`,
    );
  const anchor = after("github") >= 0 ? after("github") : after("url");
  const item = overleafAddProjectItem(input, resolve);
  if (anchor >= 0) sources.splice(anchor + 1, 0, item);
  else sources.push(item);
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(path);
}

async function chooseFolder(current: string): Promise<string | null> {
  const api = readLocalApi();
  if (!api) return null;
  const initialPath = current.trim();
  return api.dialogs
    .pickFolder(isAbsolutePath(initialPath) ? { initialPath } : undefined)
    .catch(() => null);
}

/** Mounted once at the app's root, so the dialog outlives the palette. */
export function OverleafNewProjectDialogHost() {
  const request = useRequest((state) => state.request);
  return request ? (
    <OverleafNewProjectDialog
      key={`${request.environmentId}\u0000${request.location}`}
      request={request}
    />
  ) : null;
}

function OverleafNewProjectDialog({ request }: { readonly request: OverleafNewProjectRequest }) {
  const gt = useGT();
  const openNewThread = useNewThreadHandler();
  const made = useRef<ProjectForOverleaf | null>(null);

  // Closing lands in the project, linked or not: a made project is never undone.
  const close = () => {
    useRequest.setState({ request: null });
    const project = made.current;
    if (project === null) return;
    void openMadeProject(project).catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to open project`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        }),
      );
    });
  };

  const openMadeProject = async (project: ProjectForOverleaf) => {
    // The project may have reached the sidebar since it was made; wait for it again.
    const ready = project.ready || (await waitForProjectProjection(project.projectRef));
    if (!ready) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: gt`The project is made but not in the sidebar yet`,
          description: gt`It's in ${{ path: project.cwd }}. It appears in the sidebar once this window catches up; Add project ▸ Local folder opens it too.`,
        }),
      );
      return;
    }
    await openNewThread(project.projectRef);
  };

  return (
    <Suspense fallback={null}>
      <ConnectOverleafDialog
        environmentId={request.environmentId}
        cwd=""
        folder=""
        newProject={{
          location: request.location,
          chooseFolder: request.canChooseFolder ? chooseFolder : undefined,
          create: async (root) => {
            const project = await createProjectForOverleaf({
              environmentId: request.environmentId,
              root,
            });
            made.current = project;
            return project.cwd;
          },
        }}
        onClose={close}
      />
    </Suspense>
  );
}
