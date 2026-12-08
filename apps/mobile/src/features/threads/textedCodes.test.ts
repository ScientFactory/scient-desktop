import {
  ACCOUNTS_PROTOCOL_2,
  ACCOUNTS_PROTOCOL_5,
  type AccountsSnapshot,
} from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import { expect, it } from "vite-plus/test";

import {
  makeTextedCodeReader,
  soleCodeHandoff,
  textedCodeInput,
  type TextedCodeRead,
} from "./textedCodes";

const handoff = (handoffId: string, kind: "code" | "push") => ({ handoffId, kind });
const snapshot = (protocol: number, ...handoffs: ReturnType<typeof handoff>[]) =>
  ({ accountsProtocol: protocol, approvals: [], handoffs }) as unknown as AccountsSnapshot;

it("listens unasked only for the one code step waiting, on a server that takes texted codes", () => {
  expect(
    soleCodeHandoff(snapshot(ACCOUNTS_PROTOCOL_5, handoff("a", "code"), handoff("b", "push"))),
  ).toBe("a");
  // Two sign-ins wait for a code: the person picks which one a text is for.
  expect(
    soleCodeHandoff(snapshot(ACCOUNTS_PROTOCOL_5, handoff("a", "code"), handoff("b", "code"))),
  ).toBeUndefined();
  // An older server refuses a code the phone read.
  expect(soleCodeHandoff(snapshot(ACCOUNTS_PROTOCOL_2, handoff("a", "code")))).toBeUndefined();
});

it("sends only the text's one code, and nothing for a text with none or two", () => {
  const input = textedCodeInput("a", "482913 is your Example verification code.");
  expect(input?.handoffId).toBe("a");
  expect(input && Redacted.value(input.code)).toBe("482913");
  expect(textedCodeInput("a", "Your code is 482913, or use 551234")).toBeUndefined();
  expect(textedCodeInput("a", "Your parcel arrives at 14:30")).toBeUndefined();
});

function fakeNative() {
  const reads: Array<(read: TextedCodeRead) => void> = [];
  let stops = 0;
  return {
    native: {
      read: () => new Promise<TextedCodeRead>((resolve) => void reads.push(resolve)),
      stop: () => {
        stops += 1;
        reads.at(-1)?.({ outcome: "stopped" });
      },
    },
    reads,
    stops: () => stops,
  };
}

it("shares one listen per sign-in and gives its text to one listener", async () => {
  const { native, reads, stops } = fakeNative();
  const reader = makeTextedCodeReader(native);
  const home: TextedCodeRead[] = [];
  const thread: TextedCodeRead[] = [];
  const leaveHome = reader.listen("a", (read) => void home.push(read));
  reader.listen("a", (read) => void thread.push(read));
  expect(reads).toHaveLength(1);
  // The home band goes away and comes back: the same listen goes on.
  leaveHome();
  reader.listen("a", (read) => void home.push(read));
  expect(stops()).toBe(0);
  expect(reads).toHaveLength(1);
  reads[0]!({ outcome: "read", text: "Your code is 482913" });
  await Promise.resolve();
  await Promise.resolve();
  // One Insert: the text reaches one listener.
  expect([...home, ...thread]).toEqual([{ outcome: "read", text: "Your code is 482913" }]);
});

it("ends the listen when nobody waits on it, and a newer sign-in's replaces it", async () => {
  const { native, reads, stops } = fakeNative();
  const reader = makeTextedCodeReader(native);
  const first: TextedCodeRead[] = [];
  const stopFirst = reader.listen("a", (read) => void first.push(read));
  reader.listen("b", () => undefined);
  expect(stops()).toBe(1);
  expect(reads).toHaveLength(2);
  await Promise.resolve();
  await Promise.resolve();
  expect(first).toEqual([{ outcome: "stopped" }]);
  stopFirst();
  expect(stops()).toBe(1);
});
