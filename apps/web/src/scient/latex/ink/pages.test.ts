import { expect, it } from "vite-plus/test";
import { planPages } from "./pages";

const block = (height: number, text = "body") => ({ text, height });

it("fits exact body boundaries and leaves 24 pixels between sheets only", () => {
  expect(planPages([], 100)).toEqual({ tops: [], pages: [], count: 0, height: 0 });
  expect(planPages([block(32.5), block(67.5), block(1)], 100)).toEqual({
    tops: [0, 32.5, 124],
    pages: [1, 1, 2],
    count: 2,
    height: 224,
  });
});

it("keeps editable standalone break lines and delays the break until content follows", () => {
  const lines = ["a", "  \\newpage\r", "", "\\clearpage", "", "b", "\\newpage", ""];
  expect(
    planPages(
      lines.map((s) => block(32, s)),
      200,
    ),
  ).toEqual({
    tops: [0, 32, 64, 96, 224, 256, 288, 320],
    pages: [1, 1, 1, 1, 2, 2, 2, 2],
    count: 2,
    height: 424,
  });
});

it("does not treat embedded, escaped or longer commands as page breaks", () => {
  const lines = ["A \\newpage", "\\\\clearpage", "\\newpageX", "% \\newpage", "b"];
  expect(
    planPages(
      lines.map((s) => block(32, s)),
      200,
    ).count,
  ).toBe(1);
});

it("extends oversized sheets and leaves space for the complete final block", () => {
  expect(planPages([block(10), block(175), block(25), block(300)], 100)).toEqual({
    tops: [0, 124, 323, 447],
    pages: [1, 2, 3, 4],
    count: 4,
    height: 747,
  });
  expect(planPages([block(100), block(32, "\\newpage")], 100)).toEqual({
    tops: [0, 100],
    pages: [1, 1],
    count: 1,
    height: 132,
  });
});

it("assigns each of 300 sample blocks once across blank-separated breaks", () => {
  const rows = Array.from({ length: 300 }, (_, i) => "page " + (i + 1))
    .join("\n\n\\newpage\n\n")
    .split("\n")
    .map((text) => block(text ? 32 : 16, text));
  const plan = planPages(rows, 900);
  expect(plan.count).toBe(300);
  expect(plan.height).toBe(300 * 900 + 299 * 24);
  expect(plan.pages.filter((_, i) => i % 4 === 0)).toEqual(
    Array.from({ length: 300 }, (_, i) => i + 1),
  );
});

it("refuses invalid measurements before returning unusable coordinates", () => {
  expect(() => planPages([block(12)], 0)).toThrow(RangeError);
  expect(() => planPages([block(-1)], 100)).toThrow(RangeError);
  expect(() => planPages([block(NaN)], 100)).toThrow(RangeError);
});
