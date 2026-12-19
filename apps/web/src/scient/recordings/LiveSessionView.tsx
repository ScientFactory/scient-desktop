import { useRouter } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  AudioLinesIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  PauseIcon,
  PlayIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";

import { Button } from "../../components/ui/button";
import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { MicrophoneHelp } from "../permissions/PermissionHelp";
import { InlineTitle } from "./InlineTitle";
import { LessonTalk } from "./LessonTalk";
import { captureTalkClose, isCapturing, useCaptureUi } from "./recordingCaptureStore";
import { recordingTime } from "./recordingPresentation";
import { RecordingSelect } from "./RecordingSelect";
import { useSessionTypeOptions } from "./sessionTypeOptions";

/**
 * The session's page while it records: the recorder sits where the player will be, and live
 * captions fill the transcript. Stop saves it and opens the same page with its transcription.
 */
export function LiveSessionView() {
  const gt = useGT();
  const locale = useLocale();
  const router = useRouter();
  const types = useSessionTypeOptions();
  const state = useCaptureUi();
  const { status, controls } = state;
  const capturing = isCapturing(status);
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects()
    .filter((project) => !project.isScratch && project.environmentId === environmentId)
    .map((project) => ({ value: project.id, label: project.title }));
  const readable = gt`Recording ${{
    time: new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(state.startedAt),
  }}`;
  const leave = () => {
    useCaptureUi.setState({ onPage: false, error: undefined });
    void router.navigate({ to: "/recordings" });
  };
  return (
    <div className="flex h-full min-h-0 flex-col overflow-auto scrollbar-gutter-both">
      <header className="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-4 pt-8 pb-2">
        <Button
          variant="ghost"
          size="icon-sm"
          className="-ms-2"
          onClick={leave}
          aria-label={gt`Back to sessions`}
        >
          <ChevronLeftIcon />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="min-w-0">
            <InlineTitle
              label={gt`Session name`}
              value={state.title}
              placeholder={readable}
              onCommit={(title) => useCaptureUi.setState({ title })}
            />
          </h1>
          {capturing || projects.length < 2 ? (
            <p className="truncate text-xs text-muted-foreground">
              {[
                state.projectTitle,
                new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(state.startedAt),
              ].join(" · ")}
            </p>
          ) : (
            // Nothing is saved yet: choosing another project records there.
            <RecordingSelect
              label={gt`Project`}
              options={projects}
              value={state.projectId}
              onChange={(projectId) => controls?.start(projectId)}
            />
          )}
        </div>
        <RecordingSelect
          label={gt`Session type`}
          options={types}
          value={state.type}
          onChange={(type) => {
            if (type === "lecture" || type === "meeting" || type === "interview")
              useCaptureUi.setState({ type });
          }}
        />
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`More recording actions`}
                disabled={!capturing || status === "saving"}
              />
            }
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem variant="destructive" onClick={() => controls?.discard()}>
              <Trash2Icon />
              {gt`Discard recording`}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </header>
      <div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-4">
        <div
          role="group"
          aria-label={gt`Recorder`}
          className="flex min-h-11 flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-1"
        >
          <span
            aria-hidden
            className={`size-2.5 shrink-0 rounded-full ${status === "recording" ? "bg-destructive" : "bg-muted-foreground/50"}`}
          />
          <span role="timer" className="text-sm tabular-nums">
            {recordingTime(state.seconds)}
          </span>
          <span
            role="meter"
            aria-label={gt`Microphone level`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(state.level * 100)}
            className="h-1 min-w-12 max-w-48 flex-1 overflow-hidden rounded-full bg-muted-foreground/20"
          >
            <span
              className="block h-full rounded-full bg-foreground/70"
              style={{ width: `${Math.min(100, Math.round(state.level * 140))}%` }}
            />
          </span>
          <span className="flex-1" />
          <Button
            size="sm"
            variant="ghost"
            disabled={status !== "recording" && status !== "paused"}
            onClick={() => controls?.mark()}
          >
            <BookmarkIcon />
            {gt`Mark`}
            {state.markCount > 0 && (
              <span className="text-muted-foreground tabular-nums">{state.markCount}</span>
            )}
          </Button>
          {state.talkRoute && (
            <Button
              size="sm"
              variant="ghost"
              disabled={status !== "recording" && status !== "paused"}
              onClick={() => controls?.talk()}
            >
              <AudioLinesIcon />
              {gt`Talk`}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={status !== "recording" && status !== "paused"}
            onClick={() => controls?.togglePause()}
          >
            {status === "paused" ? <PlayIcon /> : <PauseIcon />}
            {status === "paused" ? gt`Resume` : gt`Pause`}
          </Button>
          <Button
            size="sm"
            disabled={!capturing || status === "saving" || status === "talking"}
            onClick={() => controls?.stop()}
          >
            <SquareIcon />
            {status === "saving" ? gt`Saving…` : gt`Stop`}
          </Button>
        </div>
        {(state.error || state.talkError) && (
          <div role="status" className="px-1 pt-2 text-sm text-muted-foreground">
            {state.talkError ??
              (state.error === "permission" ? (
                <MicrophoneHelp
                  message={gt`Microphone access was denied. Allow it in system settings to record.`}
                />
              ) : state.error === "save" ? (
                gt`Could not save the recording. Retrying…`
              ) : state.error === "marker" ? (
                gt`Could not save this marker.`
              ) : state.error === "destination" ? (
                gt`Could not record in ${{ project: state.projectTitle }}.`
              ) : state.error === "project" ? (
                gt`Add a project to record a session.`
              ) : (
                gt`Could not open the microphone.`
              ))}
            {!capturing && status !== "starting" && state.error !== "project" && (
              <Button
                size="sm"
                variant="outline"
                className="ms-2"
                onClick={() => controls?.start(state.projectId)}
              >
                {gt`Try again`}
              </Button>
            )}
          </div>
        )}
      </div>
      <section className="mx-auto flex w-full max-w-3xl min-w-0 flex-1 flex-col px-4">
        {(status === "talking" || state.captions.length > 0) && (
          <div className="flex min-h-12 items-center pt-5 pb-2">
            <span className="text-sm font-medium">{gt`Transcript`}</span>
          </div>
        )}
        {status === "talking" && state.talking && state.talkRoute ? (
          <div className="space-y-2">
            <LessonTalk
              closeRef={captureTalkClose}
              route={state.talkRoute}
              environmentId={state.talking.environmentId}
              project={state.talking.project}
              captureId={state.talking.id}
              threadId={state.talkThread}
              stream={state.talking.stream}
              onEnded={(message) => controls?.endTalk(message)}
            />
            <Button disabled={state.endingTalk} onClick={() => controls?.endTalk()}>
              {state.resumeAfterTalk ? gt`End and resume` : gt`End`}
            </Button>
          </div>
        ) : status === "talking" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {gt`Connecting…`}
          </p>
        ) : (
          <div aria-label={gt`Live captions`} aria-live="polite" className="space-y-1">
            {state.captions.map((caption) => (
              <div
                key={caption.window}
                className="grid grid-cols-[3.25rem_minmax(0,1fr)] items-start gap-3 py-2.5"
              >
                <span className="pt-0.5 text-xs tabular-nums text-muted-foreground">
                  {recordingTime(caption.start)}
                </span>
                <p dir="auto" className="text-[15px] leading-relaxed">
                  {caption.text}
                </p>
              </div>
            ))}
            {state.captionsState === "delayed" && (
              <p className="text-xs text-muted-foreground">{gt`Captions delayed`}</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
