import { latexBeamerInlineAtom, latexInlineWrapper, withLatexBeamerSetup } from "../latexBeamer";
import { latexSourceArgument } from "../latexSourceSyntax";
import type { ParseMathOptions } from "./inkParse";
import type { InkContext } from "./inkProse";
import { readLabel } from "./inkReferenceReads";

// Keep the parser on the actual source. A reveal can own a single atom,
// a whole expression, or even the separators of several array cells.
export function slideMathOptions(
  context: InkContext,
  options?: ParseMathOptions,
): ParseMathOptions | undefined {
  const setup = context.setup;
  options = {
    ...options,
    lengths: context.lengths,
    colors: context.colors,
    fontSizePt: context.fontSizePt,
    referenceNumber: (key) => readLabel(context, key)?.number,
  };
  if (!setup?.beamer.enabled) return options;
  const power = setup.math.packages.loaded.has("beamertexpower");
  return {
    ...options,
    overlay(source, at, end) {
      const head =
        /^\\(?:(only|visible|invisible|uncover|onslide|alert|structure|action|pause|alt|temporal)|(step|restep|bstep|rebstep|steponce|switch|reswitch|lefteqn)|[hv]?phantom)(?![A-Za-z@])/u.exec(
          source.slice(at, end),
        );
      if (!head || (head[2] && !power)) return;
      const name = head[0].slice(1);
      if (setup.beamer.redefined.has(name) || Object.hasOwn(setup.math.macros, name)) return null;
      if (head[1]) {
        // Share the prose reader's mode checks, TeX spacing, modifiers and
        // trailing specifications. The latter belong outside the body group.
        return withLatexBeamerSetup(setup.beamer, () => {
          const wrapper = latexInlineWrapper(source, at, new Map());
          if (wrapper) {
            const { from, to, end: stop } = wrapper.body;
            if (stop > end) return null;
            // Its specification describes when the argument is absent.
            if (name === "invisible") return { hidden: true, end: stop, chip: true };
            return {
              from,
              to,
              end: stop,
              spansCells:
                name === "only" || name === "uncover" || name === "visible" || name === "onslide",
            };
          }
          const atom = latexBeamerInlineAtom(source, at);
          if (!atom || atom.end > end) return null;
          // A bare switch changes the visibility of everything following
          // it. We cannot isolate that region as a single math atom.
          if (name === "onslide" && source[atom.end - 1] !== "}") return null;
          return { hidden: true, end: atom.end, chip: name === "alt" || name === "temporal" };
        });
      }
      const first = latexSourceArgument(source, at + head[0].length);
      if (!first || first.end > end) return null;
      if (name.endsWith("phantom")) return { hidden: true, end: first.end };
      // TeXPower's \switch uses its second argument in the final step.
      // Hidden alternatives and sizing phantoms never become editing stops.
      const alternate = name === "switch" || name === "reswitch";
      const visible = alternate ? latexSourceArgument(source, first.end) : first;
      if (!visible || visible.end > end) return null;
      return {
        ...visible,
        alternate,
        spansCells: name === "step" || name === "restep" || name === "steponce",
      };
    },
  };
}
