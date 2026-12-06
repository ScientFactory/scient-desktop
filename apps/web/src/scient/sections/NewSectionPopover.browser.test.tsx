import { render as _fixtureRender, type Screen } from "../../../test/render";
import "../../index.css";

import { useState } from "react";

import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { NewSectionPopover, type SectionCreateAnchor } from "./NewSectionPopover";

async function _cleanupFixture0(_fixture: _Fixture) {
  await _fixture.root0?.unmount();
  _fixture.host?.remove();
  _fixture.root0 = undefined;
  _fixture.host = undefined;
}
async function openForm() {
  await userEvent.click(document.querySelector("button")!);
  await vi.waitFor(() => {
    const input = document.querySelector<HTMLInputElement>('input[placeholder="Section name"]');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });
}

async function renderForm(_fixture: _Fixture, submit: (name: string) => Promise<boolean>) {
  function Probe() {
    const [open, setOpen] = useState(false);
    const [anchor, setAnchor] = useState<SectionCreateAnchor | null>(null);
    return (
      <>
        <button
          style={{ position: "absolute", left: 32, top: 80, width: 100, height: 32 }}
          onClick={(event) => {
            setAnchor(event.currentTarget);
            setOpen(true);
          }}
        >
          New section
        </button>
        <NewSectionPopover
          open={open}
          anchor={anchor}
          requestKey={1}
          threadCount={1}
          environmentPicker={null}
          onOpenChange={setOpen}
          onSubmit={submit}
        />
      </>
    );
  }
  _fixture.host = document.createElement("div");
  document.body.append(_fixture.host);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
  await _fixture.root0.rerender(<Probe />);
}

it("keeps a failed name for retry and closes with Escape", async () => {
  await using _fixture = _createFixture();
  _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

  const submit = vi.fn(async () => false);
  await renderForm(_fixture, submit);
  await openForm();
  await userEvent.keyboard("design");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => {
    expect(document.querySelector("input")?.value).toBe("Design");
    expect(document.body.textContent).toContain("could not be saved");
  });
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.querySelector('[data-slot="popover-popup"]')).toBeNull());
  expect(document.activeElement).toBe(document.querySelector("button"));
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    host: undefined! as HTMLDivElement | undefined,
    stack,
    cleanup,
    root0: undefined! as Screen | undefined,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
