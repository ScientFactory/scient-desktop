import { EnvironmentId, ProjectId, type PodcastJobState } from "@t3tools/contracts";
import { expect, it, vi } from "vitest";
import {
  beginPodcastFileMove,
  checkPodcastEpisode,
  followPodcastJob,
  isPodcastFileMovePending,
  lookUpPodcastEpisode,
  pendingPodcastAudio,
  podcastEpisode,
  receivePodcastJobEvent,
  retainPodcastEpisode,
  sendPodcastJob,
  type PodcastJobClient,
} from "./podcastEpisodeJobs";

const projectId = ProjectId.make("podcast-jobs");
const stem = "Soil moisture__12345678";
const jobId = "00000000-0000-4000-8000-000000000001";
const job = (phase: PodcastJobState["phase"], completed: number): PodcastJobState => ({
  jobId,
  phase,
  completed,
  total: 4,
});

function setup(name: string, answer: PodcastJobClient["job"]) {
  const environmentId = EnvironmentId.make(name);
  const client: PodcastJobClient = {
    job: vi.fn(answer),
    listPodcasts: vi.fn(async () => []),
    refresh: vi.fn(),
  };
  const { key, episode } = podcastEpisode(environmentId, { projectId, stem });
  return { environmentId, client, key, episode };
}

const start = {
  action: "start",
  projectId,
  stem,
  transcript: "Narration.",
} as const;

it("restarts a cancelled lookup when another episode view mounts before it settles", async () => {
  const first = Promise.withResolvers<PodcastJobState | null>();
  const ready = { ...job("ready", 4), audioPath: `Podcasts/${stem}.mp3` };
  const { client, key, episode } = setup("remount-pending-lookup", () => first.promise);
  vi.mocked(client.job).mockResolvedValueOnce(ready);
  const release = retainPodcastEpisode(key, episode);
  const pending = lookUpPodcastEpisode(episode, { ...client, job: () => first.promise });
  release();
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  checkPodcastEpisode(episode, client);
  first.resolve(job("narrating", 0));
  await pending;
  await vi.waitFor(() => expect(episode.store.getState().path).toBe(ready.audioPath));
  expect(client.job).toHaveBeenCalledTimes(1);
});

it("excludes file moves during desktop rendering and reserves both names during a move", () => {
  const environmentId = EnvironmentId.make("moving");
  const { key, episode } = podcastEpisode(environmentId, {
    projectId,
    stem,
    versionId: "00000000-0000-4000-8000-000000000002",
  });
  const release = retainPodcastEpisode(key, episode);
  episode.store.setState({ local: { controller: new AbortController() } });
  expect(beginPodcastFileMove(environmentId, projectId, [stem.toUpperCase(), "Renamed"])).toBe(
    undefined,
  );
  episode.store.setState({ local: undefined, requesting: "start" });
  expect(beginPodcastFileMove(environmentId, projectId, [stem])).toBeUndefined();
  episode.store.setState({ requesting: undefined });
  const move = beginPodcastFileMove(environmentId, projectId, [stem, "Renamed"]);
  expect(move).toBeDefined();
  expect(isPodcastFileMovePending(environmentId, projectId, stem)).toBe(true);
  expect(isPodcastFileMovePending(environmentId, projectId, "renamed")).toBe(true);
  expect(beginPodcastFileMove(environmentId, projectId, ["Renamed"])).toBeUndefined();
  move?.();
  expect(isPodcastFileMovePending(environmentId, projectId, stem)).toBe(false);
  expect(isPodcastFileMovePending(environmentId, projectId, "Renamed")).toBe(false);
  release();
});

it("reconciles an episode that looked active when the project's events resume", async () => {
  const { environmentId, client, key, episode } = setup("reconcile", async () =>
    job("interrupted", 2),
  );
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  receivePodcastJobEvent(
    environmentId,
    projectId,
    { type: "job", stem, state: job("narrating", 2) },
    client,
  );
  expect(episode.store.getState().server?.phase).toBe("narrating");

  receivePodcastJobEvent(environmentId, projectId, { type: "episodes" }, client);
  await vi.waitFor(() => expect(episode.store.getState().server?.phase).toBe("interrupted"));
  expect(client.refresh).toHaveBeenCalled();
  expect(client.job).toHaveBeenCalledWith({ projectId, stem, action: "status" }, expect.anything());
});

it("releases the publication observer after a matching terminal event with the view closed", async () => {
  const { environmentId, client, key, episode } = setup("publication", async () =>
    job("saving", 4),
  );
  const closeView = retainPodcastEpisode(key, episode);
  const release = vi.fn(retainPodcastEpisode(key, episode));
  const finished = vi.fn();
  const sent = sendPodcastJob(key, episode, client, start, "No job.");
  followPodcastJob(episode, sent, release, finished);
  closeView();
  await sent;
  expect(finished).not.toHaveBeenCalled();
  const ready = { ...job("ready", 4), audioPath: `Podcasts/${stem}.mp3` };
  receivePodcastJobEvent(environmentId, projectId, { type: "job", stem, state: ready }, client);
  receivePodcastJobEvent(environmentId, projectId, { type: "job", stem, state: ready }, client);
  expect(finished).toHaveBeenCalledTimes(1);
  expect(finished).toHaveBeenCalledWith(ready);
  expect(release).toHaveBeenCalledTimes(1);
  expect(podcastEpisode(environmentId, { projectId, stem }).episode).not.toBe(episode);
});

it("shows a rejected first start and checks the job once", async () => {
  const { client, key, episode } = setup("rejected-start", async (input) => {
    if (input.action === "start") throw new Error("The narrator refused the script.");
    return null;
  });
  const sent = sendPodcastJob(key, episode, client, start, "No job.");
  // The view mounts while the request is pending, so its own lookup is skipped.
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  await sent;
  expect(episode.store.getState()).toMatchObject({
    checked: true,
    requesting: undefined,
    requestError: "The narrator refused the script.",
  });
  expect(vi.mocked(client.job).mock.calls.map(([input]) => input.action)).toEqual([
    "start",
    "status",
  ]);
});

it("keeps a newer job event over the state its start reply captured", async () => {
  const reply = Promise.withResolvers<PodcastJobState | null>();
  const { environmentId, client, key, episode } = setup("stale-reply", (input) =>
    input.action === "status" ? Promise.resolve(job("narrating", 3)) : reply.promise,
  );
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  const sent = sendPodcastJob(key, episode, client, start, "No job.");
  receivePodcastJobEvent(
    environmentId,
    projectId,
    { type: "job", stem, state: job("narrating", 3) },
    client,
  );
  reply.resolve(job("queued", 0));
  await sent;
  expect(episode.store.getState().server).toMatchObject({ phase: "narrating", completed: 3 });
  expect(episode.store.getState().requesting).toBeUndefined();
});

it("replaces a lookup started before the project's events resumed", async () => {
  const before = Promise.withResolvers<PodcastJobState | null>();
  const answers = [before.promise, Promise.resolve(job("interrupted", 2))];
  const { environmentId, client, key, episode } = setup("lookup-in-flight", () => answers.shift()!);
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  const stale = lookUpPodcastEpisode(episode, client);
  receivePodcastJobEvent(environmentId, projectId, { type: "episodes" }, client);
  before.resolve(job("narrating", 1));
  await stale;
  await vi.waitFor(() => expect(episode.store.getState().server?.phase).toBe("interrupted"));
  expect(client.job).toHaveBeenCalledTimes(2);
});

it("checks the job once a request pending during a reconnect settles", async () => {
  const reply = Promise.withResolvers<PodcastJobState | null>();
  const { environmentId, client, key, episode } = setup("pending-reconnect", (input) =>
    input.action === "status" ? Promise.resolve(job("failed", 0)) : reply.promise,
  );
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  const sent = sendPodcastJob(key, episode, client, start, "No job.");
  receivePodcastJobEvent(environmentId, projectId, { type: "episodes" }, client);
  expect(client.job).toHaveBeenCalledTimes(1);
  reply.resolve(job("queued", 0));
  await sent;
  expect(vi.mocked(client.job).mock.calls.map(([input]) => input.action)).toEqual([
    "start",
    "status",
  ]);
  expect(episode.store.getState().server?.phase).toBe("failed");
});

it("asks again when an older event arrives while a cancel is pending", async () => {
  const reply = Promise.withResolvers<PodcastJobState | null>();
  const { environmentId, client, key, episode } = setup("cancel-reply", (input) =>
    input.action === "status" ? Promise.resolve(job("stopped", 2)) : reply.promise,
  );
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  const sent = sendPodcastJob(key, episode, client, { action: "cancel", projectId, stem }, "");
  receivePodcastJobEvent(
    environmentId,
    projectId,
    { type: "job", stem, state: job("narrating", 2) },
    client,
  );
  reply.resolve(job("stopped", 2));
  await sent;
  expect(episode.store.getState().server?.phase).toBe("stopped");
});

it("plays the MP3 whose name differs from the script's only in case", async () => {
  const { client, key, episode } = setup("mixed-case", async () => null);
  vi.mocked(client.listPodcasts).mockResolvedValue([
    "Soil Moisture__12345678.MP3",
    "Soil moisture__12345678.md",
  ]);
  using _view = { [Symbol.dispose]: retainPodcastEpisode(key, episode) };
  await lookUpPodcastEpisode(episode, client);
  expect(episode.store.getState().path).toBe("Podcasts/Soil Moisture__12345678.MP3");
});

it("retains a failed desktop upload across navigation and retries the same bytes without narration", async () => {
  let disconnect = true;
  const audio = new Uint8Array(300_000).fill(42);
  const chunks: Uint8Array[] = [];
  const { client, key, episode, environmentId } = setup("upload", async (input) => {
    if (input.action === "status") return null;
    if (input.action === "upload-local") {
      if (disconnect && input.offset > 0) throw new Error("Disconnected");
      if (!input.offset) chunks.length = 0;
      chunks.push(input.chunk);
      return null;
    }
    if (input.action !== "publish-upload") throw new Error("Unexpected narration");
    return { ...job("ready", 1), audioPath: "Podcasts/test.mp3" };
  });
  const release = retainPodcastEpisode(key, episode);
  await sendPodcastJob(
    key,
    episode,
    client,
    {
      ...start,
      action: "publish-local",
      audio,
      narrator: {
        provider: "desktop",
        engineId: "chatterbox",
        language: "en",
        voices: ["one"],
        dual: false,
      },
    },
    "",
  );
  release();
  disconnect = false;
  const reopened = podcastEpisode(environmentId, { projectId, stem }).episode;
  expect(pendingPodcastAudio(reopened.store.getState(), "Edited script")).toBeUndefined();
  const pending = pendingPodcastAudio(reopened.store.getState(), start.transcript);
  expect(pending?.audio).toBe(audio);
  await sendPodcastJob(key, reopened, client, pending!, "");
  expect(chunks.length).toBeGreaterThan(1);
  expect(Buffer.concat(chunks).equals(audio)).toBe(true);
  expect(reopened.store.getState().pendingAudio).toBeUndefined();
  expect(reopened.store.getState().path).toBe("Podcasts/test.mp3");
});
