import { createLucideIcon } from "lucide-react";
import { useWrappedUnopened } from "../../state/wrappedNotice";

const BOX = "fill-violet-600/20 stroke-violet-600 dark:fill-violet-400/20 dark:stroke-violet-400";
const RIBBON = "stroke-amber-500 dark:stroke-amber-400";
const LID = "fill-pink-600/20 stroke-pink-600 dark:fill-pink-400/20 dark:stroke-pink-400";

/** Lucide's gift with each part in its own colour. The lid is drawn last, over the ribbon's ends. */
const ColorfulGiftIcon = createLucideIcon("colorful-gift", [
  ["path", { d: "M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7", className: BOX, key: "box" }],
  ["path", { d: "M12 12v9", className: RIBBON, key: "ribbon" }],
  [
    "path",
    {
      d: "M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5",
      className: RIBBON,
      key: "bow",
    },
  ],
  ["rect", { x: "3", y: "8", width: "18", height: "4", rx: "1", className: LID, key: "lid" }],
]);

export function WrappedIcon() {
  const unopened = useWrappedUnopened();
  return (
    <>
      <ColorfulGiftIcon />
      {unopened ? (
        <span
          aria-hidden
          className="absolute end-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar"
        />
      ) : null}
    </>
  );
}
