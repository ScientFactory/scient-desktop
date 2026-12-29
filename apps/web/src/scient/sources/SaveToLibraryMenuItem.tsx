import { msg, T, useGT, useMessages } from "gt-react";

import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { BookOpen } from "lucide-react";
import { useState } from "react";

import { resolveThreadWorkspaceRoot } from "~/components/ChatView.logic";
import { previewBridge } from "~/components/preview/previewBridge";
import { MenuItem } from "~/components/ui/menu";
import { toastManager } from "~/components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";
import { useRightPanelStore } from "~/rightPanelStore";
import { useProject, useQuietThreadShell } from "~/state/entities";

import { scientSourcesSurface } from "../rightPanel/surfaces";
import { useCanChangeLibrary } from "./sourcesCommands";
import { requestLibraryFileImport } from "./libraryFileHandoff";
import { savePageToLibrary } from "./savePage";
import { settleAfter } from "./settleAfter";

function savedDescription(
  passageSaved: boolean,
  setUp: boolean,
  m: MessageResolver,
): string | undefined {
  const notes = [
    ...(passageSaved ? [m(msg("The selected passage is in its note."))] : []),
    ...(setUp ? [m(msg("This folder is now set up as a Scient project."))] : []),
  ];
  return notes.length > 0 ? notes.join(" ") : undefined;
}

/**
 * Saves the tab to the conversation's project Library: a page by what it
 * states about itself, with the selection kept as a note; a PDF through the
 * Library's own import.
 */
export function SaveToLibraryMenuItem(props: {
  readonly threadRef: ScopedThreadRef;
  readonly runtimeTabId: string | null;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const shell = useQuietThreadShell(props.threadRef);
  const project = useProject(
    shell ? { environmentId: props.threadRef.environmentId, projectId: shell.projectId } : null,
  );
  const root = resolveThreadWorkspaceRoot({
    worktreePath: shell?.worktreePath,
    projectCwd: project?.workspaceRoot,
  });
  const [saving, setSaving] = useState(false);
  const canChange = useCanChangeLibrary(props.threadRef.environmentId);
  const readLibraryPage = previewBridge?.readLibraryPage;
  if (!readLibraryPage) return null;

  const openLibrary = () =>
    useRightPanelStore.getState().openScient(props.threadRef, scientSourcesSurface());

  const save = async () => {
    const tabId = props.runtimeTabId;
    if (!root || !tabId || saving) return;
    setSaving(true);
    await settleAfter(
      async () => {
        try {
          const read = await readLibraryPage(tabId);
          if (!read) {
            toastManager.add({
              type: "error",
              title: gt`Couldn't save this page`,
              description: gt`Scient could not read this tab. Reload it, then try again.`,
            });
            return;
          }
          if (read._tag === "pdf") {
            requestLibraryFileImport(root, [
              new File([read.data.slice()], read.fileName, { type: "application/pdf" }),
            ]);
            openLibrary();
            return;
          }
          const { saved: result, setUp } = await savePageToLibrary({
            environmentId: props.threadRef.environmentId,
            root,
            project,
            page: read.page,
            m,
          });
          if (result.outcome === "not-added") {
            toastManager.add({
              type: "error",
              title: gt`Not saved to Library`,
              description: result.message,
            });
            return;
          }
          const description = savedDescription(result.passageSaved, setUp, m);
          toastManager.add({
            type: "success",
            title: result.outcome === "added" ? gt`Saved to Library` : gt`Already in Library`,
            ...(description ? { description } : { data: { compact: true } }),
            actionProps: { children: gt`Open Library`, onClick: openLibrary },
          });
        } catch (error) {
          toastManager.add({
            type: "error",
            title: gt`Couldn't save this page`,
            description: error instanceof Error ? error.message : gt`An error occurred.`,
          });
        }
      },
      () => setSaving(false),
    );
  };

  return (
    <MenuItem
      disabled={props.disabled || !canChange || !root || saving}
      onClick={() => void save()}
    >
      <BookOpen />
      <T>Save to Library</T>
    </MenuItem>
  );
}
