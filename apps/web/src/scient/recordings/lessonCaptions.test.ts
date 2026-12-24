import { expect, it, vi } from "vite-plus/test";
import { type CaptionClip, CaptionQueue } from "./lessonCaptions";

it("transcribes one clip at a time and keeps only the newest waiting clip", async () => {
  const done: number[] = [];
  const releases: (() => void)[] = [];
  const delayed = vi.fn();
  const queue = new CaptionQueue(
    (clip) =>
      new Promise<void>((resolve) =>
        releases.push(() => {
          done.push(clip.window);
          resolve();
        }),
      ),
    delayed,
  );
  const clip = (window: number): CaptionClip => ({ window, start: 0, end: 1, frames: [] });
  queue.add(clip(0));
  queue.add(clip(1));
  queue.add(clip(2));
  expect(delayed).toHaveBeenCalledTimes(1);
  releases.shift()!();
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  let idle = false;
  void queue.idle().then(() => (idle = true));
  releases.shift()!();
  await vi.waitFor(() => expect(done).toEqual([0, 2]));
  await vi.waitFor(() => expect(idle).toBe(true));
  queue.close();
  queue.add(clip(3));
  expect(releases).toHaveLength(0);
});
