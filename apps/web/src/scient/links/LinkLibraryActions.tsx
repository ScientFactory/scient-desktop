import { selectScientSourceMaterial } from "@scientfactory/scient-sources/material-selection";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ScientLinkPreview, ScientLinkSourceResult } from "@t3tools/contracts/scientSources";
import { useGT, useMessages } from "gt-react";
import { BookmarkPlus, BookOpen, FileText, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { resolveThreadWorkspaceRoot } from "~/components/ChatView.logic";
import { useProject, useQuietThreadShell } from "~/state/entities";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { scientSourcePdfSurface } from "../rightPanel/surfaces";
import { readLinkSource } from "../sources/client";
import { sourcesErrorMessage } from "../sources/errorMessage";
import { changeProjectSources } from "../sources/libraryActions";
import {
  addedToProjectLabel,
  inLibraryNotProjectLabel,
  LIBRARY_LABELS,
} from "../sources/libraryLabels";
import { openLibrarySource } from "../sources/librarySourceRequest";
import { paperLibraryAction, savePageToLibrary } from "../sources/savePage";
import { useCanChangeLibrary } from "../sources/sourcesCommands";
import { editorialStatusLine } from "../sources/sourceLifecycleLabels";
import { previewTarget } from "@t3tools/shared/scientLinkTarget";
export function LinkLibraryActions({
  threadRef,
  url,
  preview,
}: {
  threadRef: ScopedThreadRef;
  url: URL;
  /** Null for an address that names a paper whose details did not arrive in time. */
  preview: ScientLinkPreview | null;
}) {
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(
    shell ? { environmentId: threadRef.environmentId, projectId: shell.projectId } : null,
  );
  const root = resolveThreadWorkspaceRoot({
    worktreePath: shell?.worktreePath,
    projectCwd: project?.workspaceRoot,
  });
  const env = threadRef.environmentId;
  const writable = useCanChangeLibrary(env);
  if (!root || !writable) return null;
  return (
    <Actions
      key={JSON.stringify([env, root, url.href])}
      threadRef={threadRef}
      root={root}
      project={project}
      url={url}
      preview={preview}
    />
  );
}
function Actions({
  threadRef,
  root,
  project,
  url,
  preview,
}: {
  threadRef: ScopedThreadRef;
  root: string;
  project: ReturnType<typeof useProject>;
  url: URL;
  preview: ScientLinkPreview | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const env = threadRef.environmentId;
  const [record, setRecord] = useState<ScientLinkSourceResult | undefined>(undefined);
  const target = previewTarget(url.href);
  const href = target?.original;
  const doi = preview?.doi || (target?.kind === "doi" ? target.id : "");
  const title = preview?.title ?? "";
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribe to the server's Library match for this popup's lifetime
  useEffect(() => {
    if (!href || saved) return;
    let current = true;
    void readLinkSource(env, { root, url: href, doi, title }).then(
      (value) => {
        if (current) setRecord(value);
      },
      // Unanswered, the space stays empty until the next hover asks again. An older server never
      // answers, and does not know how to save a link: it would keep the bare address.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [env, root, href, doi, title, saved]);
  const id = saved || record?.sourceId;
  const selection = record && selectScientSourceMaterial({ materials: record.attachments });
  const pdf = selection?._tag === "Selected" ? selection.material : null;
  // Unknown until the Library answers, and then usually within the card's fade-in.
  const pending = record === undefined && !saved;
  const addable = !saved && paperLibraryAction(record ?? null, project) === "add-to-project";
  const openLibrary = (sourceId: string) => ({
    children: gt`Open Library`,
    onClick: () => openLibrarySource({ threadRef, root, sourceId }),
  });
  async function add(sourceId: string) {
    setBusy(true);
    const outcome = await changeProjectSources({
      environmentId: env,
      root,
      changes: [{ action: "pin", sourceId }],
      m: messages,
    });
    if (outcome.failed > 0)
      toastManager.add({
        type: "error",
        title: messages(LIBRARY_LABELS.addFailed),
        description: outcome.error ?? gt`1 source is no longer in the Library.`,
      });
    else {
      setSaved(sourceId);
      toastManager.add({
        type: "success",
        title: addedToProjectLabel(1, messages),
        actionProps: openLibrary(sourceId),
      });
    }
    setBusy(false);
  }
  async function save() {
    if (!href) return;
    setBusy(true);
    try {
      const { saved: result, setUp } = await savePageToLibrary({
        environmentId: env,
        root,
        project,
        m: messages,
        link: true,
        page: {
          url: href,
          title: title || null,
          selection: null,
          meta: doi ? [{ name: "citation_doi", content: doi }] : [],
        },
      });
      if (result.outcome === "not-added")
        toastManager.add({
          type: "error",
          title: gt`Not saved to Library`,
          description: result.message,
        });
      else {
        setSaved(result.sourceId);
        toastManager.add({
          type: "success",
          title: result.outcome === "added" ? gt`Saved to Library` : gt`Already in Library`,
          ...(setUp ? { description: gt`This folder is now set up as a Scient project.` } : {}),
          actionProps: openLibrary(result.sourceId),
        });
      }
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Couldn't save this page`,
        description: sourcesErrorMessage(error, messages),
      });
    }
    setBusy(false);
  }
  const notice = record?.editorialStatus
    ? editorialStatusLine(record.editorialStatus, messages)
    : null;
  const action = addable
    ? messages(LIBRARY_LABELS.addToProject)
    : id
      ? gt`In Library`
      : busy
        ? gt`Saving…`
        : gt`Save to Library`;
  const label = notice ? action + " · " + notice.text : action;
  const hint = addable && !notice ? inLibraryNotProjectLabel(1, messages) : label;
  return (
    <div
      className={cn(
        "ms-auto flex shrink-0 items-center text-muted-foreground",
        pending && "invisible",
      )}
    >
      {pdf && id ? (
        <SharedTooltipTrigger
          label={gt`Open PDF`}
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              // As high as the button beside it in a narrow window too: it arrives in an open card.
              className="size-6"
              aria-label={gt`Open PDF`}
              onClick={() =>
                useRightPanelStore.getState().openScient(
                  threadRef,
                  scientSourcePdfSurface({
                    sourceId: id,
                    attachmentId: pdf.attachmentId,
                    fileName: pdf.fileName,
                  }),
                )
              }
            >
              <FileText />
            </Button>
          }
        />
      ) : null}
      <SharedTooltipTrigger
        label={hint}
        render={
          <Button
            variant="ghost-muted"
            size="compact-sm"
            aria-label={label}
            // `disabled` would drop focus, which closes the card before it can show the result.
            aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              if (!id) void save();
              else if (addable) void add(id);
              else openLibrarySource({ threadRef, root, sourceId: id });
            }}
          >
            {notice ? (
              <TriangleAlert className={notice.serious ? "text-destructive" : undefined} />
            ) : id && !addable ? (
              <BookOpen />
            ) : (
              <BookmarkPlus />
            )}
            {action}
          </Button>
        }
      />
    </div>
  );
}
