import { act, render } from "../../../test/render";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  type ScientRichFenceAuthoringActions,
  createRichFenceContextMenu,
} from "./RichFenceSourceActions";

function ContextMenuFixture(props: {
  readonly actions?: ScientRichFenceAuthoringActions | undefined;
  readonly onCopySource: () => void;
}) {
  const onContextMenu = createRichFenceContextMenu(props.actions, props.onCopySource);
  return <div data-card onContextMenu={onContextMenu} />;
}

describe("rich-fence authoring actions", () => {
  it.each([
    ["edit-source", "edit"],
    ["copy-source", "copy"],
  ] as const)("routes %s through the supplied authoring command", async (action, expected) => {
    const onEditSource = vi.fn();
    const showContextMenu = vi.fn(async () => action);
    const onCopySource = vi.fn();
    // These commands use the supplied context menu without navigation.
    await using screen = await render(
      <ContextMenuFixture
        actions={{ onEditSource, showContextMenu }}
        onCopySource={onCopySource}
      />,
      { router: false },
    );
    const card = screen.container.querySelector<HTMLElement>("[data-card]")!;
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 23,
      clientY: 41,
    });

    await act(async () => {
      card.dispatchEvent(event);
      await Promise.resolve();
    });

    expect(event.defaultPrevented).toBe(true);
    expect(showContextMenu).toHaveBeenCalledExactlyOnceWith({ x: 23, y: 41 });
    expect(onEditSource).toHaveBeenCalledTimes(expected === "edit" ? 1 : 0);
    expect(onCopySource).toHaveBeenCalledTimes(expected === "copy" ? 1 : 0);
  });
});
