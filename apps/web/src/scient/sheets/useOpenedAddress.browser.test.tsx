import { expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";

import { useOpenedAddress } from "./useOpenedAddress";

it("opens the newest address until the file is there, and then only when asked", async () => {
  let now: ReturnType<typeof useOpenedAddress> | undefined;
  function File(props: { url: string | undefined; reload: string }) {
    now = useOpenedAddress(props.url, props.reload);
    return null;
  }
  await using screen = await render(<File url={undefined} reload="1" />);
  const show = (url: string, reload = "1") => screen.rerender(<File url={url} reload={reload} />);
  const opened = () => [now?.opened?.url, now?.opened?.resolve];
  expect(now?.opened).toBeUndefined();
  await show("remembered");
  expect(opened()).toEqual(["remembered", "ask"]);
  await show("new");
  expect(opened()).toEqual(["new", "ask"]);

  await act(async () => now?.setLoaded(true));
  await show("newer");
  expect(opened()).toEqual(["new", "ask"]);

  // What was decided about the edits stays decided when the address changes on the way.
  await act(async () => {
    now?.reopen("keep");
    now?.setLoaded(false);
  });
  expect(opened()).toEqual(["newer", "keep"]);
  await show("newest");
  expect(opened()).toEqual(["newest", "keep"]);

  await act(async () => now?.setLoaded(true));
  const count = now?.opened?.count ?? 0;
  await show("newest", "2");
  expect([...opened(), now?.opened?.count]).toEqual(["newest", "ask", count + 1]);
});
