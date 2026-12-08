import type { AccountHandoffInsertCodeInput, AccountsSnapshot } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Alert } from "react-native";

import { textedCodeReader } from "../../native/smsCodes";
import {
  soleCodeHandoff,
  takesTextedCodes,
  textedCodeInput,
  type TextedCodeRead,
} from "./textedCodes";

/**
 * Reads a sign-in's texted code on Android: the only waiting code step at once, another when the
 * person asks. Android shows the text and hands it over only on Allow; its digits go to that
 * sign-in alone, and the text stays on the phone.
 */
export function useTextedCode(
  data: AccountsSnapshot | null | undefined,
  insert: (input: AccountHandoffInsertCodeInput) => void,
) {
  const gt = useGT();
  const [asked, setAsked] = useState<{ handoffId: string; attempt: number }>();
  const [ended, setEnded] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);
  const available = textedCodeReader !== null && !unavailable && takesTextedCodes(data);
  const waiting = (handoffId: string) =>
    data?.handoffs?.some((handoff) => handoff.handoffId === handoffId && handoff.kind === "code");
  const sole = soleCodeHandoff(data);
  const target =
    asked !== undefined && waiting(asked.handoffId)
      ? asked
      : sole === undefined
        ? undefined
        : { handoffId: sole, attempt: 0 };
  const key = available && target ? `${target.handoffId}:${target.attempt}` : undefined;
  const listeningFor = key !== undefined && key !== ended ? target?.handoffId : undefined;

  const received = useEffectEvent((key: string, handoffId: string, read: TextedCodeRead) => {
    setEnded(key);
    if (read.outcome === "unavailable") setUnavailable(true);
    if (read.outcome !== "read") return;
    const input = textedCodeInput(handoffId, read.text);
    if (input) insert(input);
    else Alert.alert(gt`Code not inserted`, gt`That text has no single code.`);
  });
  // One listen per code step: a re-render must not restart it, or a text in between is lost.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds Android's SMS consent listen while mounted
  useEffect(() => {
    if (listeningFor === undefined || key === undefined || textedCodeReader === null) return;
    return textedCodeReader.listen(listeningFor, (read) => received(key, listeningFor, read));
  }, [key, listeningFor]);

  return {
    /** The code step a text is being waited for, if any. */
    listeningFor,
    /** Whether the person can ask for a text for this code step. */
    canRead: (handoffId: string) => available && listeningFor !== handoffId,
    read: (handoffId: string) =>
      setAsked((before) => ({ handoffId, attempt: (before?.attempt ?? 0) + 1 })),
  };
}
