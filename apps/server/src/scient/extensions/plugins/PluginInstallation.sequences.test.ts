/**
 * A failure prints its seed and the shortest sequence found. For a longer search, or that sequence
 * again: `SCIENT_SEQUENCES=5000 SCIENT_SEQUENCE_SEED=7 SCIENT_SEQUENCE_LENGTH=12`, or
 * `SCIENT_SEQUENCE='[{"do":"install",…}]'`.
 */
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { startService, stopService } from "./PluginInstallation.testkit.ts";
import { generate, shortest, type Step, totals, verdict } from "./PluginSequences.testkit.ts";

beforeAll(startService);
afterAll(stopService);

const setting = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const SEQUENCES = setting("SCIENT_SEQUENCES", 120);
const LENGTH = setting("SCIENT_SEQUENCE_LENGTH", 7);
/** With this seed the default run makes every kind of failure, which it also checks. */
const SEED = setting("SCIENT_SEQUENCE_SEED", 3);
const GIVEN = process.env.SCIENT_SEQUENCE;
const DEFAULT = !Object.keys(process.env).some((name) => name.startsWith("SCIENT_SEQUENCE"));

const lab = { maker: "nobody", version: 1, servers: { a: 1, b: 1 } } as const;
const installed = { do: "install", package: lab, folder: 0, confirm: false } as const;
/** What went wrong before, each found by this search. */
const FOUND: ReadonlyArray<ReadonlyArray<Step>> = [
  // A replaced key that could not be deleted stayed for good.
  [
    installed,
    { do: "change", change: { server: "a", to: "key" } },
    { do: "change", change: { server: "a", to: "key" }, fault: { key: "delete" } },
  ],
  // One removed while its plugin was being installed again came back.
  [
    { ...installed, fault: { write: "connectors", nth: 2 } },
    { do: "install-again", fault: { meanwhile: { server: "a", to: "removed" } } },
  ],
  // A new skill choice replaced a file that could not be read.
  [
    installed,
    { do: "change", change: { skill: false } },
    { do: "hide", file: "skills", steps: [{ do: "change", change: { skill: true } }] },
  ],
];

it.live(
  "a plugin's connectors, choices and keys stay whose they are after any sequence of changes",
  () =>
    Effect.gen(function* () {
      const sequences =
        GIVEN === undefined
          ? [
              ...Array.from({ length: SEQUENCES }, (_, n) =>
                generate(SEED * 1_000_003 + n, LENGTH),
              ),
              ...FOUND,
            ]
          : [JSON.parse(GIVEN) as ReadonlyArray<Step>];
      for (const [n, steps] of sequences.entries()) {
        const wrong = yield* verdict(steps);
        if (wrong === undefined) continue;
        const short = yield* shortest(steps);
        expect.fail(
          [
            `Sequence ${n} of SCIENT_SEQUENCE_SEED=${SEED} goes wrong. The shortest that does:`,
            `SCIENT_SEQUENCE='${JSON.stringify(short)}'`,
            (yield* verdict(short)) ?? wrong,
          ].join("\n"),
        );
      }
      if (DEFAULT)
        expect([...totals.faults.keys()].toSorted()).toEqual([
          "connectors",
          "folder",
          "key delete",
          "key write",
          "meanwhile",
          "plugins",
          "skills",
        ]);
    }),
  Math.max(180_000, SEQUENCES * 5_000),
);
