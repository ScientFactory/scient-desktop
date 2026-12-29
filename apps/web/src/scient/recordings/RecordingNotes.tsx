import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RecordingSession } from "@t3tools/contracts/recordingSession";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ChevronDownIcon, PenLineIcon, RefreshCwIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { andFinally, fail } from "../../lib/compilerSafe";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  listRecordingNotes,
  listSessionNotes,
  makeRecordingNotes,
  makeSessionNotes,
  type RecordingNote,
  type RecordingNoteRecipe,
} from "../../rpc/transcription";
import { CorrectionModelPicker } from "./CorrectionModelPicker";
import { RecordingSelect } from "./RecordingSelect";
import type { Project } from "./recordingTypes";
import { useRecordingRead } from "./useRecordingRead";

const Markdown = lazy(() => import("../../components/ChatMarkdown"));

/**
 * Every note written for what the page shows: the session's, its parts' and those of the
 * sessions it was combined from, newest first and each file once.
 */
export function useRecordingNotes(
  project: string,
  session: RecordingSession | undefined,
  revision: string | undefined,
  refresh: number,
) {
  const revisions = session
    ? [...new Set(session.parts.flatMap(({ revision }) => (revision ? [revision] : [])))]
    : revision
      ? [revision]
      : [];
  const prior = [
    ...new Set(
      session?.parts.flatMap(({ previousSessionId }) =>
        previousSessionId ? [previousSessionId] : [],
      ) ?? [],
    ),
  ];
  return useRecordingRead(
    session || revision ? JSON.stringify([project, session?.id, revisions, prior]) : "",
    async (signal) => {
      const lists = await Promise.allSettled([
        ...(session ? [listSessionNotes(project, session.id, signal)] : []),
        ...prior.map((id) => listSessionNotes(project, id, signal)),
        ...revisions.map((id) => listRecordingNotes(project, id, signal)),
      ]);
      if (lists.length && lists.every((result) => result.status === "rejected"))
        fail("Notes are unavailable.");
      return [
        ...new Map(
          lists
            .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
            .map((note) => [note.path, note]),
        ).values(),
      ];
    },
    5000,
    refresh,
  );
}

/** One notes screen for a recording or a session: notes by type, rewritten or edited. */
export function RecordingNotes({
  project,
  session,
  revision,
  notes,
  failed,
  ready,
  readOnly,
  onMade,
}: {
  project: Project;
  session: RecordingSession | undefined;
  /** The transcript notes come from when the page has no session. */
  revision: string | undefined;
  notes: readonly RecordingNote[] | undefined;
  failed: boolean;
  ready: boolean;
  readOnly: boolean;
  onMade: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [selected, setSelected] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const [needsModel, setNeedsModel] = useState<RecordingNoteRecipe>();
  const [model, setModel] = useState<ModelSelection>();
  const labels: Record<RecordingNoteRecipe, string> = {
    summary: gt`Summary`,
    "study-notes": gt`Study notes`,
    "action-items": gt`Action items`,
    lesson: gt`Lesson notes`,
    meeting: gt`Meeting notes`,
    interview: gt`Interview notes`,
  };
  // The session's own kind of notes comes first.
  const native: RecordingNoteRecipe | undefined = session
    ? session.type === "lecture"
      ? "lesson"
      : session.type
    : undefined;
  const recipes: RecordingNoteRecipe[] = [
    ...(native ? [native] : []),
    "summary",
    "study-notes",
    "action-items",
  ];
  const current = notes?.find(({ path }) => path === selected) ?? notes?.[0];
  const canMake = !readOnly && ready && !waiting && Boolean(session || revision);
  const make = async (recipe: RecordingNoteRecipe) => {
    setWaiting(true);
    setError(false);
    await andFinally(
      async () => {
        try {
          const result = session
            ? await makeSessionNotes(
                project.workspaceRoot,
                session.id,
                session.version,
                recipe,
                model,
              )
            : await makeRecordingNotes(project.workspaceRoot, revision!, recipe, model);
          if ("needsModel" in result) {
            setNeedsModel(recipe);
            setModel(undefined);
            return;
          }
          setNeedsModel(undefined);
          setSelected("");
          onMade();
        } catch {
          setError(true);
        }
      },
      () => setWaiting(false),
    );
  };
  const edit = (note: RecordingNote) => {
    const threadId = ThreadId.make(note.threadId);
    useRightPanelStore
      .getState()
      .openFile(scopeThreadRef(project.environmentId, threadId), note.path);
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: project.environmentId, threadId },
    });
  };
  const modelPicker = needsModel ? (
    <div className="flex flex-wrap items-center gap-2">
      <CorrectionModelPicker
        selection={model}
        onChange={setModel}
        label={gt`Choose a model for notes`}
        providerOnly
      />
      <Button size="sm" disabled={!model || waiting} onClick={() => void make(needsModel)}>
        {gt`Make notes`}
      </Button>
    </div>
  ) : null;
  const status =
    failed || error ? (
      <p role="status" className="text-sm text-muted-foreground">
        {gt`Could not load or make notes`}
      </p>
    ) : null;
  return (
    <div
      role="region"
      aria-label={gt`Notes`}
      tabIndex={-1}
      data-recording-focus
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto py-3"
    >
      {!notes ? (
        failed ? null : (
          <p role="status" className="text-sm text-muted-foreground">
            {gt`Loading notes…`}
          </p>
        )
      ) : !notes.length ? (
        !readOnly && (
          <div className="flex flex-wrap gap-2">
            {recipes.map((recipe) => (
              <Button
                key={recipe}
                variant="outline"
                size="sm"
                disabled={!canMake}
                onClick={() => void make(recipe)}
              >
                {labels[recipe]}
              </Button>
            ))}
          </div>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <RecordingSelect
            label={gt`Notes`}
            value={current?.path ?? ""}
            onChange={setSelected}
            options={notes.map((note, index) => ({
              value: note.path,
              label: `${labels[note.recipe]} · ${notes.length - index}`,
            }))}
          />
          <div className="ms-auto flex items-center gap-1">
            {current?.text && (
              <Button variant="ghost" size="sm" onClick={() => edit(current)}>
                <PenLineIcon />
                {gt`Edit`}
              </Button>
            )}
            {!readOnly && current && (
              <Button
                variant="ghost"
                size="sm"
                disabled={!canMake}
                onClick={() => void make(current.recipe)}
              >
                <RefreshCwIcon />
                {gt`Rewrite`}
              </Button>
            )}
            {!readOnly && (
              <Menu>
                <MenuTrigger render={<Button variant="outline" size="sm" disabled={!canMake} />}>
                  {gt`New notes`}
                  <ChevronDownIcon />
                </MenuTrigger>
                <MenuPopup align="end">
                  {recipes.map((recipe) => (
                    <MenuItem key={recipe} onClick={() => void make(recipe)}>
                      {labels[recipe]}
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
            )}
          </div>
        </div>
      )}
      {modelPicker}
      {status}
      {waiting && !current ? (
        <p role="status" className="text-sm text-muted-foreground">
          {gt`Writing notes…`}
        </p>
      ) : current ? (
        current.text ? (
          <Suspense fallback={null}>
            <Markdown text={current.text} cwd={project.workspaceRoot} />
          </Suspense>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {gt`Writing notes…`}
          </p>
        )
      ) : null}
    </div>
  );
}
