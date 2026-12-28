import { useGT } from "gt-react";
import { unnamedSpeaker } from "./recordingPresentation";

/** A speaker as shown to the person: names stay as heard, "Speaker 2" follows the app's language. */
export function useSpeakerLabel() {
  const gt = useGT();
  return (speaker: string | null | undefined) => {
    const number = unnamedSpeaker(speaker);
    return number === undefined ? (speaker ?? null) : gt`Speaker ${{ number }}`;
  };
}
