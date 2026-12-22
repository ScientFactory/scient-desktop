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

/** A file a link saved, with no use by the person since the test began. */
const linkSave = { navigation: null, personAt: Number.NEGATIVE_INFINITY };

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
    linkSave,
  );
  let answer: unknown;
  void downloads
    .after({ since, navigation: 0 }, Number.POSITIVE_INFINITY, () => true)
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
    .after({ since, navigation: 0 }, Number.POSITIVE_INFINITY, () => navigating)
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
  expect(
    await downloads.after({ since: time, navigation: 0 }, Number.POSITIVE_INFINITY, () => false),
  ).toBe(undefined);
});

it("returns the saved file an action started, not one an earlier action started", async () => {
  const downloads = new ActionDownloads(() => time);
  const earlier = downloads.begin(
    { url: "https://example.test/old.csv", fileName: "old.csv" },
    "https://example.test/old.csv",
    linkSave,
  );
  await advance(10);
  const since = time;
  downloads.noteNavigationResponse("https://example.test/export", "text/csv; charset=utf-8");
  const answer = downloads.after({ since, navigation: 0 }, Number.POSITIVE_INFINITY, () => true);
  earlier.saved(saved("https://example.test/old.csv", "old.csv"));
  await advance(10);
  const started = downloads.begin(
    { url: "https://example.test/export", fileName: "export" },
    "https://example.test/export",
    linkSave,
  );
  started.saved(saved("https://example.test/export", "export"));
  await advance(DOWNLOAD_START_WAIT_MS);

  expect(await answer).toEqual({
    state: "saved",
    note: "Temporary file. Copy it to the workspace before closing this tab or restarting the server.",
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
    linkSave,
  );
  let answer: { readonly state: string } | undefined;
  void downloads
    .after({ since, navigation: 0 }, since + 500, () => true)
    .then((value) => {
      answer = value;
    });
  await advance(500);
  expect(answer).toMatchObject({ state: "downloading" });
});

it("claims only a file the action itself started, not the person's or an older navigation's", async () => {
  const downloads = new ActionDownloads(() => time);
  await advance(10);
  // The agent's click, on a tab whose newest navigation is the 3rd.
  const action = { since: time, navigation: 3 };
  const answer = downloads.after(action, Number.POSITIVE_INFINITY, () => true);
  await advance(10);
  // An earlier navigation's file arrives late.
  downloads
    .begin({ url: "https://example.test/old.csv", fileName: "old.csv" }, "", {
      navigation: 3,
      personAt: Number.NEGATIVE_INFINITY,
    })
    .saved(saved("https://example.test/old.csv", "old.csv"));
  // The person clicks a link of their own, then the file it saves starts.
  const personAt = time;
  await advance(10);
  downloads
    .begin({ url: "https://example.test/theirs.pdf", fileName: "theirs.pdf" }, "", {
      navigation: null,
      personAt,
    })
    .saved(saved("https://example.test/theirs.pdf", "theirs.pdf"));
  // The navigation the click started ends in its file.
  downloads
    .begin({ url: "https://example.test/report.csv", fileName: "report.csv" }, "", {
      navigation: 4,
      personAt: Number.NEGATIVE_INFINITY,
    })
    .saved(saved("https://example.test/report.csv", "report.csv"));

  await advance(DOWNLOAD_START_WAIT_MS);
  // regression: the action took the first file to start after it, whoever started it.
  expect(await answer).toMatchObject({ state: "saved", fileName: "report.csv" });
});

it("claims no file when two could be the action's, even with the first already saved", async () => {
  const downloads = new ActionDownloads(() => time);
  // Nothing else is expected of a click at a point, yet the first file may not be its own.
  let expected = true;
  const answer = downloads.after(
    { since: time, navigation: 0 },
    Number.POSITIVE_INFINITY,
    () => expected,
  );
  for (const fileName of ["background.csv", "report.csv"]) {
    const url = `https://example.test/${fileName}`;
    downloads.begin({ url, fileName }, "", linkSave).saved(saved(url, fileName));
    expected = false;
    await advance(100);
  }
  expect(await answer).toBeUndefined();
});
