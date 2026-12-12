import { assert, describe, it } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";
import { logicalClass } from "./no-physical-direction-classes.ts";

const rule = createOxlintRuleHarness("t3code/no-physical-direction-classes", {
  filename: "apps/web/src/components/chat/Example.tsx",
});

describe("t3code/no-physical-direction-classes", () => {
  rule.valid(
    "allows logical classes, deliberate ltr:/rtl: sides and words that only look alike",
    `
      const a = "ms-2 pe-4 start-0 text-start border-s rounded-e-md";
      const b = "ltr:ml-2 rtl:mr-2 rounded-lg border-red-500 prose";
      const label = "Use right-click to open the menu";
    `,
  );

  // `left-1/2` with `-translate-x-1/2` centres an element, which reads the same in both directions;
  // `start-1/2` would move it right to left while the translation still pulls it left.
  rule.valid(
    "allows a horizontal centring pair",
    `
      const a = "absolute left-1/2 top-3 -translate-x-1/2";
      const b = "after:absolute after:left-1/2 after:-translate-x-1/2";
      const c = "max-[8rem]:left-1/2 max-[8rem]:-translate-x-1/2";
      const d = "absolute left-1/2 top-1/2 -translate-1/2";
    `,
  );

  rule.invalid(
    "reports a half inset whose translation belongs to another variant",
    'const e = "hover:left-1/2 -translate-x-1/2";',
    (output) => assert.include(output, "classes hover:left-1/2: use hover:start-1/2"),
  );

  rule.invalid(
    "reports physical classes in strings and templates",
    "const c = `flex ml-2 ${gap} right-0`;",
    (output) => {
      assert.include(output, "classes ml-2: use ms-2");
      assert.include(output, "classes right-0: use end-0");
    },
  );

  rule.invalid(
    "reports inline spacing tied to a side",
    "const row = <li style={{ paddingLeft: depth, top: 0 }} />;",
    (output) => assert.include(output, "Physical style paddingLeft: use paddingInlineStart"),
  );

  rule.valid(
    "allows logical inline spacing, measured coordinates and side names outside a style attribute",
    `
      const row = <li style={{ paddingInlineStart: depth, insetInlineEnd: 0 }} />;
      const ghost = <div style={{ left: pointer.x, top: pointer.y }} />;
      const rect = { left: 0, right: 10 };
    `,
  );

  it.each([
    ["ml-2", "ms-2"],
    ["-mr-1", "-me-1"],
    ["md:hover:pl-[3px]", "md:hover:ps-[3px]"],
    ["!pr-(--gap)", "!pe-(--gap)"],
    ["left-1/2", "start-1/2"],
    ["text-right", "text-end"],
    ["border-l", "border-s"],
    ["border-r-border/70", "border-e-border/70"],
    ["rounded-tl-lg", "rounded-ss-lg"],
    ["rounded-br", "rounded-ee"],
    ["scroll-pl-4", "scroll-ps-4"],
    ["float-left", "float-start"],
    ["border-l-muted-foreground/40", "border-s-muted-foreground/40"],
    [
      "ml-[var(--workspace-titlebar-content-start)]",
      "ms-[var(--workspace-titlebar-content-start)]",
    ],
    ["origin-left", "ltr:origin-left rtl:origin-right"],
    [
      "data-checked:origin-top-right",
      "ltr:data-checked:origin-top-right rtl:data-checked:origin-top-left",
    ],
    [
      "[mask-image:linear-gradient(to_right,black_90%,transparent)]",
      "ltr:[mask-image:linear-gradient(to_right,black_90%,transparent)] rtl:[mask-image:linear-gradient(to_left,black_90%,transparent)]",
    ],
    ["bg-linear-to-r", "ltr:bg-linear-to-r rtl:bg-linear-to-l"],
    ["after:bg-gradient-to-r", "ltr:after:bg-gradient-to-r rtl:after:bg-gradient-to-l"],
    ["bg-linear-to-tl", "ltr:bg-linear-to-tl rtl:bg-linear-to-tr"],
    ["mask-l-from-50%", "ltr:mask-l-from-50% rtl:mask-r-from-50%"],
  ])("converts %s to %s", (physical, logical) => {
    assert.strictEqual(logicalClass(physical), logical);
  });

  it.each([
    "ltr:ml-2",
    "wco:pr-(--workspace-native-controls-inset)",
    "left-[var(--workspace-controls-left)]",
    "right-[env(safe-area-inset-right)]",
    "rtl:origin-right",
    "origin-center",
    "[mask-image:linear-gradient(to_bottom,transparent,black)]",
    "bg-linear-to-b",
    "mask-t-from-50%",
    "mask-x-from-70%",
    "[:root[dir=rtl]_&]:text-right",
    "rounded-lg",
    "border-red-500",
    "right-click",
    "prose",
    "pr",
  ])("leaves %s alone", (token) => {
    assert.strictEqual(logicalClass(token), undefined);
  });
});
