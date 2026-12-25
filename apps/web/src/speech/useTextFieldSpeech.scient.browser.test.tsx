import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";

// The desktop app is told apart by its bridge, read once when its modules load.
vi.hoisted(() => {
  window.desktopBridge = {
    getAppBranding: () => null,
    getLocalEnvironmentEnabled: () => false,
  } as unknown as NonNullable<typeof window.desktopBridge>;
});

import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";

// regression: comment boxes, which take no dictation in the desktop app, sent nothing there
it.each(["button", "shortcut"])("sends a comment in the desktop app by its %s", async (how) => {
  const onComment = vi.fn();
  await using _screen = await render(
    <DiffCommentAnnotation
      environmentId={EnvironmentId.make("comment")}
      ownerKey={how}
      kind="draft"
      rangeLabel="3"
      text=""
      onCancel={() => {}}
      onComment={onComment}
    />,
  );
  await userEvent.fill(page.getByRole("textbox"), "Check this");
  if (how === "button") {
    await userEvent.click(page.getByRole("button", { name: "Comment", exact: true }));
  } else {
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
  }
  expect(onComment).toHaveBeenCalledExactlyOnceWith("Check this");
});
