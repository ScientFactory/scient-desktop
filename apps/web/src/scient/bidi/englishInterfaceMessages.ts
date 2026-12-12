import { mFallback, type M } from "gt-react";

/**
 * `m()` for the LaTeX and Compute surfaces. Their interface is English in every language
 * (`EnglishInterfaceScope`), so text they resolve outside React (node views, toasts, errors) is too.
 */
export const m: M = mFallback;
