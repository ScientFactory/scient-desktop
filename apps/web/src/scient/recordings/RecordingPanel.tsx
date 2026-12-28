import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { transcriptionCommand } from "../../rpc/transcription";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProjects } from "../../state/entities";
import type { ScientRightPanelSurface } from "../rightPanel/surfaces";
import { RecordingView } from "./RecordingView";
import { useRecordingTitle } from "./recordingTitle";
import { useRecordingRead } from "./useRecordingRead";

export default function RecordingPanel({
  surface,
  threadRef,
  onRevealComposer,
  onClose,
}: {
  surface: Extract<ScientRightPanelSurface, { module: "recording" }>;
  threadRef: ScopedThreadRef;
  onRevealComposer: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const project = useProjects().find(
    (item) => item.id === surface.projectId && item.environmentId === threadRef.environmentId,
  );
  const [refresh, setRefresh] = useState(0);
  const source = surface.source;
  const list = useRecordingRead(
    project ? JSON.stringify([surface.id, source]) : "",
    async (signal) => {
      const [revisions, files, sessions] = await Promise.all([
        transcriptionCommand("list", project!.workspaceRoot, { includeCreated: true }, signal),
        transcriptionCommand("media-list", project!.workspaceRoot, {}, signal).catch(() => ({
          media: [],
        })),
        transcriptionCommand(
          "session",
          project!.workspaceRoot,
          { command: { kind: "list" } },
          signal,
        ).catch(() => undefined),
      ]);
      const file = files.media.find((item) => item.source === source);
      const open = sessions?.sessions.filter(({ trashed, archived }) => !trashed && !archived);
      return {
        // The session it was opened as, or the one this recording belongs to.
        session:
          open?.find(({ id }) => id === surface.sessionId) ??
          open?.find(({ parts }) =>
            parts.some((part) => part.source === source || part.mediaSource === source),
          ),
        revisions,
        file,
        queued: new Set(files.media.flatMap((item) => (item.queued ? [item.source] : []))),
      };
    },
    3000,
    refresh,
  );
  const recordingTitle = useRecordingTitle();
  const tabTitle = list.data
    ? (list.data.session?.title ?? recordingTitle(surface.source, list.data.file?.title))
    : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a tab opened before a rename shows the recording's current name.
  useEffect(() => {
    if (tabTitle && tabTitle !== surface.title)
      useRightPanelStore.getState().openScient(threadRef, { ...surface, title: tabTitle });
  }, [tabTitle, surface, threadRef]);
  const back = () => {
    // The recording opened maximized over its thread; going back leaves that thread as it was.
    useRightPanelStore.getState().setMaximized(threadRef, false);
    onClose();
    void router.navigate({ to: "/recordings", search: { fromThread: threadRef.threadId } });
  };
  const data = list.data;
  if (
    project &&
    data &&
    (data.session || data.file || data.revisions.some(({ job }) => job.source === source))
  ) {
    return (
      <RecordingView
        key={JSON.stringify([data.session?.id, surface.match])}
        project={project}
        session={data.session}
        revisions={data.revisions}
        source={source}
        title={data.file?.title}
        duration={data.file?.duration}
        queued={data.queued}
        match={surface.match}
        threadRef={threadRef}
        onRevealComposer={onRevealComposer}
        onBack={back}
        onChange={() => setRefresh((value) => value + 1)}
      />
    );
  }
  return (
    <p className="p-4 text-sm text-muted-foreground" role="status">
      {list.isError || list.data ? gt`Could not open the recording` : gt`Loading recording…`}
    </p>
  );
}
