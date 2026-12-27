import type {
  DesktopPodcastNarrator,
  PodcastLanguage,
} from "@t3tools/contracts/scient/chatGptDictation";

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
  async function connect() {
    const response = await requireSuccess(await fetch(endpoint, { method: "POST", headers }));
    const { id }: { id: string } = await response.json();
    return endpoint + "/" + encodeURIComponent(id);
  }
  let session = await connect();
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
      const send = () =>
        fetch(session, {
          method: "POST",
          headers,
          body: JSON.stringify({ text, language, voice }),
          signal: renderSignal,
        });
      let response = await send();
      // The prepared worker can expire while the writer is still producing text.
      // Only a missing session guarantees that no synthesis was attempted.
      if (response.status === 404 && !disposed) {
        renderSignal.throwIfAborted();
        session = await connect();
        if (disposed || renderSignal.aborted || signal.aborted) {
          await fetch(session, { method: "DELETE", headers }).catch(() => undefined);
          throw new DOMException("Narration stopped.", "AbortError");
        }
        response = await send();
      }
      return (await requireSuccess(response)).arrayBuffer();
    },
  };
}
