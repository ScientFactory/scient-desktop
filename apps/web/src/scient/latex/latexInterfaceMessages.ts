import { mFallback, type M } from "gt-react";

/**
 * `m()` for the LaTeX editor. Its interface is English in every language (`EnglishInterfaceScope`),
 * so text it resolves outside React (node views, toasts, announcements) is English too.
 */
export const m: M = mFallback;
