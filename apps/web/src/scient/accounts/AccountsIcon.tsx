import { createLucideIcon } from "lucide-react";

// Lucide's key-round, cut open for the small lock its other "-lock" icons carry.
export const AccountsIcon = createLucideIcon("accounts", [
  [
    "path",
    {
      d: "M21.35 11.3A6.5 6.5 0 1 0 9.4 10.6L2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.5",
      key: "key",
    },
  ],
  ["circle", { cx: "16.5", cy: "7.5", r: ".5", fill: "currentColor", key: "hole" }],
  ["path", { d: "M20 17v-2a2 2 0 1 0-4 0v2", key: "shackle" }],
  ["rect", { x: "14", y: "17", width: "8", height: "5", rx: "1", key: "lock" }],
]);
