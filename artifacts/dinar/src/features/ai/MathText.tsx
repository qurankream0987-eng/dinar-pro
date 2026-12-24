/** Draws a formula with the browser's own MathML; every piece is a text node. */
import { createElement as h, Fragment, type ReactNode } from "react";
import { type MathNode, parseMath } from "./math-text";

const TAGS = { number: "mn", name: "mi", operator: "mo", text: "mtext" } as const;
function draw(node: MathNode, key?: number): ReactNode {
  switch (node.kind) {
    case "row": return h("mrow", { key }, ...node.items.map((item) => h(Fragment, {}, draw(item))));
    case "fraction": return h("mfrac", { key }, draw(node.top), draw(node.bottom));
    case "root": return node.degree ? h("mroot", { key }, draw(node.of), draw(node.degree)) : h("msqrt", { key }, draw(node.of));
    case "script":
      return node.sub && node.sup ? h("msubsup", { key }, draw(node.base), draw(node.sub), draw(node.sup))
        : node.sup ? h("msup", { key }, draw(node.base), draw(node.sup))
          : h("msub", { key }, draw(node.base), draw(node.sub!));
    default: return h(TAGS[node.kind], { key }, node.text);
  }
}

export function MathText({ source, block }: { source: string; block?: boolean }) {
  return h("math", { dir: "ltr", className: block ? "ai-math ai-math-block" : "ai-math", ...(block ? { display: "block" } : {}) }, draw(parseMath(source)));
}
