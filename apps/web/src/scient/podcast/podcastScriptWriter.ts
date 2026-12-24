import { MAX_PODCAST_SCRIPT_CHARACTERS } from "@t3tools/contracts/project";
import {
  isPodcastScriptError,
  parsePodcastDialogue,
  splitPodcastPassages,
} from "@t3tools/shared/podcastDialogue";
import type { useGT } from "gt-react";
import type { PodcastVersion } from "./podcastVersions";

export function parsePodcastWriterReply(reply: string, sectioned: boolean) {
  const heading = /^TITLE:[^\S\r\n]*([^\r\n]*)(?:\r?\n|$)/iu.exec(reply);
  const body = reply.slice(heading?.[0].length ?? 0).trim();
  const outline = sectioned ? /^PLAN:[^\S\r\n]*([^\r\n]*)(?:\r?\n|$)/iu.exec(body) : null;
  const script = body.slice(outline?.[0].length ?? 0).trim();
  return { title: heading?.[1], plan: outline?.[1], script };
}

export function validatePodcastScript(text: string, gt: ReturnType<typeof useGT>) {
  if (!text || text === "PODCAST_SOURCES_UNREADABLE")
    throw new Error(gt`The writer returned no usable script.`);
  if (text.length > MAX_PODCAST_SCRIPT_CHARACTERS)
    throw new Error(gt`The script exceeds the narration limit. Choose a shorter duration.`);
}

function checkDialogue(episode: PodcastVersion, partial: boolean) {
  if (episode.settings.hosts === 1) return { hasSpeech: true, issue: undefined };
  try {
    return {
      hasSpeech: splitPodcastPassages(episode.script, true, partial).length > 0,
      issue: undefined,
    };
  } catch (error) {
    if (!(error instanceof Error) || !isPodcastScriptError(error)) throw error;
    return { hasSpeech: false, issue: error.message };
  }
}

export function canPreviewPodcastOpening(episode: PodcastVersion) {
  return checkDialogue(episode, true).hasSpeech;
}

export function reviewPodcastScript(episode: PodcastVersion) {
  return { episode, issue: checkDialogue(episode, false).issue };
}

export function finishPodcastContinuation(opening: PodcastVersion, writing: Promise<string>) {
  const completed = writing.then((remainder) => {
    const { episode, issue } = reviewPodcastScript({
      ...opening,
      script: opening.script + "\n\n" + remainder,
    });
    if (issue || episode.settings.hosts === 1) return { episode, issue };
    // A separately written continuation must establish its own speaker, as the renderer requires.
    try {
      parsePodcastDialogue(remainder, false, opening.script.split(/\r?\n/u).length + 1);
      return { episode, issue: undefined };
    } catch (error) {
      if (!(error instanceof Error) || !isPodcastScriptError(error)) throw error;
      return { episode, issue: error.message };
    }
  });
  return {
    completed,
    // The desktop renderer may start on the opening now. It can only save and finish once
    // the exact combined dialogue passes review. The composer still receives rejected text.
    remainderForAudio: () =>
      completed.then(({ issue }) => {
        if (issue) throw new Error(issue);
        return writing;
      }),
  };
}
