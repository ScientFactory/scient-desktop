import type * as NodeDns from "node:dns";
import type * as NodeNet from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type Addresses,
  askConfiguredServers,
  makeFallbackLookup,
  makeSystemLookup,
} from "./fallbackLookup.ts";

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
    system: () => system.promise,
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

describe("asking the system in another process", () => {
  it("gives up on a stuck lookup, replaces the process and asks it once per name", async () => {
    const lookup = vi.fn((host: string) =>
      host === "stuck.example" ? new Promise<Addresses>(() => {}) : Promise.resolve(SYSTEM),
    );
    const close = vi.fn();
    const system = makeSystemLookup({ lookup, close }, 30_000);
    const answers: Array<unknown> = [];
    const ask = (host: string) =>
      system(host, {}).then(
        (addresses) => answers.push(addresses),
        (error: NodeJS.ErrnoException) => answers.push(error.code),
      );
    void ask("stuck.example");
    void ask("stuck.example");
    void ask("example.com");
    await vi.advanceTimersByTimeAsync(29_999);
    expect(answers).toEqual([SYSTEM]);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(answers).toEqual([SYSTEM, "EAI_AGAIN", "EAI_AGAIN"]);
    expect(close).toHaveBeenCalledOnce();
    expect(lookup.mock.calls.map(([host]) => host)).toEqual(["stuck.example", "example.com"]);
    void ask("stuck.example");
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("asks the new process for the names the replaced one was working on", async () => {
    const processes: Array<Array<(error: Error) => void>> = [[]];
    const lookup = vi.fn(
      () => new Promise<Addresses>((_resolve, reject) => void processes.at(-1)!.push(reject)),
    );
    const ended = () => Object.assign(new Error("ended"), { workerEnded: true });
    // The process ends after it was told to, when others already use the next one.
    const close = vi.fn(() => {
      const replaced = processes.at(-1)!;
      processes.push([]);
      queueMicrotask(() => replaced.forEach((reject) => reject(ended())));
    });
    const system = makeSystemLookup({ lookup, close }, 30_000);
    const errors: Array<unknown> = [];
    const ask = (host: string) =>
      void system(host, {}).catch((error: NodeJS.ErrnoException) =>
        errors.push([host, error.code ?? error.message]),
      );
    ask("stuck.example");
    await vi.advanceTimersByTimeAsync(29_000);
    ask("vpn.example");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(errors).toEqual([["stuck.example", "EAI_AGAIN"]]);
    expect(processes[1]).toHaveLength(1);

    // It keeps the time limit it started with, and a process that ends by itself is an answer.
    await vi.advanceTimersByTimeAsync(28_000);
    ask("other.example");
    processes[1]![1]!(ended());
    await vi.advanceTimersByTimeAsync(0);
    expect(errors.at(-1)).toEqual(["other.example", "ended"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(errors.at(-1)).toEqual(["vpn.example", "EAI_AGAIN"]);
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe("asking the DNS servers", () => {
  const ask = (servers: { v4: Promise<Array<string>>; v6: Promise<Array<string>> }) => {
    const answers: Array<unknown> = [];
    const resolver = { resolve4: () => servers.v4, resolve6: () => servers.v6, cancel: () => {} };
    void askConfiguredServers("example.com", resolver as unknown as NodeDns.promises.Resolver).then(
      (addresses) => answers.push(addresses.map(({ address }) => address)),
      (error: Error) => answers.push(error.message),
    );
    return answers;
  };
  const found = (address: string) => Promise.resolve([address]);
  const refused = () => Promise.reject(notFound("no such name"));

  it("does not wait out a server that drops IPv6 questions", async () => {
    const answers = ask({ v4: found("192.0.2.2"), v6: new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(HEAD_START_MS);
    expect(answers).toEqual([["192.0.2.2"]]);
  });

  it("uses either family alone and reports a name with neither", async () => {
    const both = ask({ v4: found("192.0.2.2"), v6: found("2001:db8::2") });
    const onlyV6 = ask({ v4: refused(), v6: found("2001:db8::2") });
    const neither = ask({ v4: refused(), v6: refused() });
    await settle();
    expect(both).toEqual([["192.0.2.2", "2001:db8::2"]]);
    expect(onlyV6).toEqual([["2001:db8::2"]]);
    expect(neither).toEqual(["no such name"]);
  });
});
