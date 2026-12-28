import type {
  RecordingSession,
  RecordingSessionMaterial,
} from "@t3tools/contracts/recordingSession";
import { useGT } from "gt-react";
import { LinkIcon } from "lucide-react";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import { randomUUID } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { type EpisodeSources, PodcastSources } from "../podcast/PodcastSources";
import { copyRecording } from "./copyRecording";
import { recordingTime } from "./recordingPresentation";
import type { Project } from "./recordingTypes";

const key = (item: Pick<RecordingSessionMaterial, "source" | "reference">) =>
  (item.source === "project" ? "project:" : "library:") + item.reference;

/** Slides, papers and notes for a session, picked as Podcasts picks its sources. */
export function SessionMaterial({
  project,
  session,
  moment,
  pending,
  onChange,
  onSeek,
}: {
  project: Project;
  session: RecordingSession;
  moment: RecordingSessionMaterial["moment"];
  pending: boolean;
  onChange: (material: readonly RecordingSessionMaterial[]) => Promise<boolean>;
  onSeek: (recordingId: string, time: number) => void;
}) {
  const gt = useGT();
  const importFiles = useAtomCommand(copyRecording, { reportFailure: false });
  const value: EpisodeSources = {
    paths: session.material.filter(({ source }) => source === "project").map((m) => m.reference),
    files: [],
    library: session.material
      .filter(({ source }) => source === "library")
      .map(({ reference, name }) => ({ id: reference, title: name })),
    excluded: session.material.filter(({ included }) => !included).map(key),
  };
  const change = (next: EpisodeSources, added: readonly string[] = []) => {
    const excluded = new Set(next.excluded);
    const kept = new Map(session.material.map((item) => [key(item), item]));
    const entry = (
      source: RecordingSessionMaterial["source"],
      reference: string,
      name: string,
    ): RecordingSessionMaterial => {
      const id = key({ source, reference });
      return {
        ...(kept.get(id) ?? {
          id: randomUUID(),
          name: name.slice(0, 200) || reference,
          source,
          reference,
        }),
        included: !excluded.has(id),
      };
    };
    const paths = [...new Set([...next.paths, ...added])];
    void onChange(
      [
        ...paths.map((path) => entry("project", path, path.split(/[\\/]/u).at(-1) ?? path)),
        ...next.library.map(({ id, title }) => entry("library", id, title)),
      ].slice(0, 30),
    );
  };
  // Files from outside the project are copied into it first; material lives in the project.
  const upload = async (files: readonly File[]) => {
    const bridge = window.desktopBridge;
    const sources = files.flatMap((file) => {
      const path = bridge?.getPathForFile(file);
      return path ? [path] : [];
    });
    if (!sources.length) return;
    const result = await importFiles({
      environmentId: project.environmentId,
      input: {
        cwd: project.workspaceRoot,
        change: { _tag: "import", sources, folder: "", collision: "keep-both" },
      },
    });
    if (result._tag !== "Success") {
      toastManager.add({ type: "error", title: gt`Could not add the files` });
      return;
    }
    change(
      value,
      result.value.entries.flatMap(({ to }) => (to ? [to] : [])),
    );
  };
  return (
    <PodcastSources
      environmentId={project.environmentId}
      cwd={project.workspaceRoot}
      heading={gt`Material`}
      value={value}
      change={(next) => {
        if (!pending) change(next);
      }}
      onUpload={(files) => void upload(files)}
      renderItemAction={(id) => {
        const item = session.material.find((entry) => key(entry) === id);
        if (!item) return null;
        if (item.moment)
          return (
            <Button
              size="xs"
              variant="ghost-muted"
              aria-label={gt`Play from ${{ time: recordingTime(item.moment.time) }}`}
              onClick={() => onSeek(item.moment!.recordingId, item.moment!.time)}
            >
              {recordingTime(item.moment.time)}
            </Button>
          );
        if (!moment || moment.time < 1) return null;
        return (
          <span className="opacity-0 group-hover/item:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Link ${{ name: item.name }} to ${{ time: recordingTime(moment.time) }}`}
              disabled={pending}
              onClick={() =>
                void onChange(
                  session.material.map((entry) =>
                    entry.id === item.id ? { ...entry, moment } : entry,
                  ),
                )
              }
            >
              <LinkIcon />
            </Button>
          </span>
        );
      }}
    />
  );
}
