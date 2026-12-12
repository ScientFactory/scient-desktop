import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useChangesWhileShown } from "./ScientDocumentShelf";

// regression: reloading one file remounted the hidden view of another when it showed again.
describe("useChangesWhileShown", () => {
  function Probe(props: { readonly file: string; readonly reloads: number }) {
    return <p>{`${props.file}:${useChangesWhileShown(props.file, String(props.reloads))}`}</p>;
  }

  it("counts a reload only for the file shown when it was asked", async () => {
    await using screen = await render(<Probe file="a" reloads={0} />);
    await screen.rerender(<Probe file="b" reloads={0} />);
    await screen.rerender(<Probe file="b" reloads={1} />);
    expect(screen.container.textContent).toBe("b:1");
    await screen.rerender(<Probe file="a" reloads={1} />);
    expect(screen.container.textContent).toBe("a:0");
  });
});
