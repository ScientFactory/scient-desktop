import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  ActionDownloads,
  DOWNLOAD_SAVE_WAIT_MS,
  DOWNLOAD_START_WAIT_MS,
} from "./ActionDownloads.ts";

/** The downloads' clock, moved with the fake timers. */
let time = 0;
const advance = async (ms: number) => {
  // Waits already begun read the clock first.
  await vi.advanceTimersByTimeAsync(0);
  time += ms;
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  time = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

const saved = (url: string, fileName: string) => ({
  fileName,
  url,
  path: `/downloads/${fileName}`,
  sizeBytes: 3,
});

it("answers a slow file as still downloading, and how to get it once saved", async () => {
  const downloads = new ActionDownloads(() => time);
  const since = time;
  downloads.begin(
    { url: "https://example.test/big.zip", fileName: "big.zip" },
    "https://example.test/big.zip",
  );
  let answer: unknown;
  void downloads
    .after(since, Number.POSITIVE_INFINITY, () => true)
    .then((value) => {
      answer = value;
    });

  await advance(DOWNLOAD_SAVE_WAIT_MS - 1);
  expect(answer).toBeUndefined();
  await advance(1);
  expect(answer).toEqual({
    state: "downloading",
    fileName: "big.zip",
    url: "https://example.test/big.zip",
    mimeType: "application/zip",
    note: "Still downloading. preview_status lists it under downloads once saved.",
  });
});

it("waits for a download to start only while the action may still start one", async () => {
  const downloads = new ActionDownloads(() => time);
  const since = time;
  let navigating = true;
  let answer: unknown = "pending";
  void downloads
    .after(since, Number.POSITIVE_INFINITY, () => navigating)
    .then((value) => {
      answer = value;
    });
  await advance(DOWNLOAD_START_WAIT_MS / 2);
  expect(answer).toBe("pending");
  // The navigation committed a page: no file is coming.
  navigating = false;
  downloads.wake();
  await advance(0);
  expect(answer).toBeUndefined();

  // An action that started nothing answers at once.
  expect(await downloads.after(time, Number.POSITIVE_INFINITY, () => false)).toBe(undefined);
});

it("returns the saved file an action started, not one an earlier action started", async () => {
  const downloads = new ActionDownloads(() => time);
  const earlier = downloads.begin(
    { url: "https://example.test/old.csv", fileName: "old.csv" },
    "https://example.test/old.csv",
  );
  await advance(10);
  const since = time;
  downloads.noteNavigationResponse("https://example.test/export", "text/csv; charset=utf-8");
  const answer = downloads.after(since, Number.POSITIVE_INFINITY, () => true);
  earlier.saved(saved("https://example.test/old.csv", "old.csv"));
  await advance(10);
  const started = downloads.begin(
    { url: "https://example.test/export", fileName: "export" },
    "https://example.test/export",
  );
  started.saved(saved("https://example.test/export", "export"));

  expect(await answer).toEqual({
    state: "saved",
    ...saved("https://example.test/export", "export"),
    mimeType: "text/csv",
  });
});

it("never waits past the action's deadline", async () => {
  const downloads = new ActionDownloads(() => time);
  const since = time;
  downloads.begin(
    { url: "https://example.test/a.bin", fileName: "a.bin" },
    "https://example.test/a.bin",
  );
  let answer: { readonly state: string } | undefined;
  void downloads
    .after(since, since + 500, () => true)
    .then((value) => {
      answer = value;
    });
  await advance(500);
  expect(answer).toMatchObject({ state: "downloading" });
});
