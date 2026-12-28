import type {
  AccountHandoffInsertCodeInput,
  AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { useGT } from "gt-react-native";
import * as Redacted from "effect/Redacted";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";

import { textedCodeReader } from "../../native/smsCodes";
import {
  codeStepKey,
  takesTextedCodes,
  textedCodeInput,
  type TextedCodeRead,
  waitingCodeSteps,
} from "./textedCodes";

const noReader = () => () => undefined;
const nothing = () => undefined;

/**
 * Reads a sign-in's texted code on Android: the only code step waiting on any known server
 * (`TextedCodeSteps` counts them) at once, another when the person asks. Android shows the text and hands it over only on Allow; its
 * digits go to that sign-in alone, and the text stays on the phone.
 */
export function useTextedCode(
  environmentId: string,
  data: AccountsSnapshot | null | undefined,
  insert: (input: AccountHandoffInsertCodeInput) => void,
) {
  const gt = useGT();
  const [asked, setAsked] = useState<{ handoffId: string; attempt: number }>();
  const [ended, setEnded] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);
  const available = textedCodeReader !== null && !unavailable && takesTextedCodes(data);
  const steps = waitingCodeSteps(environmentId, data);
  const automatic = useSyncExternalStore(
    textedCodeReader?.subscribe ?? noReader,
    textedCodeReader?.automatic ?? nothing,
  );
  const waiting = (handoffId: string) => steps.some((step) => step.handoffId === handoffId);
  const sole = steps.find((step) => step.key === automatic);
  const target =
    asked !== undefined && waiting(asked.handoffId)
      ? asked
      : sole === undefined
        ? undefined
        : { handoffId: sole.handoffId, attempt: 0 };
  const key =
    available && target
      ? `${codeStepKey(environmentId, target.handoffId)}\n${target.attempt}`
      : undefined;
  const listeningFor = key !== undefined && key !== ended ? target?.handoffId : undefined;

  const received = useEffectEvent(
    (key: string, handoffId: string, read: TextedCodeRead, acts: boolean) => {
      setEnded(key);
      if (read.outcome === "unavailable") setUnavailable(true);
      if (read.outcome !== "read" || !acts) return;
      // The page the sign-in waits on now: a code bound to another site never goes into it.
      const handoff = data?.handoffs?.find((each) => each.handoffId === handoffId);
      const found = handoff && textedCodeInput(handoff, read.text);
      if (found && "input" in found) {
        const { input } = found;
        if (found.ambiguous !== true) return insert(input);
        // A number a code word names among others: the person says whether it is the code.
        return Alert.alert(gt`Insert ${{ code: Redacted.value(input.code) }}?`, undefined, [
          { text: gt`Cancel`, style: "cancel" },
          { text: gt`Insert`, onPress: () => insert(input) },
        ]);
      }
      Alert.alert(
        gt`Code not inserted`,
        found === undefined
          ? gt`No sign-in was waiting for that text any more.`
          : found.refused === "elsewhere"
            ? gt`That text's code is for another site or a payment, not this sign-in. If it is the right one, type it on the computer.`
            : gt`That text has no single code.`,
      );
    },
  );
  // One listen per code step: a re-render must not restart it, or a text in between is lost.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds Android's SMS consent listen while mounted
  useEffect(() => {
    if (listeningFor === undefined || key === undefined || textedCodeReader === null) return;
    return textedCodeReader.listen(codeStepKey(environmentId, listeningFor), (read, acts) =>
      received(key, listeningFor, read, acts),
    );
  }, [environmentId, key, listeningFor]);

  return {
    /** The code step a text is being waited for, if any. */
    listeningFor,
    /** Whether the person can ask for a text for this code step. */
    canRead: (handoffId: string) => available && listeningFor !== handoffId,
    read: (handoffId: string) =>
      setAsked((before) => ({ handoffId, attempt: (before?.attempt ?? 0) + 1 })),
  };
}
