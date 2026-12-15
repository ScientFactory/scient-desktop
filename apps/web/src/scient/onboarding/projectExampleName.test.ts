import { expect, it } from "vite-plus/test";
import { projectExampleName } from "./projectExampleName";

it.each([
  ["/Users/yaacov/Scient Projects", "Yaacov"],
  ["C:\\Users\\Alex\\Scient Projects", "Alex"],
  ["/home/נועה/Scient Projects", "נועה"],
  ["/Users/Shared/Scient Projects", null],
  ["/Users/admin/Scient Projects", null],
  ["/Users/alex123/Scient Projects", null],
  ["/Users/alex@example.org/Scient Projects", null],
  ["/Users/alex/Work/Scient Projects", null],
  [undefined, null],
] as const)("uses only a simple local account for the example in %s", (root, expected) => {
  expect(projectExampleName(root)).toBe(expected);
});
