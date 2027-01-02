import { convertLatexToMathMl, validateLatex } from "mathlive/ssr";
import DOMPurify from "dompurify";

const namespace = "http://www.w3.org/1998/Math/MathML";

// A renderer is scoped to one viewport. Cache immutable templates only.
// The field index and selection state belong to the mounted copy.
export function createMathRenderer() {
  const templates = new Map<string, MathMLElement | null>();
  return (text: string, upright = false) => {
    const expression = upright ? "\\mathrm{" + text + "}" : text;
    let template = templates.get(expression);
    if (template === undefined) {
      template = mathTemplate(expression);
      if (templates.size >= 256) templates.delete(templates.keys().next().value!);
      templates.set(expression, template);
    }
    return (template?.cloneNode(true) as MathMLElement | undefined) ?? null;
  };
}

function mathTemplate(expression: string) {
  if (
    expression.length > 2048 ||
    /[%#&$<>]|\\\\|\\(?:begin|end|tag|label|href|html|def|newcommand|class|style|color|include|input|url)/u.test(
      expression,
    )
  )
    return null;
  try {
    if (validateLatex(expression).length) return null;
    const markup = convertLatexToMathMl(expression);
    if (!markup || markup.length > 32768) return null;
    const fragment = DOMPurify.sanitize("<math>" + markup + "</math>", {
      RETURN_DOM_FRAGMENT: true,
      USE_PROFILES: { mathMl: true },
      FORBID_ATTR: ["style", "href", "xlink:href"],
    });
    const math = fragment.firstElementChild;
    if (
      !math ||
      math.namespaceURI !== namespace ||
      math.localName !== "math" ||
      !math.textContent ||
      math.querySelector("merror,annotation-xml")
    )
      return null;
    const row = document.createElementNS(namespace, "mrow");
    row.append(...math.childNodes);
    row.dataset.mathlive = "";
    return row;
  } catch {
    return null;
  }
}
