// SCIENT-OWNED: provider marks Scient adds to the inherited icon set. Icons.tsx
// re-exports them so existing imports stay unchanged.
// Third-party marks keep their exact colors, the same exemption Icons.tsx has.
/* oxlint-disable shadcn/no-raw-colors */
import { useId } from "react";
import {
  DROID_MARK_PATH,
  OH_MY_PI_GLYPH_PATH,
  OH_MY_PI_GRADIENT_STOPS,
  piColourIcon,
} from "@t3tools/client-runtime/scient-provider-clients";
import { cn } from "~/lib/utils";
import scientAgentSymbolUrl from "../assets/scient-agent-symbol.svg?url";
import type { Icon } from "./Icons";

/** Official OpenRouter mark, rendered in the surrounding text color. */
export const OpenRouterIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 401.4 293.7" fill="currentColor">
    <path d="M303.9475 17.19926c42.79734 0 77.48933 34.69327 77.48933 77.48933s-34.69199 77.48933-77.48933 77.48933l76.86166 76.86244c9.76367 9.76313 2.84903 26.45667-10.95697 26.45667H148.96884c-71.32686 0-129.14889-57.82202-129.14889-129.14889S77.64197 17.19926 148.96884 17.19926H303.9475ZM148.96884 68.85881c-42.79607 0-77.48933 34.69327-77.48933 77.48933s34.69327 77.48933 77.48933 77.48933 77.48933-34.69327 77.48933-77.48933-34.69327-77.48933-77.48933-77.48933Z" />
  </svg>
);

/** Official Factory Droid mark (carried over from the prior Scient app). */
export const DroidIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 67 65" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path fill="currentColor" d={DROID_MARK_PATH} />
  </svg>
);

// Pi's colour mark (pi.dev/social.png), drawn from the pi.dev favicon paths.
export const PiIcon: Icon = ({ className, ...props }) => (
  <svg {...props} viewBox="-40 -40 640 640" className={cn("fill-none", className)}>
    {piColourIcon.paths.map((path) => (
      <path key={path.d} fill={(path.fill ?? piColourIcon.fill).light} d={path.d} />
    ))}
  </svg>
);

// Oh My Pi's official mark (can1357/oh-my-pi packages/collab-web/public/favicon.svg).
export const OhMyPiIcon: Icon = ({ className, ...props }) => {
  const gradientId = useId();
  return (
    <svg {...props} viewBox="0 0 64 64" className={cn("fill-none", className)}>
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
          {OH_MY_PI_GRADIENT_STOPS.map((stop) => (
            <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
          ))}
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="12" fill="#0f0a14" />
      <path fill={`url(#${gradientId})`} d={OH_MY_PI_GLYPH_PATH} />
    </svg>
  );
};

// Scient Agent's symbol: a Möbius strip blending from blue to peach. The drawing is a few hundred
// masked slices, so it is kept as an asset and shown as an image.
export const ScientAgentIcon: Icon = (props) => (
  <svg {...props} viewBox="0 0 512 512" fill="none">
    <image href={scientAgentSymbolUrl} width="512" height="512" />
  </svg>
);
