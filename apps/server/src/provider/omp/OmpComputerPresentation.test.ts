import { assert, it } from "@effect/vitest";

import {
  ompComputerPermissionsNeeded,
  ompComputerStatusErrors,
  ompComputerPresentation,
  ompToolImages,
} from "./OmpComputerPresentation.ts";

it("keeps raster screenshots from a tool result, in order", () => {
  const images = ompToolImages({
    content: [
      { type: "text", text: "Saved screenshot" },
      { type: "image", mimeType: "image/png", data: "AAAA" },
      { type: "image", mimeType: "image/svg+xml", data: "PHN2Zz4=" },
      { type: "image", mimeType: "image/jpeg", data: "BBBB", detail: "original" },
    ],
  });
  assert.deepEqual(images, [
    { mimeType: "image/png", data: "AAAA" },
    { mimeType: "image/jpeg", data: "BBBB" },
  ]);
  assert.deepEqual(ompToolImages("text"), []);
  assert.deepEqual(ompToolImages({ content: "text" }), []);
});

it("shows pictures generate_image made, called directly or through its device", () => {
  const made = { images: [{ mimeType: "image/webp", data: "CCCC", size: "1024x1024" }] };
  assert.deepEqual(ompToolImages({ content: [], details: made }), [
    { mimeType: "image/webp", data: "CCCC" },
  ]);
  assert.deepEqual(ompToolImages({ details: { xdev: { tool: "generate_image", inner: made } } }), [
    { mimeType: "image/webp", data: "CCCC" },
  ]);
  // A resumed session stores a reference in place of the bytes.
  assert.deepEqual(
    ompToolImages({ details: { images: [{ mimeType: "image/webp", data: "blob:sha256:ab" }] } }),
    [],
  );
});

it("reads the macOS panes the agent says were refused", () => {
  assert.deepEqual(
    ompComputerPermissionsNeeded(
      "DesktopError: macOS Screen & System Audio Recording permission is not granted to Scient, which macOS holds responsible for omp; enable Scient in System Settings > Privacy & Security > Screen & System Audio Recording\n" +
        "macOS Accessibility permission is not granted to Scient, which macOS holds responsible for omp",
    ),
    ["screen-recording", "accessibility"],
  );
  assert.deepEqual(
    ompComputerPermissionsNeeded("macOS Screen Recording permission is not granted to the app"),
    ["screen-recording"],
  );
  assert.deepEqual(ompComputerPermissionsNeeded("Window not found"), []);
  assert.deepEqual(ompComputerPermissionsNeeded(undefined), []);
});

it("recognizes a call through a handle from an earlier cell by the prelude's status", () => {
  const result = {
    content: [{ type: "text", text: "ToolError: PermissionDenied: …" }],
    details: {
      statusEvents: [
        { op: "computer", detail: 'desktop.window({"app":"TextEdit"})' },
        {
          op: "computer",
          error:
            "PermissionDenied: macOS Accessibility permission is not granted to Scient, which macOS holds responsible for omp",
        },
        { op: "read", detail: "notes.md" },
      ],
    },
  };
  const presentation = ompComputerPresentation(
    "eval",
    { title: "Inspecting the window", code: "console.log(await win.ax());" },
    result,
  );
  assert.strictEqual(presentation?.title, "Inspecting the window");
  assert.strictEqual(presentation?.toolSource.name, "TextEdit");
  assert.deepEqual(ompComputerPermissionsNeeded(ompComputerStatusErrors(result).join("\n")), [
    "accessibility",
  ]);
  assert.isUndefined(
    ompComputerPresentation("eval", { code: "print(1)" }, { details: { statusEvents: [] } }),
  );
});
