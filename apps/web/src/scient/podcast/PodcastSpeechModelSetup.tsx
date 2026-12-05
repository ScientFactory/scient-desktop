import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";
import { Button } from "~/components/ui/button";
import type { PodcastRequest } from "./podcastModels";

type SpeechModel = PodcastRequest["speech"];
type ModelStatus = { ready: boolean; installed: number; total: number; downloading: boolean };

export function supportsPodcastModelManagement() {
  return (
    typeof location !== "undefined" &&
    [SCIENT_DESKTOP_IDENTITY.productionScheme, SCIENT_DESKTOP_IDENTITY.developmentScheme].some(
      (scheme) => location.protocol === `${scheme}:`,
    )
  );
}

const modelUrl = (model: SpeechModel) => `/_scient/podcast-assets/models/${model}`;

export async function readPodcastModelStatus(model: SpeechModel, signal?: AbortSignal) {
  const response = await fetch(modelUrl(model), { cache: "no-store", signal: signal ?? null });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("Scient could not check the speech model.");
  }
  return (await response.json()) as ModelStatus;
}

export async function downloadPodcastModel(model: SpeechModel, signal?: AbortSignal) {
  const response = await fetch(modelUrl(model), {
    method: "POST",
    headers: { "X-Scient-Podcast-Download": "1" },
    signal: signal ?? null,
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(
      typeof result?.error === "string" ? result.error : "Could not download the speech model.",
    );
  }
}

export function PodcastSpeechModelSetup({
  model,
  usage,
  label,
}: {
  model: SpeechModel;
  usage?: "primary" | "fallback";
  label?: string;
}) {
  const gt = useGT();
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Poll the desktop installer while it downloads and release the timer on unmount.
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const next = await readPodcastModelStatus(model, controller.signal);
        if (controller.signal.aborted) return;
        setStatus(next);
        if (next.downloading || downloading) timer = window.setTimeout(() => void refresh(), 750);
      } catch {
        if (!controller.signal.aborted) setError(gt("Couldn’t check the speech model."));
      }
    };
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [model, downloading, gt]);

  const download = async () => {
    setError("");
    setDownloading(true);
    try {
      await downloadPodcastModel(model);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt("Couldn’t download the speech model."));
    }
    setDownloading(false);
  };

  if (status?.ready && !downloading) {
    if (usage) return null;
    return (
      <span className="text-sm text-muted-foreground">
        <T>Installed</T>
      </span>
    );
  }
  if (downloading || status?.downloading) {
    return (
      <span role="status" className="text-sm text-muted-foreground">
        {status
          ? gt("Downloading · {installed} of {total} files", {
              installed: status.installed,
              total: status.total,
            })
          : gt("Starting download…")}
      </span>
    );
  }
  if (usage && !status && !error) return null;
  const downloadLabel = label
    ? error
      ? gt("Retry downloading {name}", { name: label })
      : gt("Download {name}", { name: label })
    : undefined;
  return (
    <div className="grid justify-items-start gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-label={downloadLabel}
        onClick={() => void download()}
      >
        {error ? gt("Retry download") : gt("Download model")}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
    </div>
  );
}
