import type * as NodeNet from "node:net";

import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { type Addresses, makeFallbackLookup } from "./fallbackLookup.ts";

const SYSTEM: Addresses = [{ address: "192.0.2.1", family: 4 }];
const DIRECT: Addresses = [
  { address: "192.0.2.2", family: 4 },
  { address: "2001:db8::2", family: 6 },
];
const HEAD_START_MS = 500;
const notFound = (from: string) => Object.assign(new Error(from), { code: "ENOTFOUND" });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const setup = () => {
  const system = Promise.withResolvers<Addresses>();
  const direct = Promise.withResolvers<Addresses>();
  const askDirect = vi.fn(() => direct.promise);
  const lookup = makeFallbackLookup({
    system: (_host, _options, callback) =>
      void system.promise.then(
        (addresses) => callback(null, [...addresses]),
        (error: Error) => callback(error, ""),
      ),
    direct: askDirect,
    headStartMs: HEAD_START_MS,
  });
  const answers: Array<unknown> = [];
  const ask = (host: string, options: Parameters<NodeNet.LookupFunction>[1] = { all: true }) =>
    lookup(host, options, (error, address) => answers.push(error?.message ?? address));
  return { system, direct, askDirect, ask, answers };
};
const settle = () => vi.advanceTimersByTimeAsync(0);

it("keeps the system's answer and leaves the servers alone while the system works", async () => {
  const { system, askDirect, ask, answers } = setup();
  ask("intranet.example");
  await vi.advanceTimersByTimeAsync(HEAD_START_MS - 1);
  system.resolve(SYSTEM);
  await vi.advanceTimersByTimeAsync(HEAD_START_MS);
  expect(answers).toEqual([SYSTEM]);
  expect(askDirect).not.toHaveBeenCalled();
});

it("asks the servers when the system stays silent, and answers once", async () => {
  const { system, direct, ask, answers } = setup();
  ask("example.com");
  await vi.advanceTimersByTimeAsync(HEAD_START_MS);
  direct.resolve(DIRECT);
  await settle();
  system.resolve(SYSTEM);
  await settle();
  expect(answers).toEqual([DIRECT]);
});

it("asks the servers at once when the system fails", async () => {
  const { system, direct, ask, answers } = setup();
  direct.resolve(DIRECT);
  ask("example.com", { family: 6 });
  system.reject(notFound("system"));
  await settle();
  expect(answers).toEqual(["2001:db8::2"]);
});

it("waits for a slow system when the servers do not know the name", async () => {
  const { system, direct, ask, answers } = setup();
  ask("printer.local");
  await vi.advanceTimersByTimeAsync(HEAD_START_MS);
  direct.reject(notFound("direct"));
  await settle();
  expect(answers).toEqual([]);
  system.resolve(SYSTEM);
  await settle();
  expect(answers).toEqual([SYSTEM]);
});

it("reports the system's error when neither knows the name", async () => {
  const { system, direct, ask, answers } = setup();
  ask("missing.example");
  direct.reject(notFound("direct"));
  system.reject(notFound("system"));
  await settle();
  expect(answers).toEqual(["system"]);
});

it("answers localhost and addresses while the system stays silent", async () => {
  const { askDirect, ask, answers } = setup();
  ask("localhost", {});
  ask("::1", {});
  await settle();
  expect(answers.toSorted()).toEqual(["127.0.0.1", "::1"]);
  expect(askDirect).not.toHaveBeenCalled();
});
