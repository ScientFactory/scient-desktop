import type { DesktopCodeOffer } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { expect, it, vi } from "vite-plus/test";
import { installCodeBoxWatch, type CodeBox } from "./codeBox.ts";
import { drawCodeOfferScript, nextCodePressScript } from "./codeOfferView.ts";

const rect = (x: number, y: number, width: number, height: number) =>
  ({
    x,
    y,
    left: x,
    top: y,
    width,
    height,
    right: x + width,
    bottom: y + height,
  }) as DOMRect;

/** A page laid out as `places` says, by input id; happy-dom has no layout of its own. */
function pageWith(html: string, places: Record<string, DOMRect>) {
  document.body.innerHTML = html;
  const stack = new DisposableStack();
  let over: Element | null | undefined;
  for (const input of document.querySelectorAll("input")) {
    stack.use(vi.spyOn(input, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList));
    stack.use(vi.spyOn(input, "getBoundingClientRect").mockImplementation(() => places[input.id]!));
  }
  const prior = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (x: number, y: number) =>
      over !== undefined
        ? over
        : ([...document.querySelectorAll("input")].find((input) => {
            const at = places[input.id]!;
            return x >= at.left && x <= at.right && y >= at.top && y <= at.bottom;
          }) ?? null),
  });
  const sent: Array<CodeBox | null> = [];
  const watch = installCodeBoxWatch((box) => sent.push(box));
  return {
    sent,
    watch,
    cover: (element: Element | null | undefined) => (over = element),
    [Symbol.dispose]() {
      watch(false);
      stack.dispose();
      if (prior) Object.defineProperty(document, "elementFromPoint", prior);
      else Reflect.deleteProperty(document, "elementFromPoint");
      document.body.replaceChildren();
    },
  };
}

it("follows the code box, and lets go once something is typed or covers it", async () => {
  const places = { code: rect(40, 200, 240, 40) };
  using page = pageWith(
    '<main><form><label><input id="code" autocomplete="one-time-code"></label></form></main><dialog></dialog>',
    places,
  );
  const last = () => page.sent.at(-1);
  window.dispatchEvent(new Event("scroll"));
  await new Promise(requestAnimationFrame);
  // Nothing is said about a page nobody waits on.
  expect(page.sent).toEqual([]);
  page.watch(true);
  await vi.waitFor(() => expect(last()).toMatchObject({ x: 40, y: 200, right: 280, bottom: 240 }));
  places.code = rect(40, 90, 240, 40);
  window.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(last()).toMatchObject({ y: 90, bottom: 130 }));
  const input = document.querySelector("input")!;
  // A value set without an event, as a page's own script does.
  input.value = "7";
  await vi.waitFor(() => expect(last()).toBeNull());
  expect(JSON.stringify(page.sent)).not.toContain('"7"');
  input.value = "";
  await vi.waitFor(() => expect(last()).toMatchObject({ y: 90 }));
  page.cover(document.querySelector("dialog"));
  await vi.waitFor(() => expect(last()).toBeNull());
  // Digits drawn over the real box are still the box.
  const digits = document.querySelector("label")!.appendChild(document.createElement("span"));
  using _digits = vi.spyOn(digits, "getBoundingClientRect").mockReturnValue(rect(40, 92, 240, 36));
  page.cover(digits);
  await vi.waitFor(() => expect(last()).toMatchObject({ y: 90 }));
});

// regression: in a covered window, which draws no frames, the button outlived the typing.
it("still lets go while the window draws no frames", async () => {
  using page = pageWith(
    '<main><form><input id="code" autocomplete="one-time-code"></form></main>',
    {
      code: rect(40, 200, 240, 40),
    },
  );
  using _frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  page.watch(true);
  await vi.waitFor(() => expect(page.sent.at(-1)).toMatchObject({ y: 200 }));
  document.querySelector("input")!.value = "7";
  await vi.waitFor(() => expect(page.sent.at(-1)).toBeNull());
});

// regression: a page whose form is directly in its body counted its dialog as part of the box.
it("lets go of a box under a dialog beside it", async () => {
  using page = pageWith(
    '<form><input id="code" autocomplete="one-time-code"></form><dialog></dialog>',
    { code: rect(40, 200, 240, 40) },
  );
  page.watch(true);
  await vi.waitFor(() => expect(page.sent.at(-1)).toMatchObject({ y: 200 }));
  const dialog = document.querySelector("dialog")!;
  using _dialog = vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(rect(0, 50, 800, 500));
  page.cover(dialog);
  await vi.waitFor(() => expect(page.sent.at(-1)).toBeNull());
});

it("takes one digit a box as one code box, and nothing else on the line", async () => {
  const places: Record<string, DOMRect> = { zip: rect(500, 200, 200, 40) };
  for (let index = 0; index < 6; index++) places[`d${index}`] = rect(40 + index * 50, 200, 40, 40);
  using page = pageWith(
    `<main dir="rtl"><form><div>${Array.from({ length: 6 }, (_, index) => `<input id="d${index}" aria-label="Verification code digit ${index + 1}" maxlength="1">`).join("")}</div><input id="zip"></form></main>`,
    places,
  );
  page.watch(true);
  await vi.waitFor(() => expect(page.sent.at(-1)).toMatchObject({ x: 40, right: 330 }));
  document.querySelector<HTMLInputElement>("#d3")!.value = "1";
  await vi.waitFor(() => expect(page.sent.at(-1)).toBeNull());
});

/** Lets the watch measure words (8px a letter) and read plain rgb colors, as a page's canvas does. */
function withCanvas() {
  let fill = "";
  const pen = {
    clearRect: () => (fill = ""),
    fillRect: () => undefined,
    set fillStyle(color: string) {
      fill = color;
    },
    getImageData: () => {
      const [red = 0, green = 0, blue = 0, alpha = 1] = (fill.match(/[\d.]+/g) ?? []).map(Number);
      return { data: [red, green, blue, alpha * 255] };
    },
    measureText: (text: string) => ({ width: text.length * 8 }),
  };
  return vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(pen as unknown as null);
}

it("finds the free part of the box, past its placeholder, its label and its icon", async () => {
  using _canvas = withCanvas();
  const reads = async (style: string, inside = "", extra = "") => {
    using page = pageWith(
      `<main><form><div><input id="code" autocomplete="one-time-code" ${extra} style="color:rgb(20,20,20);font-size:16px;padding:0 10px;${style}">${inside}</div></form></main>`,
      { code: rect(100, 200, 300, 40) },
    );
    for (const other of document.querySelectorAll<HTMLElement>("[data-at]")) {
      const [x = 0, width = 0, y = 210] = other.dataset.at!.split(",").map(Number);
      other.getBoundingClientRect = () => rect(x, y, width, 14);
    }
    page.watch(true);
    await vi.waitFor(() => expect(page.sent.at(-1)).toBeTruthy());
    return page.sent.at(-1)!;
  };
  expect(await reads("")).toMatchObject({
    dark: false,
    room: { left: 126, right: 390, end: "right" },
  });
  expect((await reads("", "", 'placeholder="6 digits"')).room).toMatchObject({ left: 190 });
  expect((await reads("", '<svg data-at="370,20"></svg>')).room).toMatchObject({ right: 364 });
  expect((await reads("", '<label data-at="110,90">Your code</label>')).room).toMatchObject({
    left: 206,
  });
  // An icon set high in the box still counts, and a word above it doesn't.
  expect((await reads("", '<svg data-at="370,20,203"></svg>')).room).toMatchObject({ right: 364 });
  expect((await reads("", '<b data-at="110,90,186"></b>')).room).toMatchObject({ left: 126 });
  // Too much around it to follow: beside the box instead.
  expect((await reads("", "<i></i>".repeat(201))).room).toBeNull();
  // The line goes to the end typing doesn't start from.
  expect((await reads("direction:rtl;text-align:start")).room).toEqual({
    left: 110,
    right: 374,
    end: "left",
  });
  expect((await reads("text-align:center")).room).toMatchObject({ left: 258, end: "right" });
  expect(await reads("color:rgb(240,240,240)")).toMatchObject({ dark: true });
  // One box spread over six drawn ones has no free part.
  expect((await reads("letter-spacing:20px")).room).toBeNull();
  expect((await reads("color:rgba(0,0,0,0)")).room).toBeNull();
});

it("reports the links and buttons near the box, including its own form's submit", async () => {
  using page = pageWith(
    '<main><form><input id="code" autocomplete="one-time-code"><button>Verify</button><a href="/again">Resend</a></form><button>Back</button></main>',
    { code: rect(40, 200, 240, 40) },
  );
  const [verify, back] = document.querySelectorAll("button");
  verify!.getBoundingClientRect = () => rect(40, 260, 80, 30);
  document.querySelector("a")!.getBoundingClientRect = () => rect(40, 244, 60, 16);
  back!.getBoundingClientRect = () => rect(40, 900, 60, 16);
  page.watch(true);
  await vi.waitFor(() =>
    expect(page.sent.at(-1)?.controls).toEqual([
      { left: 40, top: 260, right: 120, bottom: 290 },
      { left: 40, top: 244, right: 100, bottom: 260 },
    ]),
  );
});

it("draws in the box where the line fits, else under or over it, and nowhere off screen", async () => {
  document.body.innerHTML = "<webview></webview>";
  using _page = vi
    .spyOn(document.querySelector("webview")!, "getBoundingClientRect")
    .mockReturnValue(rect(0, 0, innerWidth, innerHeight));
  using _size = vi
    .spyOn(HTMLDivElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLDivElement) {
      return rect(0, 0, this.textContent.includes("From") ? 200 : 170, 24);
    });
  type Button = DesktopCodeOffer["buttons"][number];
  const one: Button = { id: "one", label: "From Messages", short: "Messages", code: "314159" };
  const draw = (box: Partial<CodeBox> | null, buttons: ReadonlyArray<Button> = [one]) =>
    window.eval(
      drawCodeOfferScript(
        { buttons, dir: "ltr", attempt: 0 },
        box && {
          x: 100,
          y: 300,
          right: 400,
          bottom: 340,
          width: innerWidth,
          height: innerHeight,
          rtl: false,
          dark: false,
          room: null,
          controls: [],
          ...box,
        },
        1,
      ),
    ) as boolean;
  const at = () => {
    const offer = document.getElementById("code-offer");
    return offer && [offer.style.left, offer.style.top];
  };
  const room = { left: 126, right: 390, end: "right" as const };
  try {
    const pressed = window.eval(nextCodePressScript) as Promise<unknown>;
    expect(draw({ room })).toBe(true);
    expect(at()).toEqual(["190px", "308px"]);
    expect(document.querySelector("#code-offer button")!.textContent).toBe("From Messages 314159");
    expect(draw({ room: { ...room, end: "left" } })).toBe(true);
    expect(at()).toEqual(["126px", "308px"]);
    // Less room, fewer words. Too little, a low box, or more than one code to tell apart: under it.
    const under = ["100px", "344px"];
    draw({ room: { ...room, left: 200 } });
    expect(at()).toEqual(["220px", "308px"]);
    expect(document.querySelector("#code-offer button")!.textContent).toBe("Messages 314159");
    draw({ room: { ...room, left: 240 } });
    expect(at()).toEqual(under);
    expect(document.querySelector("#code-offer button")!.textContent).toBe("From Messages 314159");
    draw({ room, bottom: 320 });
    expect(at()).toEqual(["100px", "324px"]);
    draw({ room }, [one, { ...one, id: "two" }]);
    expect(at()).toEqual(under);
    draw({ room }, [{ ...one, note: "Check it" }]);
    expect(at()).toEqual(under);
    expect(draw({})).toBe(true);
    expect(at()).toEqual(under);
    expect(draw({ rtl: true })).toBe(true);
    expect(at()).toEqual(["200px", "344px"]);
    expect(draw({ y: innerHeight - 50, bottom: innerHeight - 10 })).toBe(true);
    expect(at()).toEqual(["100px", `${innerHeight - 50 - 4 - 24}px`]);
    // Over none of the page's links and buttons; with no such place it isn't drawn.
    const link = { left: 100, top: 346, right: 160, bottom: 362 };
    expect(draw({ controls: [link] })).toBe(true);
    expect(at()).toEqual(["200px", "344px"]);
    expect(draw({ controls: [{ ...link, right: 400 }] })).toBe(true);
    expect(at()).toEqual(["100px", "272px"]);
    expect(draw({ controls: [{ ...link, left: 320, right: 380 }] })).toBe(true);
    expect(at()).toEqual(under);
    expect(
      draw({
        controls: [
          { ...link, right: 400 },
          { ...link, right: 400, top: 270, bottom: 290 },
        ],
      }),
    ).toBe(false);
    expect(at()).toBeNull();
    expect(draw({ y: -20, bottom: 20 })).toBe(false);
    expect(at()).toBeNull();
    // A sender's name is text, whatever it holds.
    draw({}, [{ id: "one", label: "<img src=x onerror=alert(1)>", short: "x" }]);
    expect(document.querySelector("#code-offer img")).toBeNull();
    expect(draw(null)).toBe(false);
    expect(at()).toBeNull();
    window.eval(drawCodeOfferScript(null, null, 1));
    // Taken down, it leaves nobody waiting for a press.
    expect(await pressed).toBeNull();
  } finally {
    document.body.replaceChildren();
  }
});
