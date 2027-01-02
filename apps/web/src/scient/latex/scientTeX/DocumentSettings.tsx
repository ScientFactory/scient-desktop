import { FONT_CATALOGUE } from "@scientfactory/scient-markdown/fonts";
import { useState } from "react";
import { useGT } from "gt-react";
import { latexVisualLayoutProfile } from "../latexVisualLayout";
import { latexDocumentLanguage } from "../latexLanguage";
import { latexPreambleEnd } from "../latexSourceSyntax";
import { documentLayoutSettings } from "../latexDocumentLayoutSettings";
import { LatexDocumentSettings } from "../LatexDocumentSettings";
import {
  CM_PER_INCH,
  MARGIN_PRESETS,
  SIDES,
  type MarginChoice,
  type MarginPreset,
  type LatexDocumentSettingsUpdate,
  type SettingsView,
} from "../settingsView";

function centimetres(inches: number): string {
  return `${Math.round(inches * CM_PER_INCH * 100) / 100}cm`;
}

/** What the document uses now, read from its preamble the way the page is drawn. */
function currentSettings(source: string) {
  const profile = latexVisualLayoutProfile(source);
  const preamble = source.slice(0, latexPreambleEnd(source));
  const inches = {
    top: profile.marginTopIn,
    bottom: profile.marginBottomIn,
    left: profile.marginLeftIn,
    right: profile.marginRightIn,
  };
  const ownMargins = /\\usepackage(?:\[[^\]]*\])?\{geometry\}|\\geometry\s*\{/u.test(preamble);
  const preset = (Object.keys(MARGIN_PRESETS) as MarginPreset[]).find((name) =>
    SIDES.every((side) => Math.abs(inches[side] * CM_PER_INCH - MARGIN_PRESETS[name]) < 0.05),
  );
  const margin: MarginChoice = !ownMargins ? "default" : (preset ?? "custom");
  const { main, canConfigure } = latexDocumentLanguage(source);
  return {
    profile: {
      documentClass: profile.documentClass,
      paper: profile.paper,
      baseFontPt: profile.baseFontPt,
    },
    language: { main, canConfigure },
    orientation: (profile.paperWidthIn > profile.paperHeightIn ? "landscape" : "portrait") as
      | "portrait"
      | "landscape",
    paragraphs: (profile.paragraphIndentEm === 0 ? "spaced" : "indented") as "indented" | "spaced",
    margin,
    margins: Object.fromEntries(SIDES.map((side) => [side, centimetres(inches[side])])) as Record<
      (typeof SIDES)[number],
      string
    >,
  };
}

const fields = [
  "headerLeft",
  "headerCenter",
  "headerRight",
  "footerLeft",
  "footerCenter",
  "footerRight",
  "evenHeaderLeft",
  "evenHeaderRight",
  "evenFooterLeft",
  "evenFooterRight",
] as const;
const fonts = FONT_CATALOGUE.map((font) => ({
  name: font.name,
  requiresUnicode: font.latex.pdftex === null,
}));

export function DocumentSettings(props: {
  onOpenChange: (open: boolean) => void;
  source: string;
  disabled: boolean;
  onApply: (settings: LatexDocumentSettingsUpdate, expectedSource: string) => boolean;
  onOpenSource: () => void;
}) {
  const gt = useGT();
  const pageNumberToken = gt({ context: "header or footer field" })`Page number`;
  const chapterTitleToken = gt({ context: "header or footer field" })`Chapter title`;
  const sectionTitleToken = gt({ context: "header or footer field" })`Section title`;
  const [original] = useState(props.source);
  const [view] = useState<SettingsView>(() => {
    const extended = documentLayoutSettings(original);
    const protectedFields = new Set<string>();
    for (const key of fields) {
      const value = extended[key];
      if (/[\\{}]/u.test(value.replace(/\\(?:thepage|leftmark|rightmark)\b/gu, ""))) {
        protectedFields.add(key);
        extended[key] = "";
      } else {
        extended[key] = value
          .replaceAll("\\thepage", pageNumberToken)
          .replaceAll("\\leftmark", chapterTitleToken)
          .replaceAll("\\rightmark", sectionTitleToken);
      }
    }
    return {
      ...currentSettings(original),
      fonts,
      extended,
      protectedFields,
      managedMainFont: /\\babelfont\b/u.test(original),
    };
  });
  const stale = props.source !== original;
  return (
    <LatexDocumentSettings
      view={view}
      stale={stale}
      onOpenChange={props.onOpenChange}
      disabled={props.disabled}
      onOpenSource={props.onOpenSource}
      onApply={(changes) => {
        if (stale) return false;
        const update = { ...changes };
        for (const key of fields) {
          const value = changes[key];
          if (value === undefined) continue;
          if (view.protectedFields.has(key)) return false;
          update[key] = value
            .replaceAll(pageNumberToken, "\\thepage")
            .replaceAll(chapterTitleToken, "\\leftmark")
            .replaceAll(sectionTitleToken, "\\rightmark");
        }
        return props.onApply(update, original);
      }}
    />
  );
}
