import {
  ACCOUNTS_PROTOCOL_2,
  ACCOUNTS_PROTOCOL_5,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import * as Redacted from "effect/Redacted";
import { expect, it } from "vite-plus/test";

import {
  codeStepKey,
  makeTextedCodeReader,
  soleTextedCodeStep,
  textedCodeInput,
  type TextedCodeRead,
  waitingCodeSteps,
} from "./textedCodes";

const handoff = (handoffId: string, kind: "code" | "push", via?: "text") => ({
  handoffId,
  kind,
  ...(via ? { via } : {}),
});
const snapshot = (protocol: number, ...handoffs: ReturnType<typeof handoff>[]) =>
  ({ accountsProtocol: protocol, approvals: [], handoffs }) as unknown as AccountsSnapshot;
const sole = (protocol: number, ...handoffs: ReturnType<typeof handoff>[]) =>
  soleTextedCodeStep(waitingCodeSteps("mac", snapshot(protocol, ...handoffs)));

it("listens unasked only for the one texted code step waiting, on a server that takes it", () => {
  expect(sole(ACCOUNTS_PROTOCOL_5, handoff("a", "code", "text"), handoff("b", "push"))).toBe(
    codeStepKey("mac", "a"),
  );
  // Two sign-ins wait for a code: the person picks which one a text is for.
  expect(
    sole(ACCOUNTS_PROTOCOL_5, handoff("a", "code", "text"), handoff("b", "code")),
  ).toBeUndefined();
  // A code from an authenticator app or mail: a text that comes is likely another site's.
  expect(sole(ACCOUNTS_PROTOCOL_5, handoff("a", "code"))).toBeUndefined();
  // An older server refuses a code the phone read.
  expect(sole(ACCOUNTS_PROTOCOL_2, handoff("a", "code", "text"))).toBeUndefined();
});

it("decides the unasked listen across every known server", () => {
  const reader = makeTextedCodeReader({ read: () => new Promise(() => undefined), stop: () => {} });
  let changes = 0;
  reader.subscribe(() => void (changes += 1));
  const mac = snapshot(ACCOUNTS_PROTOCOL_5, handoff("a", "code", "text"));
  const linux = snapshot(ACCOUNTS_PROTOCOL_5, handoff("a", "code", "text"));
  reader.report("mac", waitingCodeSteps("mac", mac));
  expect(reader.automatic()).toBe(codeStepKey("mac", "a"));
  // The same server reporting again is still one code step.
  reader.report("mac", waitingCodeSteps("mac", mac));
  expect(reader.automatic()).toBe(codeStepKey("mac", "a"));
  // A known server whose code steps can't be seen yet may be the one the text is for.
  reader.report("linux", undefined);
  expect(reader.automatic()).toBeUndefined();
  reader.report("linux", []);
  expect(reader.automatic()).toBe(codeStepKey("mac", "a"));
  // A second server waits for a code too: neither listens unasked, so neither text goes to the
  // other's site.
  reader.report("linux", waitingCodeSteps("linux", linux));
  expect(reader.automatic()).toBeUndefined();
  // An older server's code step counts too: the text may be for it.
  reader.forget("linux");
  reader.report(
    "old",
    waitingCodeSteps("old", snapshot(ACCOUNTS_PROTOCOL_2, handoff("x", "code", "text"))),
  );
  expect(reader.automatic()).toBeUndefined();
  reader.forget("old");
  expect(reader.automatic()).toBe(codeStepKey("mac", "a"));
  reader.report("mac", []);
  expect(reader.automatic()).toBeUndefined();
  // Cards only re-render when the decision changes.
  expect(changes).toBe(8);
});

it("sends only the text's one code, and nothing for a text with none or two", () => {
  const step = { handoffId: "a", site: "login.example.com" };
  const found = textedCodeInput(step, "482913 is your Example verification code.");
  const input = "input" in found ? found.input : undefined;
  expect(input?.handoffId).toBe("a");
  expect(input && Redacted.value(input.code)).toBe("482913");
  expect(textedCodeInput(step, "Your code is 482913, or use code 551234")).toEqual({
    refused: "none",
  });
  expect(textedCodeInput(step, "Your parcel arrives at 14:30")).toEqual({ refused: "none" });
  // The number a code word names among others: for the person to confirm.
  const guessed = textedCodeInput(step, "Your Example code is 200653. Ref 4471-XQ");
  expect("ambiguous" in guessed && guessed.ambiguous).toBe(true);
  expect("ambiguous" in found).toBe(false);
});

it("never sends a code the text binds to another site or a payment's frame", () => {
  const step = { handoffId: "a", site: "login.example.com" };
  // The person allows the bank's text for a card payment while a sign-in waits for its code.
  expect(
    textedCodeInput(step, "Bank code 123456\n@shop.example.net #123456 @acs.bank.example"),
  ).toEqual({ refused: "elsewhere" });
  expect(textedCodeInput(step, "Shop code 482913\n@shop.example.net #482913")).toEqual({
    refused: "elsewhere",
  });
  const bound = textedCodeInput(step, "Example code 482913\n@login.example.com #482913");
  expect("input" in bound && Redacted.value(bound.input.code)).toBe("482913");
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

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

it("shares one listen per sign-in and gives its text to one listener", async () => {
  const { native, reads, stops } = fakeNative();
  const reader = makeTextedCodeReader(native);
  const home: TextedCodeRead[] = [];
  const thread: TextedCodeRead[] = [];
  const ended: TextedCodeRead[] = [];
  const leaveHome = reader.listen("a", (read, acts) => void (acts ? home : ended).push(read));
  reader.listen("a", (read, acts) => void (acts ? thread : ended).push(read));
  expect(reads).toHaveLength(1);
  // The home band goes away and comes back: the same listen goes on.
  leaveHome();
  reader.listen("a", (read, acts) => void (acts ? home : ended).push(read));
  await settle();
  expect(stops()).toBe(0);
  expect(reads).toHaveLength(1);
  reads[0]!({ outcome: "read", text: "Your code is 482913" });
  await settle();
  // One Insert: the text reaches one listener; the other card only sees the wait end.
  expect([...home, ...thread]).toEqual([{ outcome: "read", text: "Your code is 482913" }]);
  expect(ended).toEqual([{ outcome: "read", text: "Your code is 482913" }]);
});

it("ends the wait on every card when the person declines or time runs out", async () => {
  for (const outcome of ["declined", "timeout", "unavailable"] as const) {
    const { native, reads } = fakeNative();
    const reader = makeTextedCodeReader(native);
    const seen: Array<[string, TextedCodeRead, boolean]> = [];
    reader.listen("a", (read, acts) => void seen.push(["home", read, acts]));
    reader.listen("a", (read, acts) => void seen.push(["thread", read, acts]));
    reads[0]!({ outcome });
    await settle();
    expect(seen).toEqual([
      ["home", { outcome }, true],
      ["thread", { outcome }, true],
    ]);
  }
});

it("ends the listen when nobody waits on it, and a newer sign-in's replaces it", async () => {
  const { native, reads, stops } = fakeNative();
  const reader = makeTextedCodeReader(native);
  const first: TextedCodeRead[] = [];
  const stopFirst = reader.listen("a", (read) => void first.push(read));
  reader.listen("b", () => undefined);
  expect(stops()).toBe(1);
  expect(reads).toHaveLength(2);
  await settle();
  expect(first).toEqual([{ outcome: "stopped" }]);
  stopFirst();
  expect(stops()).toBe(1);
});

it("keeps the listen and its prompt when the only card leaves and comes back at once", async () => {
  const { native, reads, stops } = fakeNative();
  const reader = makeTextedCodeReader(native);
  // Home moves its band from the empty screen to the list: one unmount, one mount, one commit.
  reader.listen("a", () => undefined)();
  reader.listen("a", () => undefined);
  await settle();
  expect(stops()).toBe(0);
  expect(reads).toHaveLength(1);
});

it("stops the listen once its last card has left", async () => {
  const { native, stops } = fakeNative();
  const reader = makeTextedCodeReader(native);
  reader.listen("a", () => undefined)();
  expect(stops()).toBe(0);
  await settle();
  expect(stops()).toBe(1);
});

it("tells the person once when a text is read after every card had left", async () => {
  const reads: Array<(read: TextedCodeRead) => void> = [];
  let dropped = 0;
  const reader = makeTextedCodeReader(
    {
      read: () => new Promise<TextedCodeRead>((resolve) => void reads.push(resolve)),
      // The person had already tapped Allow: the stop comes too late to change the outcome.
      stop: () => undefined,
    },
    () => void (dropped += 1),
  );
  reader.listen("a", () => undefined)();
  reader.listen("a", () => undefined)();
  await settle();
  reads[0]!({ outcome: "read", text: "Your code is 482913" });
  await settle();
  expect(dropped).toBe(1);
});
