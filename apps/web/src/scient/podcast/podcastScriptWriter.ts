import { MAX_PODCAST_SCRIPT_CHARACTERS } from "@t3tools/contracts";
import type { useGT } from "gt-react";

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
