import { assert, it } from "@effect/vitest";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { fastOption, replyOptions } from "./talkSpeed.ts";

const descriptors: ProviderOptionDescriptor[] = [
  {
    id: "thought_level",
    label: "Thinking",
    type: "select",
    role: "reasoning",
    options: [
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
    ],
  },
  {
    id: "serviceTier",
    label: "Speed",
    type: "select",
    options: [
      { id: "priority", label: "Fast" },
      { id: "max", label: "Ultrafast" },
    ],
  },
];
it("selects advertised capabilities, preserves defaults and never buys priority implicitly", () => {
  const saved = [
    { id: "thought_level", value: "high" },
    { id: "other", value: true },
  ];
  assert.deepStrictEqual(replyOptions(descriptors, saved, "default"), saved);
  assert.deepStrictEqual(replyOptions(descriptors, saved), [
    { id: "thought_level", value: "medium" },
    saved[1],
  ]);
  assert.deepStrictEqual(replyOptions(descriptors, saved, "fast").at(-1), {
    id: "serviceTier",
    value: "priority",
  });
  assert.deepStrictEqual(
    replyOptions([{ id: "fastMode", type: "boolean", label: "Speed" }], [], "fast"),
    [{ id: "fastMode", value: true }],
  );
  assert.deepStrictEqual(replyOptions(descriptors, [{ id: "serviceTier", value: "priority" }])[0], {
    id: "serviceTier",
    value: "priority",
  });
  assert.isUndefined(
    fastOption([
      {
        id: "serviceTier",
        label: "Speed",
        type: "select",
        options: [{ id: "max", label: "Ultrafast" }],
      },
    ]),
  );
  assert.deepStrictEqual(replyOptions(), []);
});
