import { DesktopPodcastNarrator, type PhononPodcastVoice } from "@t3tools/contracts";
import { KOKORO_WEIGHTS } from "@t3tools/shared/kokoroAssets";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import type { PodcastRequest } from "./podcastModels";

type SpeechModel = PodcastRequest["speech"];
type ModelId = SpeechModel | DesktopPodcastNarrator;
type LocalNarrationDownload = ModelId | "phonon" | `phonon/${PhononPodcastVoice}`;
type ModelStatus = {
  ready: boolean;
  installed: number;
  total: number;
  downloading: boolean;
  voices?: readonly PhononPodcastVoice[];
  runtimeReady?: boolean;
  downloadedBytes?: number;
  totalBytes?: number;
};

export function supportsPodcastModelManagement() {
  return (
    typeof location !== "undefined" &&
    [SCIENT_DESKTOP_IDENTITY.productionScheme, SCIENT_DESKTOP_IDENTITY.developmentScheme].some(
      (scheme) => location.protocol === `${scheme}:`,
    )
  );
}

const modelChanges = "scient:podcast-models-changed";
const modelIds = Object.keys(KOKORO_WEIGHTS) as SpeechModel[];

const modelUrl = (model: LocalNarrationDownload) => `/_scient/podcast-assets/models/${model}`;

export async function readPodcastModelStatus(model: LocalNarrationDownload, signal?: AbortSignal) {
  const response = await fetch(modelUrl(model), { cache: "no-store", signal: signal ?? null });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Scient could not check the speech model.");
  }
  return (await response.json()) as ModelStatus;
}

async function changePodcastModel(
  model: LocalNarrationDownload,
  method: "POST" | "DELETE",
  signal?: AbortSignal,
) {
  const response = await fetch(modelUrl(model), {
    method,
    headers: { "X-Scient-Podcast-Download": "1" },
    signal: signal ?? null,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(
      typeof result?.error === "string"
        ? result.error
        : method === "DELETE"
          ? "Could not remove the speech model."
          : "Could not download the speech model.",
    );
  }
  window.dispatchEvent(new Event(modelChanges));
}

export function downloadPodcastModel(model: SpeechModel, signal?: AbortSignal) {
  return changePodcastModel(model, "POST", signal);
}

export function downloadPhononVoice(voice: PhononPodcastVoice, signal?: AbortSignal) {
  return changePodcastModel(`phonon/${voice}`, "POST", signal);
}

export function useInstalledPodcastModels() {
  return useInstalledModels(modelIds);
}

export function useInstalledDesktopNarrators() {
  return useInstalledModels(DesktopPodcastNarrator.literals);
}

function useInstalledModels<T extends ModelId>(models: readonly T[]) {
  const [installed, setInstalled] = useState<readonly T[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe the desktop download store.
  useEffect(() => {
    if (!supportsPodcastModelManagement()) return;
    const controller = new AbortController();
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const statuses = await Promise.allSettled(
        models.map((model) => readPodcastModelStatus(model, controller.signal)),
      );
      if (controller.signal.aborted || request !== revision) return;
      setInstalled((previous) =>
        models.filter((model, index) => {
          const status = statuses[index];
          return status?.status === "fulfilled" ? status.value.ready : previous.includes(model);
        }),
      );
    };
    void refresh();
    window.addEventListener(modelChanges, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener(modelChanges, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [models]);
  return installed;
}

export function usePodcastModelSetup(
  model: ModelId | "phonon",
  onRemoved?: () => void | Promise<void>,
) {
  const gt = useGT();
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll the desktop installer while it downloads and release the timer on unmount.
  useEffect(() => {
    if (!supportsPodcastModelManagement()) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async () => {
      window.clearTimeout(timer);
      try {
        const next = await readPodcastModelStatus(model, controller.signal);
        if (controller.signal.aborted) return;
        setStatus(next);
        if (next.downloading || downloading) timer = window.setTimeout(() => void refresh(), 750);
      } catch {
        if (!controller.signal.aborted) setError(gt`Couldn’t check the speech model.`);
      }
    };
    void refresh();
    window.addEventListener(modelChanges, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener(modelChanges, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [model, downloading, gt]);

  const download = async () => {
    setError("");
    setDownloading(true);
    try {
      await changePodcastModel(model, "POST");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Couldn’t download the speech model.`);
    }
    setDownloading(false);
  };

  const remove = async () => {
    setError("");
    setRemoving(true);
    try {
      await changePodcastModel(model, "DELETE");
      await onRemoved?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Could not remove the speech model.`);
    } finally {
      setRemoving(false);
    }
  };

  return { status, downloading, removing, error, download, remove };
}

export function useInstalledPhononVoices() {
  const { status } = usePodcastModelSetup("phonon");
  return status?.voices ?? [];
}

export function PodcastSpeechModelSetup({ model }: { model: ModelId }) {
  const gt = useGT();
  const { status, downloading, error, download } = usePodcastModelSetup(model);
  if (status?.ready && !downloading) return null;
  if (downloading || status?.downloading) {
    return (
      <span role="status" className="text-sm text-muted-foreground">
        {status
          ? gt`Downloading · ${{ installed: status.installed }} of ${{ total: status.total }} files`
          : gt`Starting download…`}
      </span>
    );
  }
  if (!status && !error) return null;
  return (
    <div className="grid justify-items-start gap-1">
      <Button type="button" size="sm" variant="outline" onClick={() => void download()}>
        {error ? gt`Retry download` : gt`Download model`}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
