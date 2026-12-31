import { getMessages, msg, mSource } from "gt-react";
import { currentInterfaceDirection } from "~/scient/bidi/interfaceDirection";
import type { DesktopPreviewAnnotationTheme } from "@t3tools/contracts/ipc";

const readVariable = (styles: CSSStyleDeclaration, name: string, fallback: string): string =>
  styles.getPropertyValue(name).trim() || fallback;

export function readPreviewAnnotationTheme(): DesktopPreviewAnnotationTheme {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const radius = readVariable(styles, "--radius", "0.625rem");
  // The guest page has its own root font size, so a rem radius must arrive resolved.
  const radiusRem = /^(-?(?:\d+\.?\d*|\.\d+))rem$/.exec(radius);
  return {
    direction: currentInterfaceDirection(),
    colorScheme: root.classList.contains("dark") ? "dark" : "light",
    radius: radiusRem ? `${Number(radiusRem[1]) * parseFloat(styles.fontSize)}px` : radius,
    background: readVariable(styles, "--background", "white"),
    foreground: readVariable(styles, "--contrast-foreground", "oklch(0.269 0 0)"),
    popover: readVariable(styles, "--popover", "white"),
    popoverForeground: readVariable(styles, "--contrast-popover-foreground", "oklch(0.269 0 0)"),
    primary: readVariable(styles, "--primary", "oklch(0.488 0.217 264)"),
    primaryForeground: readVariable(styles, "--primary-foreground", "white"),
    muted: readVariable(styles, "--muted", "rgb(0 0 0 / 4%)"),
    mutedForeground: readVariable(styles, "--contrast-muted-foreground", "oklch(0.556 0 0)"),
    accent: readVariable(styles, "--accent", "rgb(0 0 0 / 4%)"),
    accentForeground: readVariable(styles, "--contrast-accent-foreground", "oklch(0.269 0 0)"),
    border: readVariable(styles, "--contrast-border", "rgb(0 0 0 / 8%)"),
    input: readVariable(styles, "--contrast-input", "rgb(0 0 0 / 10%)"),
    ring: readVariable(styles, "--ring", "oklch(0.488 0.217 264)"),
    fontSans: readVariable(styles, "--font-sans", styles.fontFamily || "system-ui, sans-serif"),
    fontMono: readVariable(styles, "--font-mono", "ui-monospace, monospace"),
  };
}

// The isolated guest cannot load the app catalog. Keep the English preload
// labels as the keys and as the fallback before the first theme arrives.
export async function readAnnotationLabels() {
  const m = await getMessages();
  const labels = [
    msg("Cancel"),
    msg("Send"),
    msg("Attach"),
    msg("Describe the change…"),
    msg("Font"),
    msg("Font size"),
    msg("Font weight"),
    msg("Line height"),
    msg("Text color"),
    msg("Background"),
    msg("Opacity"),
    msg("Radius"),
    msg("Border color"),
    msg("Border width"),
    msg("Width"),
    msg("Height"),
    msg("Padding"),
    msg("Margin"),
    msg("Gap"),
    msg("Select"),
    msg("Region"),
    msg("Draw"),
    msg("Erase"),
    msg("Capturing…"),
    msg("Skip"),
    msg("Start voice input"),
    msg("Stop voice input"),
    msg("Open voice settings"),
    // SCIENT-FORK:START
    msg("Cancel dictation"),
    msg("Retry voice input"),
    // SCIENT-FORK:END
    msg("Expand annotation editor"),
    msg("Collapse annotation editor"),
    msg("Move annotation editor"),
    msg("Lock aspect ratio"),
  ];
  return Object.fromEntries(labels.map((label) => [mSource(label), m(label)]));
}
