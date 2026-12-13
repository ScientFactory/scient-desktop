import type { DesktopPodcastNarrator, PodcastLanguage } from "@t3tools/contracts";

const headers = { "X-Scient-Podcast-Download": "1", "content-type": "application/json" };

async function requireSuccess(response: Response) {
  if (!response.ok) {
    const result: { error?: string } | null = await response.json().catch(() => null);
    throw new Error(result?.error ?? `The local narrator returned HTTP ${response.status}.`);
  }
  return response;
}

export async function openDesktopPodcastNarrator(
  model: DesktopPodcastNarrator,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const endpoint = `/_scient/podcast-assets/narrate/${model}`;
  const response = await requireSuccess(await fetch(endpoint, { method: "POST", headers }));
  const { id }: { id: string } = await response.json();
  const session = `${endpoint}/${encodeURIComponent(id)}`;
  let disposed = false;
  const dispose = (keepWarm = false) => {
    if (disposed) return;
    disposed = true;
    void fetch(session, {
      method: "DELETE",
      headers: keepWarm ? { ...headers, "X-Scient-Podcast-Keep-Warm": "1" } : headers,
    }).catch(() => undefined);
  };
  if (signal.aborted) {
    dispose();
    signal.throwIfAborted();
  }
  return {
    dispose,
    async synthesize(
      text: string,
      language: PodcastLanguage,
      voice: string,
      renderSignal = signal,
    ) {
      const response = await requireSuccess(
        await fetch(session, {
          method: "POST",
          headers,
          body: JSON.stringify({ text, language, voice }),
          signal: renderSignal,
        }),
      );
      return response.arrayBuffer();
    },
  };
}
